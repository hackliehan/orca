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
import { readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  AgentProfileInspectCommand,
  AgentProfileMutation,
  LocalAgentProfileBinding
} from '../../shared/rpc-contract/agent-launch/agent-launch-settings-params'
import { sameAgentProfileBinding } from '../../shared/agent-launch/contracts/named-agent-profile'
import { writeFileAtomicallyIfUnchanged } from '../filesystem/atomic-file-publication'
import { catalogSchema, namedAgentProfiles, wrapperDigest } from './named-agent-profiles'

function readCatalog(path: string) {
  let raw: string | null
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error('agent_profile_read_failed')
    }
    raw = null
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
    read: () => readCatalog(path).catalog,
    readDefault: () => readDefaultProfileId(directory),
    details() {
      const { rows, catalog } = readCatalog(path)
      return catalog.list.map((item, i) => profileDetailRow(rows[i]!, item))
    },
    detailsWithStatus() {
      const { rows, catalog } = readCatalog(path)
      return wrapperDetailsWithStatus(rows, catalog.list)
    },
    inspectCommand(input: unknown, home = homedir()) {
      const parsed = AgentProfileInspectCommand.safeParse(input)
      if (!parsed.success) {
        throw new Error('agent_profile_invalid_mutation')
      }
      return inspectProfileCommand(readCatalog(path).rows, parsed.data, home)
    },
    previewLocalWrappers(home = homedir()) {
      return previewLocalWrappers(readCatalog(path).rows, home)
    },
    async mutate(input: unknown) {
      const parsed = AgentProfileMutation.safeParse(input)
      if (!parsed.success) {
        throw new Error('agent_profile_invalid_mutation')
      }
      const change = parsed.data
      const { raw, rows, catalog } = readCatalog(path)
      if (change.type === 'default') {
        if (
          change.profileId !== null &&
          !catalog.list.some((item) => item.enabled && item.binding.profileId === change.profileId)
        ) {
          throw new Error('agent_profile_unavailable')
        }
        writeDefaultProfileId(directory, change.profileId)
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
      const owner = realpathSync(directory)
      if (
        change.type !== 'create' &&
        change.binding &&
        ((change.type === 'save' &&
          !list.some((item) => sameAgentProfileBinding(item.binding, change.binding!))) ||
          change.type === 'remove' ||
          change.type === 'replace' ||
          (change.type === 'enable' && !change.enabled)) &&
        (terminalActive?.(change.binding) ||
          [...starting].some(
            (item) =>
              item.directory === owner && sameAgentProfileBinding(item.binding, change.binding!)
          ))
      ) {
        throw new Error('agent_profile_terminal_active')
      }
      let written: boolean
      try {
        written = writeFileAtomicallyIfUnchanged(path, raw, JSON.stringify(rows), { mode: 0o600 })
      } catch {
        throw new Error('agent_profile_write_failed')
      }
      if (!written) {
        throw new Error('agent_profile_write_conflict')
      }
      retireProfileConnections(owner, list)
      return list
    }
  }
}

const starting = new Set<{ directory: string; binding: AgentProfileBinding }>()

export async function withProfileTerminalStart<T>(
  binding: AgentProfileBinding | undefined,
  start: () => Promise<T>
): Promise<T> {
  if (!binding) {
    return start()
  }
  const pending = { directory: localProfileDirectory(), binding }
  starting.add(pending)
  try {
    return await start()
  } finally {
    starting.delete(pending)
  }
}

export function localProfileDirectory() {
  return realpathSync(getProfileUserDataPath())
}
export async function preflightLocalProfile(binding: AgentProfileBinding, expected?: string) {
  const store = namedAgentProfileStore(localProfileDirectory())
  const catalog = store.read()
  const agent = catalog.list.find((item) =>
    sameAgentProfileBinding(item.binding, binding)
  )?.baseAgent
  if (!agent || (expected && agent !== expected)) {
    throw new Error('agent_profile_binding_mismatch')
  }
  const plan = await catalog.preflight(agent, binding)
  // The digest read yields; a concurrent disable or replacement must win.
  if (
    !store
      .read()
      .list.some((item) => item.enabled && sameAgentProfileBinding(item.binding, binding))
  ) {
    throw new Error('agent_profile_binding_mismatch')
  }
  return plan
}
export function prepareInstance(binding: AgentProfileBinding, expected: string) {
  return preflightLocalProfile(binding, expected)
}
