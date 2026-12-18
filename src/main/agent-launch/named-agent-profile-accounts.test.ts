import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { AgentProfileBinding } from '../../shared/agent-launch/contracts/named-agent-profile'
import {
  invalidateProfileAccountCache,
  listAgentProfileAccounts,
  probeProfileAccount,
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
    command: overrides.command ?? `/Users/test/.local/bin/${overrides.baseAgent}-jose`,
    preferences: overrides.preferences
  }
}

beforeEach(() => {
  invalidateProfileAccountCache()
})

describe('probeProfileAccount', () => {
  it('resolves Codex account identity and rate limits via short-lived app-server probe', async () => {
    const close = vi.fn().mockResolvedValue(true)
    const request = vi.fn(async (method: string) => {
      if (method === 'account/read') {
        return {
          account: {
            type: 'chatgpt',
            email: 'jose@example.com',
            workspaceName: 'Acme Team',
            planType: 'team'
          }
        }
      }
      if (method === 'account/rateLimits/read') {
        return {
          rateLimits: {
            planType: 'team',
            primary: { usedPercent: 18, windowDurationMins: 300, resetsAt: 2_000_000_000 },
            secondary: { usedPercent: 42, windowDurationMins: 10080, resetsAt: 2_100_000_000 }
          }
        }
      }
      return {}
    })

    const snap = await probeProfileAccount(
      makeItem({
        baseAgent: 'codex',
        name: 'codex-jose',
        command: '/Users/test/.local/bin/codex-jose'
      }),
      {
        now: () => 12345,
        resolveCwd: async () => '/tmp',
        resolveWrapperEnv: async () => ({
          isWrapperScript: true,
          profileName: 'jose',
          isolated: true,
          proxyUrl: null,
          grokAuthPath: null,
          cursorProfileHome: null,
          cursorConfigDir: null,
          agyProfileHome: null,
          codexHome: '/Users/test/.codex-jose',
          claudeConfigDir: null
        }),
        spawnCodex: vi.fn().mockResolvedValue({ request, close } as never),
        initCodex: vi.fn().mockResolvedValue({ codexHome: '/Users/test/.codex-jose' })
      }
    )

    expect(close).toHaveBeenCalledTimes(1)
    expect(snap.account).toEqual({
      status: 'ok',
      email: 'jose@example.com',
      workspaceLabel: 'Acme Team',
      plan: 'team',
      accountHome: '/Users/test/.codex-jose'
    })
    expect(snap.rateLimits?.session?.usedPercent).toBe(18)
    expect(snap.rateLimits?.weekly?.usedPercent).toBe(42)
  })

  it('wraps Codex probe failures into agent_profile_connect_failed:<basename>', async () => {
    const snap = await probeProfileAccount(
      makeItem({ baseAgent: 'codex', command: '/Users/test/.local/bin/codex-us' }),
      {
        resolveCwd: async () => '/tmp',
        spawnCodex: vi.fn().mockRejectedValue(new Error('proxy connection failed'))
      }
    )
    expect(snap.account.status).toBe('error')
    expect(snap.account.error).toBe('agent_profile_connect_failed:codex-us')
    expect(snap.rateLimits).toBeNull()
  })

  it('probes Antigravity via `agy usage --output-format json` for >= 1.5.22 and `-p /usage` for older CLIs', async () => {
    const envelope = JSON.stringify({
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
                  remaining_fraction: 0.9,
                  reset_time: '2026-12-20T03:00:00Z'
                },
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0.75,
                  reset_time: '2026-12-16T15:00:00Z'
                }
              ]
            }
          ]
        }
      }
    })

    const modernRun = vi
      .fn()
      .mockResolvedValueOnce({ code: 0, stdout: '1.5.32\n', stderr: '', timedOut: false })
      .mockResolvedValueOnce({ code: 0, stdout: `${envelope}\n`, stderr: '', timedOut: false })

    const modern = await probeProfileAccount(
      makeItem({ baseAgent: 'antigravity', command: '/Users/test/.local/bin/agy-jose' }),
      {
        now: () => 5000,
        resolveCwd: async () => '/tmp',
        statFile: vi.fn().mockResolvedValue({ dev: 1, ino: 2, size: 100, mtimeMs: 1 }),
        resolveWrapperEnv: async () => ({
          isWrapperScript: true,
          profileName: 'jose',
          isolated: true,
          proxyUrl: 'https://switch.lakebin.shop:17891',
          grokAuthPath: null,
          cursorProfileHome: null,
          cursorConfigDir: null,
          agyProfileHome: '/Users/test/.local/share/harness-proxy/homes/agy-jose',
          codexHome: null,
          claudeConfigDir: null
        }),
        runCommand: modernRun as never
      }
    )

    expect(modernRun.mock.calls[1]?.[0].args).toEqual(['usage', '--output-format', 'json'])
    expect(modern.account.status).toBe('ok')
    expect(modern.account.accountHome).toBe('/Users/test/.local/share/harness-proxy/homes/agy-jose')
    expect(modern.rateLimits?.weekly?.usedPercent).toBe(10)
    expect(modern.rateLimits?.session?.usedPercent).toBe(25)

    const legacyRun = vi
      .fn()
      .mockResolvedValueOnce({ code: 0, stdout: '1.4.2\n', stderr: '', timedOut: false })
      .mockResolvedValueOnce({ code: 0, stdout: `${envelope}\n`, stderr: '', timedOut: false })

    await probeProfileAccount(
      makeItem({ baseAgent: 'antigravity', command: '/Users/test/.local/bin/agy-legacy' }),
      {
        resolveCwd: async () => '/tmp',
        statFile: vi.fn().mockResolvedValue(null),
        runCommand: legacyRun as never
      }
    )
    expect(legacyRun.mock.calls[1]?.[0].args).toEqual([
      '-p',
      '/usage',
      '--output-format',
      'json',
      '--print-timeout',
      '20s'
    ])
  })

  it('surfaces wrapper proxy connection failures cleanly for Antigravity', async () => {
    const proxyFailRun = vi.fn().mockResolvedValue({
      code: 1,
      stdout: '',
      stderr: 'agy-us: 代理 https://lever.lakebin.shop:17891 不通。已中止，避免本机 IP 直连。',
      timedOut: false
    })

    const snap = await probeProfileAccount(
      makeItem({ baseAgent: 'antigravity', command: '/Users/test/.local/bin/agy-us' }),
      {
        resolveCwd: async () => '/tmp',
        statFile: vi.fn().mockResolvedValue(null),
        runCommand: proxyFailRun as never
      }
    )
    expect(snap.account.status).toBe('error')
    expect(snap.account.error).toBe('agent_profile_connect_failed:agy-us')
  })

  it('reads Grok isolated auth file identity and passes wrapper proxy to billing fetcher', async () => {
    const fetchGrok = vi.fn().mockResolvedValue({
      provider: 'grok',
      session: null,
      weekly: { usedPercent: 35, windowMinutes: 10080, resetsAt: null, resetDescription: 'Sun' },
      planType: 'SuperGrok',
      updatedAt: 100,
      error: null,
      status: 'ok'
    })

    const snap = await probeProfileAccount(
      makeItem({ baseAgent: 'grok', command: '/Users/test/.local/bin/grok-jose' }),
      {
        resolveWrapperEnv: async () => ({
          isWrapperScript: true,
          profileName: 'jose',
          isolated: true,
          proxyUrl: 'https://switch.lakebin.shop:17891',
          grokAuthPath: '/Users/test/.grok/auth-jose.json',
          cursorProfileHome: null,
          cursorConfigDir: null,
          agyProfileHome: null,
          codexHome: null,
          claudeConfigDir: null
        }),
        readGrokAuth: vi.fn().mockResolvedValue({
          status: 'ok',
          session: {
            accessToken: 'tok',
            userId: 'u1',
            email: 'grok@example.com',
            teamId: 't1',
            expiresAtMs: Date.now() + 600_000,
            oidcClientId: null
          }
        }),
        fetchGrok: fetchGrok as never
      }
    )

    expect(fetchGrok).toHaveBeenCalledWith(
      expect.objectContaining({
        authPath: '/Users/test/.grok/auth-jose.json',
        networkProxySettings: { httpProxyUrl: 'https://switch.lakebin.shop:17891' },
        disableCliRefresh: true
      })
    )
    expect(snap.account.email).toBe('grok@example.com')
    expect(snap.account.plan).toBe('SuperGrok')
    expect(snap.rateLimits?.weekly?.usedPercent).toBe(35)
  })

  it('reads Cursor cli-config identity without triggering OS keychain prompts when token is in keychain', async () => {
    const snap = await probeProfileAccount(
      makeItem({ baseAgent: 'cursor', command: '/Users/test/.local/bin/cursor-agent-jose' }),
      {
        resolveWrapperEnv: async () => ({
          isWrapperScript: true,
          profileName: 'jose',
          isolated: true,
          proxyUrl: 'http://104.168.96.72:17890',
          grokAuthPath: null,
          cursorProfileHome: '/Users/test/.local/share/harness-proxy/homes/cursor-agent-jose',
          cursorConfigDir: '/Users/test/.local/share/harness-proxy/homes/cursor-agent-jose/.cursor',
          agyProfileHome: null,
          codexHome: null,
          claudeConfigDir: null
        }),
        readCursorIdentity: vi.fn().mockResolvedValue({
          email: 'cursor@example.com',
          displayName: 'Cursor User',
          membershipType: null,
          subscriptionStatus: null
        }),
        readCursorAuth: vi.fn().mockResolvedValue({ status: 'missing' })
      }
    )

    expect(snap.account.status).toBe('ok')
    expect(snap.account.email).toBe('cursor@example.com')
    expect(snap.rateLimits).toBeNull()
  })
})

