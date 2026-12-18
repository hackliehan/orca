import {
  AgentLaunch,
  AgentLaunchReplay,
  AgentLaunchNamedProfile
} from '../../shared/rpc-contract/agent-launch/agent-launch-params'
import { describe, expect, it } from 'vitest'
import {
  chat,
  fakeCodex,
  launch
} from '../codex/app-server/shared-servers/codex-shared-server-pool-fixture'
import { codexConnectionOpener } from '../codex/structured/acquisition/codex-structured-connection-opener'
import { computeAgentLaunchFingerprint } from '../../shared/agent-launch/contracts/agent-launch-operation'
import { codexSharedServerSpec } from '../codex/app-server/shared-servers/codex-shared-server-key'
import { namedAgentProfiles, wrapperDigest } from './named-agent-profiles'

const managed = {
  profileId: 'codex-a',
  name: 'A',
  enabled: true,
  baseAgent: 'codex',
  mode: 'managed',
  accountRef: 'account-a',
  proxyRef: 'us'
}

describe('named agent profile identity', () => {
  it('rejects named requests on legacy routes and forbids command and account injection', () => {
    const request = {
      agent: 'codex',
      operationId: '1700000000000-0123456789abcdef0123456789abcdef',
      surface: 'chat',
      target: { kind: 'existing', worktree: 'folder' },
      profileBinding: {
        executionHostId: 'local',
        profileId: '11386ac8-e183-4d4b-bbc3-d69db00fb575',
        bindingRevision: 'a'.repeat(64)
      }
    }
    for (const schema of [AgentLaunch, AgentLaunchReplay]) {
      expect(schema.safeParse(request).success).toBe(false)
      expect(schema.safeParse({ ...request, profileBinding: undefined }).success).toBe(true)
    }
    expect(AgentLaunchNamedProfile.parse(request)).toEqual(request)
    for (const override of [
      { surface: undefined },
      { operationId: undefined },
      { agentArgs: '--help' },
      { accountEnv: {} },
      { reuseTerminal: { handle: 'a' } },
      { profileBinding: { ...request.profileBinding, executablePath: '/bin/sh' } }
    ]) {
      expect(AgentLaunchNamedProfile.safeParse({ ...request, ...override }).success).toBe(false)
    }
  })

  it('keeps server-wide quota notifications inside one profile during concurrent opens', async () => {
    const { pool, servers } = fakeCodex()
    const a = chat()
    const b = chat()
    const binding = namedAgentProfiles('local', [managed]).list[0]!.binding
    const open = (sessionId: string, profileId: string) =>
      codexConnectionOpener(
        { sharedServers: () => true },
        sessionId,
        { profileBinding: { ...binding, profileId }, codexVersion: 'codex-cli 0.167.0' },
        {},
        'darwin',
        () => pool
      )
    const [first, second] = await Promise.all([
      open('chat-a', 'a')(launch(), a.handlers),
      open('chat-b', 'b')(launch(), b.handlers)
    ])
    try {
      expect(servers).toHaveLength(2)
      const owner = servers.find((server) => server.pid === first.pid)
      owner!.handlers.onNotification?.('account/rateLimits/updated', { rateLimits: {} })
      expect(a.notifications.map((item) => item.method)).toContain('account/rateLimits/updated')
      expect(b.notifications).toHaveLength(0)
    } finally {
      await Promise.all([first.close(), second.close()])
    }
  })

  it('rejects ambiguous identities and mixed credential authorities', () => {
    for (const invalid of [
      [managed, { ...managed, name: 'B' }],
      [managed, { ...managed, profileId: 'b', name: ' a ' }],
      [{ ...managed, executablePath: '/other' }]
    ]) {
      expect(() => namedAgentProfiles('local', invalid)).toThrow()
    }
  })

  it('pins the route across rename, resume, host switches and account changes', async () => {
    const original = namedAgentProfiles('local', [managed])
    const binding = original.list[0]!.binding
    const renamed = namedAgentProfiles('local', [{ ...managed, name: 'New name' }])
    expect(renamed.list[0]!.binding).toEqual(binding)
    expect(JSON.stringify(original.list)).not.toContain('account-a')
    await expect(original.preflight('codex', binding)).rejects.toThrow(
      'agent_profile_route_unverified'
    )
    await expect(original.preflight('cursor', binding)).rejects.toThrow('agent_profile_unavailable')
    for (const changed of [
      namedAgentProfiles('ssh:other', [managed]),
      namedAgentProfiles('local', [{ ...managed, accountRef: 'account-b' }]),
      namedAgentProfiles('local', [{ ...managed, proxyRef: 'jose' }])
    ]) {
      await expect(changed.preflight('codex', changed.list[0]!.binding, binding)).rejects.toThrow(
        'agent_profile_binding_mismatch'
      )
    }
  })

  it('separates replay and server reuse for identical programs with different bindings', async () => {
    const request = { agent: 'codex', target: { kind: 'existing', worktree: 'wt' } } as const
    const launch = { command: 'codex', args: ['app-server'], cwd: '/test', env: {} }
    const binding = namedAgentProfiles('local', [managed]).list[0]!.binding
    const bindings = [
      undefined,
      binding,
      { ...binding, profileId: 'other' },
      { ...binding, bindingRevision: 'other' },
      { ...binding, executionHostId: 'ssh:other' as const }
    ]
    const fingerprints = bindings.map((profileBinding) =>
      computeAgentLaunchFingerprint({ ...request, profileBinding })
    )
    expect(fingerprints[0]).toBe(computeAgentLaunchFingerprint(request))
    expect(new Set(fingerprints).size).toBe(bindings.length)
    const keys = await Promise.all(
      bindings.map(
        async (ref) =>
          (await codexSharedServerSpec(launch, [], 'codex-cli 0.167.0', undefined, ref)).key
      )
    )
    expect(new Set(keys).size).toBe(bindings.length)
  })

  it.runIf(process.platform === 'darwin')(
    'validates the executable without running it',
    async () => {
      const executablePath = '/bin/echo'
      const wrapper = {
        profileId: 'local-a',
        name: 'Local A',
        baseAgent: 'codex',
        enabled: true,
        mode: 'wrapper',
        executablePath,
        sha256: await wrapperDigest(executablePath)
      }
      const catalog = namedAgentProfiles('local', [wrapper])
      const plan = await catalog.preflight('codex', catalog.list[0]!.binding)
      expect(plan.terminal.launchCommand).toBe("'/bin/echo'")
      expect(plan.chat.command).toBe(executablePath)
      const stale = namedAgentProfiles('local', [{ ...wrapper, sha256: '0'.repeat(64) }])
      await expect(stale.preflight('codex', stale.list[0]!.binding)).rejects.toThrow(
        'agent_profile_wrapper_changed'
      )
    }
  )
})
