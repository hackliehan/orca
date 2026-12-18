import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { foundAgentSessionRecord } from '../runtime/agent-session/records/agent-session-record-founding'
import { codexStructuredLaunchPart } from '../codex/structured/launch/codex-structured-launch-resolution'
import { NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { resolveAgentTerminalCreateOptions } from '../runtime/terminal/launch/runtime-agent-terminal-startup'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import * as paths from '../orca-profiles/profile-storage-paths'
import { namedAgentProfileStore } from './named-agent-profile-store'
import { validatePreferences } from './instance-proxy'
import { profileConnectError } from './named-codex-chat'
import { profileConnection, reserveProfileConnection } from './named-codex-connection-registry'

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeWrapper(dir: string, name: string, body: string): string {
  const file = join(dir, name)
  writeFileSync(file, body, { mode: 0o700 })
  chmodSync(file, 0o700)
  return file
}

describe.runIf(process.platform === 'darwin')('named agent launch invariants', () => {
  it('persists host defaultProfileId with 0600 mode and never clears it silently on disable or remove', async () => {
    const dir = tempDir('orca-default-store-')
    const store = namedAgentProfileStore(dir)
    const exe = writeWrapper(dir, 'codex-a', '#!/bin/sh\nexit 0\n')
    const [first] = await store.mutate({ type: 'create', name: 'A', executablePath: exe })
    expect(await store.readDefault()).toBeNull()

    await expect(
      store.mutate({ type: 'default', profileId: '11111111-1111-4111-8111-111111111111' })
    ).rejects.toThrow('agent_profile_unavailable')

    await store.mutate({ type: 'default', profileId: first!.binding.profileId })
    expect(await store.readDefault()).toBe(first!.binding.profileId)
    expect(statSync(join(dir, 'named-agent-default.json')).mode & 0o077).toBe(0)

    await store.mutate({ type: 'enable', binding: first!.binding, enabled: false })
    await expect(
      store.mutate({ type: 'default', profileId: first!.binding.profileId })
    ).rejects.toThrow('agent_profile_unavailable')
    expect(await namedAgentProfileStore(dir).readDefault()).toBe(first!.binding.profileId)

    await store.mutate({ type: 'remove', binding: first!.binding })
    expect(await namedAgentProfileStore(dir).readDefault()).toBe(first!.binding.profileId)

    await store.mutate({ type: 'default', profileId: null })
    expect(await namedAgentProfileStore(dir).readDefault()).toBeNull()
  })

  it('builds isolated terminal plans for grok, antigravity and cursor without falling back to global settings', async () => {
    const dir = tempDir('orca-non-codex-term-')
    const spy = vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(dir)
    onTestFinished(() => spy.mockRestore())
    const store = namedAgentProfileStore(dir)
    const legacyCodex = writeWrapper(dir, 'codex-legacy', '#!/bin/sh\nexit 0\n')
    const [legacyProfile] = await store.mutate({
      type: 'create',
      name: 'Legacy',
      executablePath: legacyCodex
    })
    const cases = [
      {
        agent: 'grok' as const,
        header: 'grok-us',
        args: '--custom-grok',
        expectedFlag: "'--permission-mode' 'bypassPermissions'"
      },
      {
        agent: 'antigravity' as const,
        header: 'agy-us',
        args: '--custom-agy',
        expectedFlag: '--dangerously-skip-permissions'
      },
      {
        agent: 'cursor' as const,
        header: 'cursor-agent-us',
        args: '--custom-cursor',
        expectedFlag: '--yolo'
      }
    ]
    const settings = {
      ...getDefaultSettings(dir),
      agentPermissionDefault: 'full-access' as const,
      agentDefaultEnv: {
        codex: { CODEX_HOME: '/wrong' },
        grok: { GROK_HOME: '/wrong', HTTP_PROXY: 'http://wrong' },
        antigravity: { GEMINI_HOME: '/wrong' },
        cursor: { CURSOR_CONFIG_DIR: '/wrong' }
      },
      agentCmdOverrides: {
        codex: '/wrong/codex',
        grok: '/wrong/grok',
        antigravity: '/wrong/agy',
        cursor: '/wrong/cursor'
      },
      agentDefaultArgs: {
        codex: '--wrong',
        grok: '--wrong',
        antigravity: '--wrong',
        cursor: '--wrong'
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup only calls getSettings.
    const runtimeStore = { getSettings: () => settings } as unknown as RuntimeStore

    // Legacy create record (no preferences) must not inherit global full-access.
    const legacyPlan = await resolveAgentTerminalCreateOptions(
      { id: `folder:${dir}`, path: dir, connectionId: null, repo: null, folderWorkspace: null },
      { startupAgent: 'codex', profileBinding: legacyProfile!.binding },
      { store: runtimeStore, hostIdentity: 'local', toSessionOptions: () => undefined }
    )
    expect(legacyPlan.command).toContain(`'${legacyCodex}'`)
    expect(legacyPlan.command).not.toContain('--yolo')
    expect(legacyPlan.command).not.toContain('--wrong')

    for (const entry of cases) {
      const exe = writeWrapper(dir, `${entry.header}-bin`, '#!/bin/sh\nexit 0\n')
      const list = await store.mutate({
        type: 'save',
        agent: entry.agent,
        name: `${entry.agent}-instance`,
        command: exe,
        preferences: {
          opensAs: 'terminal',
          model: 'test-model',
          permission: entry.agent === 'antigravity' ? 'default' : 'full-access',
          args: entry.args,
          env: { CUSTOM_FLAG: 'yes' }
        }
      })
      const created = list.find((item) => item.name === `${entry.agent}-instance`)!
      const plan = await resolveAgentTerminalCreateOptions(
        { id: `folder:${dir}`, path: dir, connectionId: null, repo: null, folderWorkspace: null },
        { startupAgent: entry.agent, profileBinding: created.binding },
        { store: runtimeStore, hostIdentity: 'local', toSessionOptions: () => undefined }
      )
      expect(plan.command).toContain(`'${exe}'`)
      expect(plan.command).not.toContain('--orca-mode=1')
      expect(plan.command).toContain(entry.args)
      expect(plan.command).toContain(entry.expectedFlag)
      expect(plan.command).toContain('-u GROK_HOME')
      expect(plan.command).toContain('-u CURSOR_CONFIG_DIR')
      expect(plan.command).not.toContain('--wrong')
      expect(plan.env?.CUSTOM_FLAG).toBe('yes')
      expect(plan.env?.GROK_HOME).toBeUndefined()
      expect(plan.env?.GEMINI_HOME).toBeUndefined()
      expect(plan.env?.CURSOR_CONFIG_DIR).toBeUndefined()
    }
  })

  it('applies Codex Chat preferences and permissionPolicy directly and rejects non-Codex or unsafe overrides', async () => {
    const dir = tempDir('orca-codex-chat-invariants-')
    const spy = vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(dir)
    onTestFinished(() => spy.mockRestore())
    const store = namedAgentProfileStore(dir)
    const exe = writeWrapper(dir, 'codex-us', '#!/bin/sh\nexit 0\n')
    const [saved] = await store.mutate({
      type: 'save',
      agent: 'codex',
      name: 'Codex US',
      command: exe,
      preferences: {
        opensAs: 'chat',
        model: 'gpt-5-codex',
        effort: 'high',
        permission: 'full-access',
        args: '--search',
        env: { CUSTOM_FLAG: 'yes' }
      }
    })
    const binding = saved!.binding
    const accountDigest = createHash('sha256').update('test').digest('hex')
    const record = foundAgentSessionRecord(
      {
        sessionId: 'session-chat-1',
        provider: 'codex',
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: 'wt-1',
          workspaceKind: 'git-worktree'
        },
        accountHome: { variable: 'CODEX_HOME', path: dir },
        codexProfile: { binding, accountDigest },
        options: { model: 'gpt-5-codex', effort: 'high' }
      },
      { claimKeyId: 'k1', now: 1000 }
    )
    const unexpected = (): never => {
      throw new Error('unexpected global call')
    }
    const part = await codexStructuredLaunchPart({
      resolveLaunchArgs: unexpected,
      resolveCommand: unexpected,
      prepareLaunchAccountHome: unexpected,
      savedSession: { hasProviderTurn: unexpected }
    })(
      {
        record,
        launchDirectory: async () => dir,
        baseEnvironment: async () => ({
          CODEX_HOME: '/global',
          HTTP_PROXY: 'http://global',
          PATH: '/usr/bin:/bin'
        }),
        launchEnv: unexpected,
        environment: unexpected,
        visuals: async () => null,
        instructions: async () => null,
        toolServers: async () => SessionMcpTools.none,
        linkedSkills: async () => NO_LINKED_SKILLS,
        ownSkills: async () => [],
        linkedSkillsRefused: unexpected,
        commandSettings: unexpected,
        readOnly: null,
        toolFree: false,
        permissionMode: 'full-access'
      },
      {
        sessionId: record.sessionId,
        workspaceId: 'wt-1',
        hostId: 'local',
        agent: 'codex',
        providerHandle: null
      }
    )
    expect(part.launch.command).toBe(exe)
    expect(part.launch.model).toBe('gpt-5-codex')
    expect(part.launch.permissionPolicy).toEqual({
      approvalPolicy: 'never',
      sandbox: 'danger-full-access'
    })
    expect(part.launch.args).not.toContain('--orca-mode=1')
    expect(part.launch.args).toContain('--search')
    expect(part.launch.args.at(-1)).toBe('app-server')
    expect(part.env.CUSTOM_FLAG).toBe('yes')
    expect(part.env.CODEX_HOME).toBeUndefined()
    expect(part.env.HTTP_PROXY).toBeUndefined()

    await expect(
      store.mutate({
        type: 'save',
        agent: 'aider',
        name: 'bad-chat',
        command: exe,
        preferences: { opensAs: 'chat' }
      })
    ).rejects.toThrow('agent_profile_surface_unsupported')
    await expect(
      store.mutate({
        type: 'save',
        agent: 'codex',
        name: 'bad-env',
        command: exe,
        preferences: { opensAs: 'chat', env: { HTTP_PROXY: 'http://override' } }
      })
    ).rejects.toThrow('agent_profile_reserved_environment')
  })

  it('inspects commands non-executing, supports legacy proxy catalog rows, and wraps connection failures', async () => {
    const dir = tempDir('orca-inspect-legacy-')
    const binDir = join(dir, '.local', 'bin')
    mkdirSync(binDir, { recursive: true })
    const store = namedAgentProfileStore(dir)
    const touched = join(dir, 'executed.marker')
    const agyStub = writeWrapper(
      binDir,
      'agy-us',
      `#!/bin/sh
touch "${touched}"
exit 99
`
    )
    expect(() => validatePreferences({ opensAs: 'terminal' }, 'antigravity')).not.toThrow()

    const inspected = await store.inspectCommand({ agent: 'antigravity', command: 'agy-us' }, dir)
    expect(inspected).toEqual({
      valid: true,
      executablePath: agyStub,
      digestChanged: false
    })
    expect(existsSync(touched)).toBe(false)

    const [saved] = await store.mutate({
      type: 'save',
      agent: 'antigravity',
      name: 'agy-us',
      command: agyStub,
      preferences: { opensAs: 'terminal' }
    })
    writeFileSync(agyStub, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    const reInspect = await store.inspectCommand({
      agent: 'antigravity',
      command: agyStub,
      binding: saved!.binding
    })
    expect(reInspect).toEqual({
      valid: true,
      executablePath: agyStub,
      digestChanged: true
    })
    await store.mutate({
      type: 'save',
      binding: saved!.binding,
      agent: 'antigravity',
      name: 'agy-us',
      command: agyStub,
      preferences: { opensAs: 'terminal' }
    })
    const [refreshed] = await store.detailsWithStatus()
    expect(refreshed).not.toHaveProperty('digestChanged')

    // Legacy disk rows that stored preferences.proxy or sealedPassword still load cleanly.
    const legacyDir = tempDir('orca-legacy-proxy-')
    const legacyExe = writeWrapper(legacyDir, 'codex-legacy-proxy', '#!/bin/sh\nexit 0\n')
    const legacySha = await (await import('./named-agent-profiles')).wrapperDigest(legacyExe)
    writeFileSync(
      join(legacyDir, 'named-agent-profiles.json'),
      JSON.stringify([
        {
          profileId: '22222222-2222-4222-8222-222222222222',
          generation: '11111111-1111-4111-8111-111111111111',
          name: 'Legacy Proxy',
          baseAgent: 'codex',
          enabled: true,
          mode: 'wrapper',
          executablePath: legacyExe,
          sha256: legacySha,
          sealedPassword: 'legacy-cipher',
          preferences: {
            opensAs: 'chat',
            proxy: { scheme: 'https', port: 'auto', autoWhitelist: true }
          }
        }
      ]),
      { mode: 0o600 }
    )
    const legacyDetails = await namedAgentProfileStore(legacyDir).detailsWithStatus()
    expect(legacyDetails).toHaveLength(1)
    const legacyDetail = legacyDetails[0]
    expect(
      legacyDetail && 'preferences' in legacyDetail ? legacyDetail.preferences : undefined
    ).toEqual({
      opensAs: 'chat'
    })

    expect(
      profileConnectError('/Users/me/.local/bin/codex-jose', new Error('exit 1')).message
    ).toBe('agent_profile_connect_failed:codex-jose')
    expect(
      profileConnectError(
        '/Users/me/.local/bin/codex-jose',
        new Error('agent_profile_account_unknown')
      ).message
    ).toBe('agent_profile_account_unknown')
  })

  it('retires live connections immediately on replace without affecting sibling instances', async () => {
    const dir = tempDir('orca-retire-replace-')
    const store = namedAgentProfileStore(dir)
    const exeA = writeWrapper(dir, 'codex-a', '#!/bin/sh\nexit 0\n')
    const exeB = writeWrapper(dir, 'codex-b', '#!/bin/sh\nexit 0\n')
    const [a] = await store.mutate({ type: 'create', name: 'A', executablePath: exeA })
    const [, b] = await store.mutate({ type: 'create', name: 'B', executablePath: exeB })
    const makeConn = () => {
      const conn = {
        pid: 1,
        closed: false,
        notify: () => {},
        respond: () => true,
        respondWithError: () => {},
        request: async () => ({}),
        close: vi.fn(async () => {
          conn.closed = true
          return true
        })
      }
      return conn
    }
    const connA = makeConn()
    const connB = makeConn()
    const owner = (await import('node:fs')).realpathSync(dir)
    const digestA = createHash('sha256').update('a').digest('hex')
    const digestB = createHash('sha256').update('b').digest('hex')
    const leaseA = reserveProfileConnection(owner, { binding: a!.binding, accountDigest: digestA })
    const leaseB = reserveProfileConnection(owner, { binding: b!.binding, accountDigest: digestB })
    leaseA.attach(connA)
    leaseB.attach(connB)

    writeFileSync(exeA, '#!/bin/sh\nexit 2\n', { mode: 0o700 })
    await store.mutate({ type: 'replace', binding: a!.binding, executablePath: exeA })

    expect(connA.close).toHaveBeenCalledOnce()
    expect(profileConnection(connA)).toBeUndefined()
    expect(() => leaseA.check()).toThrow('agent_profile_connection_retired')
    expect(connB.close).not.toHaveBeenCalled()
    expect(profileConnection(connB)).toBeDefined()
    leaseB.release()
  })
})
