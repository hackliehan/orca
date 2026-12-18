import { codexStructuredLaunchPart } from '../codex/structured/launch/codex-structured-launch-resolution'
import { codexProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { reserveProfileConnection, profileConnection } from './named-codex-connection-registry'
import { readProfileUsage } from './named-codex-connections'
import { parseDaemonLaunchNoteChange } from '../daemon/protocol/daemon-launch-note-protocol'
import { createHash } from 'node:crypto'
import { isPersistedAgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { foundAgentSessionRecord } from '../runtime/agent-session/records/agent-session-record-founding'
import { checkCodexProfile } from './named-codex-chat'
import * as paths from '../orca-profiles/profile-storage-paths'
import { resolveAgentTerminalCreateOptions } from '../runtime/terminal/launch/runtime-agent-terminal-startup'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { copyLaunchConfig } from '../../shared/agent-session/lifecycle/resume/agent-resume-record-from-status'
import { launchConfigsEqual } from '../../shared/agent-session/lifecycle/resume/agent-resume-record-equivalence'
import { resolveResumeLaunchRecipe } from '../../shared/agent-launch/choices/resume-launch-recipe'
import { realpathSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  localProfileDirectory,
  namedAgentProfileStore,
  withProfileTerminalStart
} from './named-agent-profile-store'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-profiles-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const executablePath = join(dir, '测试 wrapper')
  writeFileSync(executablePath, '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  const create = { type: 'create', name: 'US', executablePath } as const
  return { dir, create, store: namedAgentProfileStore(dir) }
}

describe.runIf(process.platform === 'darwin')('host wrapper registry', () => {
  it('keeps the old binding on presentation edits and isolates categories and routes', async () => {
    const { store, create } = fixture()
    const [original] = await store.mutate(create)
    const save = {
      type: 'save',
      agent: 'codex',
      name: create.name,
      command: create.executablePath,
      preferences: { opensAs: 'terminal', model: 'demo', effort: 'high' }
    } as const
    const [edited] = await store.mutate({ ...save, binding: original.binding })
    expect(edited.binding).toEqual(original.binding)
    const [, other] = await store.mutate({ ...save, agent: 'grok' })
    const [, chat] = await store.mutate({
      ...save,
      agent: 'grok',
      binding: other.binding,
      preferences: { ...save.preferences, opensAs: 'chat' }
    })
    expect(chat.binding).toEqual(other.binding)
    expect(other.baseAgent).toBe('grok')
    expect(other.binding.profileId).not.toBe(original.binding.profileId)
    await expect((await store.read()).preflight('codex', other.binding)).rejects.toThrow(
      'unavailable'
    )
    const [updated] = await store.mutate({
      ...save,
      binding: edited.binding,
      preferences: { ...save.preferences, args: '--verbose' }
    })
    expect(updated.binding.bindingRevision).not.toBe(edited.binding.bindingRevision)
    await expect(
      store.mutate({
        ...save,
        name: 'bad',
        preferences: { ...save.preferences, env: { CODEX_HOME: '/tmp' } }
      })
    ).rejects.toThrow('reserved_environment')
    await expect(
      store.mutate({
        ...save,
        name: 'bad-chat',
        agent: 'aider',
        preferences: { opensAs: 'chat' }
      })
    ).rejects.toThrow('surface_unsupported')
  })
  it('retires pending and live connections only in the owning catalog even after re-enable', async () => {
    const { store, dir, create } = fixture()
    const path = vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(dir)
    onTestFinished(() => {
      path.mockRestore()
    })
    const [{ binding }] = await store.mutate(create)
    const email = 'a@example.invalid'
    const profile = {
      binding,
      accountDigest: createHash('sha256')
        .update(JSON.stringify([binding.profileId, email, null]))
        .digest('hex')
    }
    const owner = await localProfileDirectory()
    const pending = reserveProfileConnection(owner, profile)
    const live = reserveProfileConnection(owner, profile)
    let closed = 0
    let limitId = 'codex'
    const connection = {
      pid: 1,
      closed: false,
      notify: () => {},
      respond: () => true,
      respondWithError: () => {},
      close: async () => {
        closed++
        return true
      },
      request: async (method: string) =>
        method === 'account/read'
          ? { account: { type: 'chatgpt', email } }
          : {
              rateLimits: {
                limitId,
                primary: { usedPercent: 23, resetsAt: 2_000_000_600 },
                secondary: { usedPercent: 88, resetsAt: 1 }
              }
            }
    }
    live.attach(connection)
    const other = fixture()
    await other.store.mutate(other.create)
    await store.mutate({ type: 'rename', binding, name: 'A' })
    await expect(store.mutate({ ...create, name: 'A' })).rejects.toThrow('agent_profile_duplicate')
    const signal = new AbortController().signal
    const usage = await readProfileUsage(connection, profile, signal)
    expect(usage.rateLimits.session?.usedPercent).toBe(23)
    expect(usage.rateLimits.weekly).toBeNull()
    limitId = 'other'
    await expect(readProfileUsage(connection, profile, signal)).rejects.toThrow(
      'agent_profile_usage_unavailable'
    )
    expect(closed).toBe(0)
    const rejected = expect(readProfileUsage(connection, profile, signal)).rejects.toThrow()
    await store.mutate({ type: 'enable', binding, enabled: false })
    await store.mutate({ type: 'enable', binding, enabled: true })
    await rejected
    expect(profileConnection(connection)).toBeUndefined()
    expect(closed).toBe(1)
    expect(() => pending.attach({ ...connection })).toThrow('agent_profile_connection_retired')
    expect(closed).toBe(2)
  })

  it('cancels an unverified probe across disable and re-enable without exposing usage', async () => {
    const { dir, store, create } = fixture()
    const [{ binding }] = await store.mutate(create)
    const probe = reserveProfileConnection(realpathSync(dir), { binding })
    const close = vi.fn(async () => true)
    const connection = {
      pid: 1,
      closed: false,
      close,
      request: async () => ({}),
      notify: () => {},
      respond: () => true,
      respondWithError: () => {}
    }
    probe.attach(connection)
    expect(profileConnection(connection)).toBeUndefined()
    await store.mutate({ type: 'enable', binding, enabled: false })
    await store.mutate({ type: 'enable', binding, enabled: true })
    expect(await probe.close()).toBe(true)
    expect(close).toHaveBeenCalledOnce()
    expect(probe.checkActive).toThrow('agent_profile_connection_retired')
  })

  it('previews only known wrapper files without execution, writes or duplicate imports', async () => {
    const { store, dir } = fixture()
    const bin = join(dir, '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    const executablePath = join(bin, 'codex-us')
    writeFileSync(executablePath, '#!/bin/sh\nexit 1\n', { mode: 0o700 })
    expect(await store.previewLocalWrappers(dir)).toEqual([
      { name: 'codex-us', status: 'available', executablePath }
    ])
    expect((await store.read()).list).toEqual([])
    await store.mutate({ type: 'create', name: 'Codex-Jose', executablePath })
    expect(await store.previewLocalWrappers(dir)).toEqual([
      { name: 'codex-us', status: 'registered' }
    ])
  })
  it('pins a local chat across restart and blocks a changed login, home or disabled wrapper', async () => {
    const { store, dir, create } = fixture()
    const path = vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(dir)
    onTestFinished(() => {
      path.mockRestore()
    })
    const [first] = await store.mutate(create)
    const binding = first!.binding
    const email = 'test@example.invalid'
    const accountDigest = createHash('sha256')
      .update(JSON.stringify([binding.profileId, email, 'workspace']))
      .digest('hex')
    const record = foundAgentSessionRecord(
      {
        sessionId: 'session-alpha-1',
        provider: 'codex',
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: 'workspace-1',
          workspaceKind: 'git-worktree'
        },
        accountHome: { variable: 'CODEX_HOME', path: dir },
        codexProfile: { binding, accountDigest }
      },
      { claimKeyId: 'key-1', now: 1000 }
    )
    const stored = JSON.stringify(record)
    expect(stored).not.toContain(email)
    expect(stored).not.toContain(create.executablePath)
    const restored: unknown = JSON.parse(stored)
    if (!isPersistedAgentSessionRecord(restored) || !restored.codexProfile) {
      throw new Error('lost profile')
    }
    expect(
      isPersistedAgentSessionRecord({
        ...restored,
        location: { ...restored.location, executionHostId: 'ssh:other' }
      })
    ).toBe(false)
    const profile = restored.codexProfile
    expect(profile).toEqual({ binding, accountDigest })
    expect(
      isPersistedAgentSessionRecord({
        ...restored,
        codexProfile: { binding, accountDigest: 'invalid' }
      })
    ).toBe(false)
    const unexpected = (): never => {
      throw new Error('global account or environment touched')
    }
    const handle = codexProviderHandle('thread-a')
    const plan = await codexStructuredLaunchPart({
      resolveLaunchArgs: unexpected,
      resolveCommand: unexpected,
      prepareLaunchAccountHome: unexpected,
      savedSession: { hasProviderTurn: unexpected }
    })(
      {
        record: {
          ...record,
          codexProfile: profile,
          providerHandleChain: [
            { linkId: 'link-1', handle, origin: 'created', mintedAtFence: 1, observedAt: 1 }
          ]
        },
        launchDirectory: async () => dir,
        baseEnvironment: async () => ({ CODEX_HOME: 'global', HTTP_PROXY: 'wrong' }),
        launchEnv: unexpected,
        environment: unexpected,
        visuals: async () => null,
        instructions: async () => 'test instruction',
        toolServers: async (relay) => {
          if (relay) {
            unexpected()
          }
          return SessionMcpTools.none
        },
        linkedSkills: async () => NO_LINKED_SKILLS,
        ownSkills: async () => [],
        linkedSkillsRefused: unexpected,
        commandSettings: unexpected,
        readOnly: null,
        toolFree: false
      },
      {
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        hostId: record.location.executionHostId,
        agent: 'codex',
        providerHandle: null
      }
    )
    expect(plan.launch).toMatchObject({
      command: create.executablePath,
      resumeThreadId: 'thread-a',
      codexHome: dir,
      codexProfile: profile,
      developerInstructions: 'test instruction'
    })
    expect(plan.launch.supersedeIfUnsaved).toBeUndefined()
    expect(plan.env.CODEX_HOME).toBeUndefined()
    expect(plan.env.HTTP_PROXY).toBeUndefined()
    const account = { type: 'chatgpt', email, workspaceName: 'workspace' }
    const request = vi.fn(async (): Promise<unknown> => ({ account }))
    const opened = { init: { codexHome: dir }, home: dir }
    await checkCodexProfile({ request }, profile, opened)
    expect(request).toHaveBeenCalledWith('account/read', { refreshToken: false }, expect.anything())
    await expect(
      checkCodexProfile({ request }, profile, { ...opened, home: '/other' })
    ).rejects.toThrow('agent_profile_home_mismatch')
    request.mockResolvedValueOnce({ account: { ...account, workspaceName: 'other' } })
    await expect(checkCodexProfile({ request }, profile)).rejects.toThrow(
      'agent_profile_account_mismatch'
    )
    request.mockResolvedValueOnce({ account: null })
    await expect(checkCodexProfile({ request }, profile)).rejects.toThrow(
      'agent_profile_account_unknown'
    )
    const secondPath = join(dir, 'other')
    writeFileSync(secondPath, '#!/bin/sh\nexit 2\n', { mode: 0o700 })
    const [, other] = await store.mutate({ ...create, name: 'Jose', executablePath: secondPath })
    const second = {
      binding: other!.binding,
      accountDigest: createHash('sha256')
        .update(JSON.stringify([other!.binding.profileId, email, 'workspace']))
        .digest('hex')
    }
    await store.mutate({ type: 'enable', binding, enabled: false })
    request.mockClear()
    await expect(checkCodexProfile({ request }, profile)).rejects.toThrow(
      'agent_profile_unavailable'
    )
    expect(request).not.toHaveBeenCalled()
    await expect(checkCodexProfile({ request }, second)).resolves.toBeUndefined()
  })

  it('isolates terminal launch defaults and refuses unverified cold resume', async () => {
    const { store, dir, create } = fixture()
    const path = vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(dir)
    onTestFinished(() => {
      path.mockRestore()
    })
    const [first] = await store.mutate(create)
    const profileBinding = first!.binding
    const disable = { type: 'enable', binding: profileBinding, enabled: false }
    await withProfileTerminalStart(profileBinding, async () => {
      await expect(store.mutate(disable)).rejects.toThrow('agent_profile_terminal_active')
    })
    const active = namedAgentProfileStore(dir, () => true)
    await expect(active.mutate(disable)).rejects.toThrow('agent_profile_terminal_active')
    await active.mutate({ type: 'rename', binding: profileBinding, name: 'A' })
    const settings = {
      ...getDefaultSettings(dir),
      agentPermissionDefault: undefined,
      agentDefaultEnv: { codex: { CODEX_HOME: 'wrong' } },
      agentCmdOverrides: { codex: 'wrong' },
      agentDefaultArgs: { codex: '--wrong' }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: folder startup only reads the settings slice.
    const runtimeStore = { getSettings: () => settings } as unknown as RuntimeStore
    const plan = await resolveAgentTerminalCreateOptions(
      { id: `folder:${dir}`, path: dir, connectionId: null, repo: null, folderWorkspace: null },
      { startupAgent: 'codex', profileBinding },
      { store: runtimeStore, hostIdentity: 'local', toSessionOptions: () => undefined }
    )
    expect(plan.command).toContain('-u CODEX_HOME')
    expect(plan.command?.endsWith(`'${create.executablePath}'`)).toBe(true)
    expect(plan.command).not.toContain('wrong')
    expect(plan.env?.CODEX_HOME).toBeUndefined()
    const saved = copyLaunchConfig(plan.launchConfig!)
    expect(saved.profileBinding).toEqual(profileBinding)
    const arm = { launchToken: 'test', launchConfig: saved }
    expect(parseDaemonLaunchNoteChange(JSON.parse(JSON.stringify({ arm })))).toEqual({ arm })
    for (const patch of [
      { agentCommand: 'codex' },
      { profileBinding: { ...profileBinding, executionHostId: 'remote' } },
      { agentEnv: { CODEX_HOME: 'other' } }
    ]) {
      expect(
        parseDaemonLaunchNoteChange({ arm: { ...arm, launchConfig: { ...saved, ...patch } } })
      ).toBeNull()
    }
    expect(JSON.stringify(saved)).not.toContain(create.executablePath)
    expect(launchConfigsEqual(saved, { ...saved, profileBinding: undefined })).toBe(false)
    const resumed = resolveResumeLaunchRecipe(saved, 'codex', null)
    expect(resumed.profileBinding).toEqual(profileBinding)
    expect(resumed.agentCommand).toBe('/usr/bin/false')
    expect(JSON.stringify(resumed)).not.toContain(create.executablePath)
  })

  it('never overwrites concurrent registration or a corrupt catalog', async () => {
    const { store, create, dir } = fixture()
    const pending = store.mutate(create)
    const competing = store.mutate({ ...create, name: 'Jose' })
    const results = await Promise.allSettled([pending, competing])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected')?.reason.message).toBe(
      'agent_profile_write_conflict'
    )
    expect((await store.read()).list).toHaveLength(1)
    const path = join(dir, 'named-agent-profiles.json')
    writeFileSync(path, '[')
    await expect(store.mutate(create)).rejects.toThrow('agent_profile_invalid_catalog')
    expect(readFileSync(path, 'utf8')).toBe('[')
  })

  it('does not accept caller assigned identity or digest', async () => {
    const { store, create } = fixture()
    for (const injected of [
      { sha256: '0'.repeat(64) },
      { profileId: 'old' },
      { generation: 'old' },
      { accountRef: 'default' }
    ]) {
      await expect(store.mutate({ ...create, ...injected })).rejects.toThrow(
        'agent_profile_invalid_mutation'
      )
    }
    expect((await store.read()).list).toEqual([])
  })

  it('round trips a pinned digest, keeps rename stable and rejects unsigned changes', async () => {
    const { dir, create, store } = fixture()
    expect((await store.read()).list).toEqual([])
    const [first] = await store.mutate(create)
    const binding = first!.binding
    expect(JSON.stringify(first)).not.toContain(create.executablePath)
    const reopened = namedAgentProfileStore(dir)
    expect((await reopened.read()).list).toEqual([first])
    expect((await (await reopened.read()).preflight('codex', binding)).chat.command).toBe(
      create.executablePath
    )
    writeFileSync(create.executablePath, '#!/bin/sh\nexit 2\n')
    const [renamed] = await reopened.mutate({ type: 'rename', binding, name: 'Jose' })
    expect(renamed!.binding).toEqual(binding)
    await expect((await store.read()).preflight('codex', binding)).rejects.toThrow(
      'agent_profile_wrapper_changed'
    )
    await expect(store.mutate({ ...create, name: ' jose ' })).rejects.toThrow(
      'agent_profile_duplicate'
    )
    await store.mutate({ type: 'enable', binding, enabled: false })
    await expect((await store.read()).preflight('codex', binding)).rejects.toThrow(
      'agent_profile_unavailable'
    )
  })

  it('cannot revive stale bindings by reverting contents or recreating a wrapper', async () => {
    const { store, create } = fixture()
    const [first] = await store.mutate(create)
    const binding = first!.binding
    const original = readFileSync(create.executablePath)
    writeFileSync(create.executablePath, '#!/bin/sh\nexit 3\n')
    const replace = { type: 'replace', executablePath: create.executablePath, binding } as const
    const [changed] = await store.mutate(replace)
    writeFileSync(create.executablePath, original)
    const [restored] = await store.mutate({ ...replace, binding: changed!.binding })
    expect(restored!.binding.bindingRevision).not.toBe(binding.bindingRevision)
    await expect(store.mutate({ type: 'remove', binding })).rejects.toThrow(
      'agent_profile_binding_mismatch'
    )
    await store.mutate({ type: 'remove', binding: restored!.binding })
    const [fresh] = await store.mutate(create)
    expect(fresh!.binding.profileId).not.toBe(binding.profileId)
    await expect((await store.read()).preflight('codex', binding)).rejects.toThrow(
      'agent_profile_unavailable'
    )
  })
})
