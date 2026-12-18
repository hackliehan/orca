import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentProfileAccountSnapshot } from '../../shared/agent-launch/contracts/named-agent-profile-account'
import { readCursorCliIdentity } from '../rate-limits/providers/cursor/cursor-auth'
import { readGrokAuthSessionAsync } from '../rate-limits/providers/grok/grok-auth'
import { writePluginFileAtomically } from '../plugins/installation/plugin-atomic-file-write'
import type {
  ProfileAccountProbeDeps,
  ProfileDetailItem
} from './named-agent-profile-account-shared'
import type { ResolvedWrapperEnvironment } from './named-agent-profile-wrapper-env'

const CACHE_FILE_NAME = 'named-agent-profile-accounts-cache.json'
const CACHE_SCHEMA_VERSION = 1

// Keep last-known usage across restarts for 7 days so reopening Orca displays saved quotas
// without re-probing every configured instance.
export const DISK_ACCOUNT_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

export type PersistedProfileAccountEntry = {
  bindingRevision: string
  snapshot: AgentProfileAccountSnapshot
  savedAt: number
}

type PersistedAccountsCacheFile = {
  version: number
  entries: Record<string, PersistedProfileAccountEntry>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidSnapshot(value: unknown): value is AgentProfileAccountSnapshot {
  if (!isRecord(value)) {
    return false
  }
  if (
    typeof value.profileId !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.baseAgent !== 'string' ||
    typeof value.enabled !== 'boolean' ||
    typeof value.command !== 'string'
  ) {
    return false
  }
  if (!isRecord(value.binding) || typeof value.binding.bindingRevision !== 'string') {
    return false
  }
  if (!isRecord(value.account) || typeof value.account.status !== 'string') {
    return false
  }
  return true
}

export function isPersistableAccountSnapshot(snapshot: AgentProfileAccountSnapshot): boolean {
  if (!snapshot.enabled) {
    return false
  }
  if (snapshot.rateLimits !== null) {
    return true
  }
  return snapshot.account.status === 'ok' || snapshot.account.status === 'signed-out'
}

export function mergeRetainedUsageOnFailure(
  previous: AgentProfileAccountSnapshot | undefined,
  failed: AgentProfileAccountSnapshot
): AgentProfileAccountSnapshot {
  if (
    !previous ||
    previous.binding.bindingRevision !== failed.binding.bindingRevision ||
    failed.account.status !== 'error' ||
    failed.rateLimits !== null
  ) {
    return failed
  }
  const hasPreviousData =
    previous.rateLimits !== null ||
    Boolean(previous.account.email || previous.account.displayName || previous.account.plan)
  if (!hasPreviousData) {
    return failed
  }
  return {
    ...failed,
    account: {
      ...previous.account,
      status: 'error',
      accountHome: failed.account.accountHome ?? previous.account.accountHome ?? null,
      error: failed.account.error ?? null
    },
    rateLimits: previous.rateLimits,
    probedAt: previous.probedAt ?? failed.probedAt
  }
}

export type CacheEntry = PersistedProfileAccountEntry & { expiresAt: number }
export const FRESH_CACHE_TTL_MS = 10 * 60_000
const diskOperations = new Map<string, Promise<void>>()

export function loadAccountEntries(
  directory: string,
  entries: Map<string, CacheEntry>,
  now: number
) {
  return runKeyedSerializedOperation(diskOperations, directory, async () => {
    const persisted = await loadPersistedProfileAccountCache(directory, now)
    for (const [profileId, entry] of persisted) {
      entries.set(profileId, { ...entry, expiresAt: entry.savedAt + FRESH_CACHE_TTL_MS })
    }
  })
}

export function saveAccountEntries(
  directory: string,
  entries: ReadonlyMap<string, CacheEntry>,
  now: number
) {
  const persisted = new Map(entries)
  return runKeyedSerializedOperation(diskOperations, directory, () =>
    savePersistedProfileAccountCache(directory, persisted, now)
  )
}

async function loadPersistedProfileAccountCache(
  directory: string,
  now: number
): Promise<Map<string, PersistedProfileAccountEntry>> {
  const result = new Map<string, PersistedProfileAccountEntry>()
  const filePath = join(directory, CACHE_FILE_NAME)
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch {
    return result
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return result
  }
  if (!isRecord(parsed) || parsed.version !== CACHE_SCHEMA_VERSION || !isRecord(parsed.entries)) {
    return result
  }
  for (const [profileId, entry] of Object.entries(parsed.entries)) {
    if (!isRecord(entry)) {
      continue
    }
    const { bindingRevision, snapshot, savedAt } = entry
    if (
      typeof bindingRevision !== 'string' ||
      typeof savedAt !== 'number' ||
      !Number.isFinite(savedAt) ||
      now - savedAt > DISK_ACCOUNT_CACHE_MAX_AGE_MS ||
      !isValidSnapshot(snapshot)
    ) {
      continue
    }
    result.set(profileId, {
      bindingRevision,
      savedAt,
      snapshot: {
        ...snapshot,
        isFetching: false
      }
    })
  }
  return result
}

async function savePersistedProfileAccountCache(
  directory: string,
  entries: ReadonlyMap<string, PersistedProfileAccountEntry>,
  now: number
): Promise<void> {
  const serializedEntries: Record<string, PersistedProfileAccountEntry> = {}
  for (const [profileId, entry] of entries) {
    if (now - entry.savedAt > DISK_ACCOUNT_CACHE_MAX_AGE_MS) {
      continue
    }
    if (!isPersistableAccountSnapshot(entry.snapshot)) {
      continue
    }
    serializedEntries[profileId] = {
      bindingRevision: entry.bindingRevision,
      savedAt: entry.savedAt,
      snapshot: {
        ...entry.snapshot,
        isFetching: false
      }
    }
  }
  const payload: PersistedAccountsCacheFile = {
    version: CACHE_SCHEMA_VERSION,
    entries: serializedEntries
  }
  try {
    await writePluginFileAtomically(join(directory, CACHE_FILE_NAME), JSON.stringify(payload), {
      mode: 0o600
    })
  } catch (error) {
    console.warn('[named-agent-profile-accounts] Failed to persist account usage cache:', error)
  }
}

export const EMPTY_WRAPPER_ENV: ResolvedWrapperEnvironment = {
  isWrapperScript: false,
  isHarnessProxyWrapper: false,
  profileName: null,
  isolated: false,
  proxyUrl: null,
  grokAuthPath: null,
  cursorProfileHome: null,
  cursorConfigDir: null,
  agyProfileHome: null,
  codexHome: null,
  claudeConfigDir: null
}

export function disabledAccountHome(
  item: ProfileDetailItem,
  resolvedEnv: ResolvedWrapperEnvironment
): string | null {
  if (item.baseAgent === 'codex') {
    return resolvedEnv.codexHome
  }
  if (item.baseAgent === 'antigravity') {
    return resolvedEnv.agyProfileHome
  }
  if (item.baseAgent === 'grok') {
    return resolvedEnv.grokAuthPath
  }
  if (item.baseAgent === 'cursor') {
    return resolvedEnv.cursorProfileHome ?? resolvedEnv.cursorConfigDir
  }
  return resolvedEnv.claudeConfigDir
}

export async function disabledStaticEmail(
  item: ProfileDetailItem,
  resolvedEnv: ResolvedWrapperEnvironment,
  deps: ProfileAccountProbeDeps
): Promise<string | null> {
  if (item.baseAgent === 'grok' && resolvedEnv.grokAuthPath) {
    const auth = await (deps.readGrokAuth ?? readGrokAuthSessionAsync)(
      resolvedEnv.grokAuthPath
    ).catch(() => null)
    return auth?.status === 'ok' ? auth.session.email : null
  }
  if (item.baseAgent === 'cursor' && resolvedEnv.cursorConfigDir) {
    const id = await (deps.readCursorIdentity ?? readCursorCliIdentity)(
      join(resolvedEnv.cursorConfigDir, 'cli-config.json')
    ).catch(() => null)
    return id?.email ?? null
  }
  return null
}

export function syncCachedSnapshotMetadata(
  item: ProfileDetailItem,
  snapshot: AgentProfileAccountSnapshot
): AgentProfileAccountSnapshot {
  return {
    ...snapshot,
    name: item.name,
    enabled: item.enabled,
    command: item.command ?? item.baseAgent,
    binding: item.binding,
    isFetching: false
  }
}

export function unprobedSnapshot(item: ProfileDetailItem): AgentProfileAccountSnapshot {
  return {
    profileId: item.binding.profileId,
    name: item.name,
    baseAgent: item.baseAgent,
    enabled: item.enabled,
    command: item.command ?? item.baseAgent,
    binding: item.binding,
    account: { status: 'unavailable' },
    rateLimits: null,
    probedAt: null,
    isFetching: false
  }
}
