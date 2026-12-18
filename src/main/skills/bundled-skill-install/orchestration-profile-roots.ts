import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { readAgentConfigText } from '../../mcp-servers/agent-configs/agent-config-file-write'
import { isAbsolute, join, relative } from 'node:path'
import { isSkillInstallProviderId } from '../../../shared/skills/installation/skill-install-providers'
import { resolveProfileWrapperEnv } from '../../agent-launch/named-agent-profile-wrapper-env'
import { resolveSkillProviderDestinations } from '../providers/skill-provider-destinations'
import type { BundledSkillTargetRequest } from './bundled-skill-targets'

type StoredWrapperRow = {
  profileId: string
  baseAgent: string
  enabled: boolean
  mode: 'wrapper'
  executablePath: string
  sha256: string
  preferences?: { env?: Record<string, string> }
}

function isStoredWrapperRow(value: unknown): value is StoredWrapperRow {
  if (!isRecord(value)) {
    return false
  }
  const row = value
  return (
    typeof row.profileId === 'string' &&
    typeof row.baseAgent === 'string' &&
    typeof row.enabled === 'boolean' &&
    row.mode === 'wrapper' &&
    typeof row.executablePath === 'string' &&
    isAbsolute(row.executablePath) &&
    typeof row.sha256 === 'string'
  )
}

async function fileSha256(filePath: string): Promise<string | null> {
  try {
    const info = await stat(filePath)
    if (!info.isFile() || info.size > 1024 * 1024 * 1024) {
      return null
    }
    await access(filePath, constants.X_OK)
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(filePath)) {
      digest.update(chunk)
    }
    return digest.digest('hex')
  } catch {
    return null
  }
}

async function readStoredWrapperRows(directory: string): Promise<StoredWrapperRow[] | undefined> {
  try {
    const raw = await readAgentConfigText(join(directory, 'named-agent-profiles.json'))
    if (raw === null) {
      return undefined
    }
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.length ? parsed.filter(isStoredWrapperRow) : undefined
    }
    return []
  } catch {
    return []
  }
}

// A login file can be isolated while its CLI still reads a shared skills directory.
export async function orchestrationProfileRoots(directory: string, home: string) {
  const roots: NonNullable<BundledSkillTargetRequest['profileRoots']> = []
  const rows = await readStoredWrapperRows(directory)
  if (!rows) {
    return undefined
  }
  for (const row of rows) {
    const agent = row.baseAgent
    if (!row.enabled || !isSkillInstallProviderId(agent)) {
      continue
    }
    const digest = await fileSha256(row.executablePath)
    if (!digest || digest !== row.sha256) {
      continue
    }
    const env = row.preferences?.env ?? {}
    const resolved = await resolveProfileWrapperEnv(row.executablePath, env, home)
    const profileHome = agent === 'antigravity' ? resolved.agyProfileHome : env.HOME
    const config =
      agent === 'cursor'
        ? resolved.cursorConfigDir
        : agent === 'claude'
          ? resolved.claudeConfigDir
          : agent === 'grok'
            ? env.GROK_HOME
            : null
    const [destination] = resolveSkillProviderDestinations({
      scope: 'global',
      homeDirectory: profileHome || home,
      detectedProviders: [agent],
      ...(config ? { providerRootOverrides: { [agent]: join(config, 'skills') } } : {})
    })
    if (!destination) {
      continue
    }
    const path = destination.rootPath
    const tail = relative(home, path)
    if (!isAbsolute(path) || !tail || tail.startsWith('..') || isAbsolute(tail)) {
      continue
    }
    roots.push({ path, agent, profileId: row.profileId })
  }
  return roots
}
