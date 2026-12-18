import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_WRAPPER_ENV } from './named-agent-profile-accounts-cache'
import type { AgentProfileBinding } from '../../shared/agent-launch/contracts/named-agent-profile'
import {
  invalidateProfileAccountCache,
  listAgentProfileAccounts,
  probeProfileAccount,
  recordProfileAccountUsage,
  type ProfileAccountProbeDeps,
  type ProfileDetailItem
} from './named-agent-profile-accounts'

function makeBinding(id: string, revision = 'a'.repeat(64)): AgentProfileBinding {
  return { executionHostId: 'local', profileId: id, bindingRevision: revision }
}

function makeItem(
  overrides: Partial<ProfileDetailItem> & { baseAgent: ProfileDetailItem['baseAgent'] }
): ProfileDetailItem {
  const id = overrides.profileId ?? '11111111-1111-4111-8111-111111111111'
  return {
    name: overrides.name ?? 'test-instance',
    baseAgent: overrides.baseAgent,
    enabled: overrides.enabled ?? true,
    binding: overrides.binding ?? makeBinding(id),
    command: overrides.command ?? `/Users/test/.local/bin/${overrides.baseAgent}-gcp2`,
    preferences: overrides.preferences
  }
}

const AGY_USAGE_ENVELOPE = JSON.stringify({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.42,
              reset_time: '2026-12-20T03:00:00Z'
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.52,
              reset_time: '2026-12-17T08:48:12Z'
            }
          ]
        }
      ]
    }
  }
})

let tempDir: string

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'orca-profile-acct-cache-'))
  invalidateProfileAccountCache()
})

afterEach(() => {
  invalidateProfileAccountCache()
  rmSync(tempDir, { recursive: true, force: true })
})

describe('persisted profile account usage cache & smart probing', () => {
  it('isolates matching bindings by directory and discards a probe invalidated before it returns', async () => {
    const item = makeItem({ baseAgent: 'aider' })
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const first = { cacheDirectory: tempDir, now: () => 1_800_000_000_000 }
    const second = { ...first, cacheDirectory: mkdtempSync(join(tempDir, 'other-')) }
    const pending = listAgentProfileAccounts(
      [item],
      {},
      {
        ...first,
        resolveWrapperEnv: async () => {
          started.resolve()
          await finish.promise
          return EMPTY_WRAPPER_ENV
        }
      }
    )
    await started.promise
    await listAgentProfileAccounts([item], { refresh: true }, second)
    await invalidateProfileAccountCache(item.binding.profileId, tempDir)
    finish.resolve()
    expect((await pending)[0]?.probedAt).toBeNull()
    await invalidateProfileAccountCache()
    const cached = { cacheOnly: true }
    expect((await listAgentProfileAccounts([item], cached, first))[0]?.probedAt).toBeNull()
    expect((await listAgentProfileAccounts([item], cached, second))[0]?.probedAt).toBe(
      1_800_000_000_000
    )
  })

  it('persists usage across restarts, serves cacheOnly with zero probes, and probes only missing items', async () => {
    let time = 1_700_000_000_000
    const spawnCodex = vi.fn().mockResolvedValue({
      request: vi.fn(async (method: string) =>
        method === 'account/read'
          ? { account: { type: 'chatgpt', email: 'us@example.com', planType: 'team' } }
          : {
              rateLimits: {
                planType: 'team',
                primary: { usedPercent: 22, windowDurationMins: 300, resetsAt: 2_000_000_000 }
              }
            }
      ),
      close: vi.fn().mockResolvedValue(true)
    })

    const itemA = makeItem({
      profileId: '11111111-1111-4111-8111-111111111111',
      baseAgent: 'codex',
      name: 'codex-us'
    })
    const itemB = makeItem({
      profileId: '22222222-2222-4222-8222-222222222222',
      baseAgent: 'codex',
      name: 'codex-jose'
    })
    const deps: ProfileAccountProbeDeps = {
      now: () => time,
      cacheDirectory: tempDir,
      resolveCwd: async () => '/tmp',
      spawnCodex: spawnCodex,
      initCodex: vi.fn().mockResolvedValue({ codexHome: '/tmp/home' })
    }

    // Startup cacheOnly on an empty disk does zero probing.
    const initialCache = await listAgentProfileAccounts([itemA, itemB], { cacheOnly: true }, deps)
    expect(spawnCodex).not.toHaveBeenCalled()
    expect(initialCache.every((entry) => entry.probedAt === null)).toBe(true)

    // Probe only itemA (e.g., manual single refresh).
    const probedA = await listAgentProfileAccounts(
      [itemA, itemB],
      { profileId: itemA.binding.profileId, refresh: true },
      deps
    )
    expect(spawnCodex).toHaveBeenCalledTimes(1)
    expect(probedA[0]?.rateLimits?.session?.usedPercent).toBe(22)

    // Simulate app restart 2 hours later (past 10m fresh TTL, within 7-day disk retention).
    invalidateProfileAccountCache()
    time += 2 * 60 * 60_000

    // Startup cacheOnly restores itemA from disk with zero probes.
    const restored = await listAgentProfileAccounts([itemA, itemB], { cacheOnly: true }, deps)
    expect(spawnCodex).toHaveBeenCalledTimes(1)
    expect(restored[0]?.rateLimits?.session?.usedPercent).toBe(22)
    expect(restored[0]?.account.email).toBe('us@example.com')
    expect(restored[1]?.probedAt).toBeNull()

    // missingOnly skips already-cached itemA even after 2h and probes only unprobed itemB.
    const filled = await listAgentProfileAccounts([itemA, itemB], { missingOnly: true }, deps)
    expect(spawnCodex).toHaveBeenCalledTimes(2)
    expect(filled[0]?.rateLimits?.session?.usedPercent).toBe(22)
    expect(filled[1]?.rateLimits?.session?.usedPercent).toBe(22)
  })

  it('retains previous rate limits on transient refresh failure and does not overwrite disk cache', async () => {
    let time = 1_700_000_000_000
    const spawnCodex = vi
      .fn()
      .mockResolvedValueOnce({
        request: vi.fn(async (method: string) =>
          method === 'account/read'
            ? { account: { type: 'chatgpt', email: 'keep@example.com', planType: 'plus' } }
            : {
                rateLimits: {
                  planType: 'plus',
                  primary: { usedPercent: 31, windowDurationMins: 300, resetsAt: 2_000_000_000 }
                }
              }
        ),
        close: vi.fn().mockResolvedValue(true)
      })
      .mockRejectedValueOnce(new Error('proxy timed out'))

    const item = makeItem({ baseAgent: 'codex', name: 'codex-us' })
    const deps: ProfileAccountProbeDeps = {
      now: () => time,
      cacheDirectory: tempDir,
      resolveCwd: async () => '/tmp',
      spawnCodex: spawnCodex,
      initCodex: vi.fn().mockResolvedValue({ codexHome: '/tmp/home' })
    }

    const first = await listAgentProfileAccounts([item], { refresh: true }, deps)
    expect(first[0]?.rateLimits?.session?.usedPercent).toBe(31)

    // Forced refresh fails transiently -> keeps previous rate limits alongside the error.
    time += 1000
    const failed = await listAgentProfileAccounts([item], { refresh: true }, deps)
    expect(failed[0]?.account.status).toBe('error')
    expect(failed[0]?.account.email).toBe('keep@example.com')
    expect(failed[0]?.rateLimits?.session?.usedPercent).toBe(31)

    // After restart, disk still contains the healthy snapshot without the transient error.
    invalidateProfileAccountCache()
    const afterRestart = await listAgentProfileAccounts([item], { cacheOnly: true }, deps)
    expect(afterRestart[0]?.account.status).toBe('ok')
    expect(afterRestart[0]?.rateLimits?.session?.usedPercent).toBe(31)
  })

  it('records live session usage into persisted cache via recordProfileAccountUsage', async () => {
    const item = makeItem({ baseAgent: 'codex', name: 'codex-live' })
    await recordProfileAccountUsage(
      item,
      {
        email: 'live@example.com',
        rateLimits: {
          provider: 'codex',
          session: { usedPercent: 14, windowMinutes: 300, resetsAt: null, resetDescription: null },
          weekly: null,
          planType: 'pro',
          updatedAt: 5000,
          error: null,
          status: 'ok'
        }
      },
      tempDir,
      () => 5000
    )

    invalidateProfileAccountCache()
    const restored = await listAgentProfileAccounts(
      [item],
      { cacheOnly: true },
      { cacheDirectory: tempDir, now: () => 6000 }
    )
    expect(restored[0]?.account.email).toBe('live@example.com')
    expect(restored[0]?.rateLimits?.session?.usedPercent).toBe(14)
  })
})

