import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import {
  sameAgentProfileBinding,
  type AgentProfileBinding
} from '../../shared/agent-launch/contracts/named-agent-profile'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  namedAgentProfiles,
  wrapperDigest,
  type NamedAgentProfileRow
} from './named-agent-profiles'

export type LocalWrapperCandidate =
  | { name: string; status: 'registered' | 'conflict' | 'unavailable' }
  | { name: string; status: 'available'; executablePath: string }

export type InspectedProfileCommand =
  | { valid: true; executablePath: string; digestChanged: boolean }
  | { valid: false; reason: 'agent_profile_wrapper_unavailable' }

export async function resolveTrustedWrapperPath(
  command: string,
  home = homedir()
): Promise<string | null> {
  const trimmed = command.trim()
  if (!trimmed || (!isAbsolute(trimmed) && !/^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/.test(trimmed))) {
    return null
  }
  const executablePath = isAbsolute(trimmed)
    ? trimmed
    : await resolveCliCommandAsync(trimmed, {
        pathEnv: [join(home, '.local', 'bin'), process.env.PATH].join(':')
      })
  return isAbsolute(executablePath) ? executablePath : null
}

export async function previewLocalWrappers(
  rows: readonly NamedAgentProfileRow[],
  home = homedir()
): Promise<LocalWrapperCandidate[]> {
  const entries = await readdir(join(home, '.local', 'bin'), { withFileTypes: true }).catch(
    () => []
  )
  return Promise.all(
    entries
      .filter((e) => e.isFile() && /^(codex|agy|grok|cursor-agent)-[a-zA-Z0-9_-]+$/.test(e.name))
      .map(async ({ name }): Promise<LocalWrapperCandidate> => {
        const executablePath = join(home, '.local', 'bin', name)
        if (rows.some((row) => row.mode === 'wrapper' && row.executablePath === executablePath)) {
          return { name, status: 'registered' }
        }
        if (rows.some((row) => row.name.toLowerCase() === name)) {
          return { name, status: 'conflict' }
        }
        try {
          await wrapperDigest(executablePath)
          return {
            name,
            status: 'available',
            executablePath
          }
        } catch {
          return { name, status: 'unavailable' }
        }
      })
  )
}

export async function inspectProfileCommand(
  rows: readonly NamedAgentProfileRow[],
  input: { agent: TuiAgent; command: string; binding?: AgentProfileBinding },
  home = homedir()
): Promise<InspectedProfileCommand> {
  const executablePath = await resolveTrustedWrapperPath(input.command, home)
  if (!executablePath) {
    return { valid: false, reason: 'agent_profile_wrapper_unavailable' }
  }
  let sha256: string
  try {
    sha256 = await wrapperDigest(executablePath)
  } catch {
    return { valid: false, reason: 'agent_profile_wrapper_unavailable' }
  }
  let digestChanged = false
  if (input.binding) {
    const catalog = namedAgentProfiles('local', rows)
    const index = catalog.list.findIndex((item) =>
      sameAgentProfileBinding(item.binding, input.binding!)
    )
    const existing = rows[index]
    if (existing?.mode === 'wrapper') {
      digestChanged = existing.sha256 !== sha256 || existing.executablePath !== executablePath
    }
  }
  return {
    valid: true,
    executablePath,
    digestChanged
  }
}

export function profileDetailRow(
  row: NamedAgentProfileRow,
  item: ReturnType<typeof namedAgentProfiles>['list'][number]
) {
  if (row.mode !== 'wrapper') {
    return item
  }
  return {
    ...item,
    command: row.executablePath,
    preferences: row.preferences
  }
}

export async function wrapperDetailsWithStatus(
  rows: readonly NamedAgentProfileRow[],
  list: ReturnType<typeof namedAgentProfiles>['list']
) {
  return Promise.all(
    list.map(async (item, i) => {
      const row = rows[i]!
      const detail = profileDetailRow(row, item)
      if (row.mode !== 'wrapper') {
        return detail
      }
      let digestChanged = false
      try {
        digestChanged = (await wrapperDigest(row.executablePath)) !== row.sha256
      } catch {
        digestChanged = true
      }
      return { ...detail, ...(digestChanged ? { digestChanged: true as const } : {}) }
    })
  )
}
