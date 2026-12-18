import {
  inspectProfileCommand,
  previewLocalWrappers,
  profileDetailRow,
  resolveTrustedWrapperPath,
  wrapperDetailsWithStatus
} from './local-wrapper-preview'
import { readDefaultProfileId, writeDefaultProfileId } from './named-agent-default-store'
import { retireProfileConnections } from './named-codex-connection-registry'
import type { AgentProfileBinding } from '../../shared/agent-launch/contracts/named-agent-profile'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  AgentProfileInspectCommand,
  AgentProfileMutation,
  LocalAgentProfileBinding
} from '../../shared/rpc-contract/agent-launch/agent-launch-settings-params'
import { sameAgentProfileBinding } from '../../shared/agent-launch/contracts/named-agent-profile'
import {
  readAgentConfigText,
  createAgentConfig,
  writeAgentConfigIfUnchanged
} from '../mcp-servers/agent-configs/agent-config-file-write'
import { catalogSchema, namedAgentProfiles, wrapperDigest } from './named-agent-profiles'

async function readCatalog(path: string) {
  let raw: string | null
  try {
    raw = await readAgentConfigText(path)
  } catch {
    throw new Error('agent_profile_read_failed')
  }
  try {
    const rows = catalogSchema.parse(raw === null ? [] : JSON.parse(raw))
    const catalog = namedAgentProfiles('local', rows)
    for (const [index, row] of rows.entries()) {
      if (!row.generation || row.mode !== 'wrapper') {
        throw new Error('agent_profile_invalid_catalog')
      }
      LocalAgentProfileBinding.parse(catalog.list[index]!.binding)
    }
    return { raw, rows, catalog }
  } catch {
    throw new Error('agent_profile_invalid_catalog')
  }
}

// Keep executable registration outside the general settings projection and patch API.
export function namedAgentProfileStore(
  directory: string,
  terminalActive?: (binding: AgentProfileBinding) => boolean
) {
  const path = join(directory, 'named-agent-profiles.json')
  return {
    read: async () => (await readCatalog(path)).catalog,
    readDefault: () => readDefaultProfileId(directory),
    async details() {
      const { rows, catalog } = await readCatalog(path)
      return catalog.list.map((item, i) => profileDetailRow(rows[i]!, item))
    },
    async detailsWithStatus() {
      const { rows, catalog } = await readCatalog(path)
      return wrapperDetailsWithStatus(rows, catalog.list)
    },
    async inspectCommand(input: unknown, home = homedir()) {
      const parsed = AgentProfileInspectCommand.safeParse(input)
      if (!parsed.success) {
        throw new Error('agent_profile_invalid_mutation')
      }
      return inspectProfileCommand((await readCatalog(path)).rows, parsed.data, home)
    },
    async previewLocalWrappers(home = homedir()) {
      return previewLocalWrappers((await readCatalog(path)).rows, home)
    },
    async mutate(input: unknown) {
      const parsed = AgentProfileMutation.safeParse(input)
      if (!parsed.success) {
        throw new Error('agent_profile_invalid_mutation')
      }
      const change = parsed.data
      const { raw, rows, catalog } = await readCatalog(path)
      if (change.type === 'default') {
        if (
          change.profileId !== null &&
          !catalog.list.some((item) => item.enabled && item.binding.profileId === change.profileId)
        ) {
          throw new Error('agent_profile_unavailable')
        }
        await writeDefaultProfileId(directory, change.profileId)
        return catalog.list
      }
      if (change.type === 'save') {
        const prior = change.binding
        const index = prior
          ? catalog.list.findIndex((item) => sameAgentProfileBinding(item.binding, prior))
          : -1
        const old = rows[index]
        if (prior && (!old || old.mode !== 'wrapper' || old.baseAgent !== change.agent)) {
          throw new Error('agent_profile_binding_mismatch')
        }
        if (old && old.mode !== 'wrapper') {
          throw new Error('agent_profile_unavailable')
        }
        const { command, preferences } = change
        const executablePath = await resolveTrustedWrapperPath(command)
        if (!executablePath) {
          throw new Error('agent_profile_wrapper_unavailable')
        }
        const sha256 = await wrapperDigest(executablePath)
        const changed = old?.sha256 !== sha256 || old?.executablePath !== executablePath
        const profileId = old?.profileId ?? randomUUID()
        const { validatePreferences } = await import('./instance-proxy')
        validatePreferences(preferences, change.agent)
        const next = {
          profileId,
          generation: changed ? randomUUID() : old?.generation,
          mode: 'wrapper' as const,
          baseAgent: change.agent,
          enabled: old?.enabled ?? true,
          name: change.name,
          executablePath,
          sha256,
          preferences
        }
        if (old) {
          if (
            JSON.stringify([old.preferences?.args, old.preferences?.env]) !==
            JSON.stringify([preferences.args, preferences.env])
          ) {
            next.generation = randomUUID()
          }
          rows[index] = next
        } else {
          rows.push(next)
        }
      } else if (change.type === 'create') {
        rows.push({
          profileId: randomUUID(),
          generation: randomUUID(),
          mode: 'wrapper',
          baseAgent: 'codex',
          enabled: true,
          name: change.name,
          executablePath: change.executablePath,
          sha256: await wrapperDigest(change.executablePath)
        })
      } else {
        const index = catalog.list.findIndex((item) =>
          sameAgentProfileBinding(item.binding, change.binding)
        )
        const row = rows[index]
        if (!row || row.mode !== 'wrapper') {
          throw new Error('agent_profile_binding_mismatch')
        }
        switch (change.type) {
          case 'rename':
            row.name = change.name
            break
          case 'enable':
            row.enabled = change.enabled
            break
          case 'replace':
            delete row.sealedPassword
            row.executablePath = change.executablePath
            row.sha256 = await wrapperDigest(change.executablePath)
            row.generation = randomUUID()
            break
          case 'remove':
            rows.splice(index, 1)
            break
        }
      }
      const { list } = namedAgentProfiles('local', rows)
      const owner = await realpath(directory)
      const retiring =
        change.type !== 'create' &&
        change.binding &&
        ((change.type === 'save' &&
          !list.some((item) => sameAgentProfileBinding(item.binding, change.binding!))) ||
          change.type === 'remove' ||
          change.type === 'replace' ||
          (change.type === 'enable' && !change.enabled))
          ? { directory: owner, binding: change.binding }
          : undefined
      if (
        retiring &&
        (terminalActive?.(retiring.binding) || hasPendingBinding(starting, retiring))
      ) {
        throw new Error('agent_profile_terminal_active')
      }
      if (retiring) {
        disabling.add(retiring)
      }
      let written: boolean
      try {
        const data = JSON.stringify(rows)
        written =
          raw === null
            ? await createAgentConfig(path, data)
            : await writeAgentConfigIfUnchanged(path, data, raw)
      } catch {
        throw new Error('agent_profile_write_failed')
      } finally {
        if (retiring) {
          disabling.delete(retiring)
        }
      }
      if (!written) {
        throw new Error('agent_profile_write_conflict')
      }
      retireProfileConnections(owner, list)
      return list
    }
  }
}