describe('Antigravity proxy wrapper resilience', () => {
  it('checks direct host agy --version, uses 55s wrapper timeout, and retries transient connect failures once', async () => {
    const runCommand = vi
      .fn()
      .mockResolvedValueOnce({ code: 0, stdout: '1.5.32\n', stderr: '', timedOut: false })
      .mockResolvedValueOnce({
        code: 1,
        stdout: '',
        stderr: 'agy-gcp2: 连不上代理 https://sing.lakebin.shop:17891。已中止，避免本机 IP 直连。',
        timedOut: false
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: `${AGY_USAGE_ENVELOPE}\n`,
        stderr: '',
        timedOut: false
      })

    const snap = await probeProfileAccount(
      makeItem({
        baseAgent: 'antigravity',
        name: 'agy-gcp2',
        command: '/Users/test/.local/bin/agy-gcp2'
      }),
      {
        now: () => 9000,
        retryDelayMs: 0,
        resolveCwd: async () => '/tmp',
        statFile: vi.fn().mockResolvedValue({ dev: 1, ino: 9, size: 100, mtimeMs: 1 }),
        resolveAntigravityProgram: vi.fn().mockResolvedValue('/Users/test/.local/bin/agy'),
        resolveWrapperEnv: async () => ({
          isWrapperScript: true,
          isHarnessProxyWrapper: true,
          profileName: 'gcp2',
          isolated: true,
          proxyUrl: 'https://sing.lakebin.shop:17891',
          grokAuthPath: null,
          cursorProfileHome: null,
          cursorConfigDir: null,
          agyProfileHome: '/Users/test/.local/share/harness-proxy/homes/agy-gcp2',
          codexHome: null,
          claudeConfigDir: null
        }),
        runCommand: runCommand
      }
    )

    expect(runCommand).toHaveBeenCalledTimes(3)
    expect(runCommand.mock.calls[0]?.[0]).toMatchObject({
      program: '/Users/test/.local/bin/agy',
      args: ['--version']
    })
    expect(runCommand.mock.calls[1]?.[0]).toMatchObject({
      program: '/Users/test/.local/bin/agy-gcp2',
      args: ['usage', '--output-format', 'json'],
      timeoutMs: 55_000
    })
    expect(runCommand.mock.calls[2]?.[0]).toMatchObject({
      program: '/Users/test/.local/bin/agy-gcp2',
      args: ['usage', '--output-format', 'json'],
      timeoutMs: 55_000
    })
    expect(snap.account.status).toBe('ok')
    expect(snap.rateLimits?.weekly?.usedPercent).toBe(58)
    expect(snap.rateLimits?.session?.usedPercent).toBe(48)
  })
})