describe('listAgentProfileAccounts cache and disabled handling', () => {
  it('caches per bindingRevision, respects refresh:true, and skips disabled profiles', async () => {
    let time = 1_000_000
    const spawnCodex = vi.fn().mockResolvedValue({
      request: vi.fn().mockResolvedValue({ account: null }),
      close: vi.fn().mockResolvedValue(true)
    })
    const deps: ProfileAccountProbeDeps = {
      now: () => time,
      resolveCwd: async () => '/tmp',
      spawnCodex: spawnCodex as never,
      initCodex: vi.fn().mockResolvedValue({ codexHome: '/tmp/home' })
    }

    const items: ProfileDetailItem[] = [
      makeItem({
        profileId: '11111111-1111-4111-8111-111111111111',
        baseAgent: 'codex',
        name: 'enabled-codex',
        enabled: true
      }),
      makeItem({
        profileId: '22222222-2222-4222-8222-222222222222',
        baseAgent: 'codex',
        name: 'disabled-codex',
        enabled: false
      })
    ]

    const first = await listAgentProfileAccounts(items, {}, deps)
    expect(first).toHaveLength(2)
    expect(first[0]?.account.status).toBe('signed-out')
    expect(first[1]?.account.status).toBe('unavailable')
    expect(spawnCodex).toHaveBeenCalledTimes(1)

    await listAgentProfileAccounts(items, {}, deps)
    expect(spawnCodex).toHaveBeenCalledTimes(1)

    await listAgentProfileAccounts(items, { refresh: true }, deps)
    expect(spawnCodex).toHaveBeenCalledTimes(2)
  })
})