type PendingBinding = { directory: string; binding: AgentProfileBinding }
const starting = new Set<PendingBinding>()
const disabling = new Set<PendingBinding>()

function hasPendingBinding(pending: Set<PendingBinding>, target: PendingBinding) {
  return [...pending].some(
    (item) =>
      item.directory === target.directory && sameAgentProfileBinding(item.binding, target.binding)
  )
}

export async function withProfileTerminalStart<T>(
  binding: AgentProfileBinding | undefined,
  start: () => Promise<T>
): Promise<T> {
  if (!binding) {
    return start()
  }
  const pending = { directory: await localProfileDirectory(), binding }
  if (hasPendingBinding(disabling, pending)) {
    throw new Error('agent_profile_unavailable')
  }
  starting.add(pending)
  try {
    return await start()
  } finally {
    starting.delete(pending)
  }
}

export function localProfileDirectory() {
  return realpath(getProfileUserDataPath())
}
export async function preflightLocalProfile(binding: AgentProfileBinding, expected?: string) {
  const store = namedAgentProfileStore(await localProfileDirectory())
  const catalog = await store.read()
  const agent = catalog.list.find((item) =>
    sameAgentProfileBinding(item.binding, binding)
  )?.baseAgent
  if (!agent || (expected && agent !== expected)) {
    throw new Error('agent_profile_binding_mismatch')
  }
  const plan = await catalog.preflight(agent, binding)
  // The digest read yields; a concurrent disable or replacement must win.
  if (
    !(await store.read()).list.some(
      (item) => item.enabled && sameAgentProfileBinding(item.binding, binding)
    )
  ) {
    throw new Error('agent_profile_binding_mismatch')
  }
  return plan
}
export function prepareInstance(binding: AgentProfileBinding, expected: string) {
  return preflightLocalProfile(binding, expected)
}
