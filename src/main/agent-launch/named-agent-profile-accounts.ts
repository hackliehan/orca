import type { AgentProfileAccountSnapshot } from '../../shared/agent-launch/contracts/named-agent-profile-account'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  ProfileAccountProbeDeps,
  ProfileDetailItem
} from './named-agent-profile-account-shared'
import {
  disabledAccountHome,
  disabledStaticEmail,
  EMPTY_WRAPPER_ENV,
  isPersistableAccountSnapshot,
  loadPersistedProfileAccountCache,
  mergeRetainedUsageOnFailure,
  savePersistedProfileAccountCache,
  syncCachedSnapshotMetadata,
  unprobedSnapshot,
  type PersistedProfileAccountEntry
} from './named-agent-profile-accounts-cache'
import {
  clearAgyVersionCache,
  probeAntigravityProfileAccount,
  probeCodexProfileAccount
} from './named-agent-profile-cli-probes'
import {
  probeClaudeProfileAccount,
  probeCursorProfileAccount,
  probeGrokProfileAccount
} from './named-agent-profile-file-probes'
import { resolveProfileWrapperEnv } from './named-agent-profile-wrapper-env'

export type { ProfileAccountProbeDeps, ProfileDetailItem }

const FRESH_CACHE_TTL_MS = 10 * 60_000
const MAX_CONCURRENCY = 2

type CacheEntry = {
  bindingRevision: string
  snapshot: AgentProfileAccountSnapshot
  savedAt: number
  expiresAt: number
}

const accountCache = new Map<string, CacheEntry>()
const inflightProbes = new Map<string, Promise<AgentProfileAccountSnapshot>>()
let hydratedCacheDirectory: string | null = null
let antigravityProbeTail: Promise<void> = Promise.resolve()

function ensureDiskCacheHydrated(cacheDirectory: string | undefined, now: number): void {
  if (!cacheDirectory || hydratedCacheDirectory === cacheDirectory) {
    return
  }
  accountCache.clear()
  hydratedCacheDirectory = cacheDirectory
  const persisted = loadPersistedProfileAccountCache(cacheDirectory, now)
  for (const [profileId, entry] of persisted) {
    accountCache.set(profileId, {
      bindingRevision: entry.bindingRevision,
      snapshot: entry.snapshot,
      savedAt: entry.savedAt,
      expiresAt: entry.savedAt + FRESH_CACHE_TTL_MS
    })
  }
}

function persistCache(cacheDirectory: string | undefined, now: number): void {
  if (!cacheDirectory) {
    return
  }
  const persisted = new Map<string, PersistedProfileAccountEntry>()
  for (const [profileId, entry] of accountCache) {
    persisted.set(profileId, {
      bindingRevision: entry.bindingRevision,
      snapshot: entry.snapshot,
      savedAt: entry.savedAt
    })
  }
  savePersistedProfileAccountCache(cacheDirectory, persisted, now)
}

function runSerializedAntigravity<T>(task: () => Promise<T>): Promise<T> {
  const previous = antigravityProbeTail
  let release!: () => void
  antigravityProbeTail = new Promise<void>((resolve) => {
    release = resolve
  })
  return previous.then(task).finally(release)
}

export function invalidateProfileAccountCache(profileId?: string, cacheDirectory?: string): void {
  const now = Date.now()
  if (cacheDirectory) {
    ensureDiskCacheHydrated(cacheDirectory, now)
  }
  if (profileId) {
    accountCache.delete(profileId)
    persistCache(cacheDirectory, now)
    return
  }
  accountCache.clear()
  hydratedCacheDirectory = null
  clearAgyVersionCache()
  if (cacheDirectory) {
    savePersistedProfileAccountCache(cacheDirectory, new Map(), now)
  }
}

export function recordProfileAccountUsage(
  item: ProfileDetailItem,
  update: { rateLimits: ProviderRateLimits; email?: string | null },
  cacheDirectory?: string,
  now: () => number = Date.now
): void {
  const timestamp = now()
  ensureDiskCacheHydrated(cacheDirectory, timestamp)
  const profileId = item.binding.profileId
  const previous = accountCache.get(profileId)
  const prevMatch =
    previous && previous.bindingRevision === item.binding.bindingRevision
      ? previous.snapshot
      : undefined
  const snapshot: AgentProfileAccountSnapshot = {
    profileId,
    name: item.name,
    baseAgent: item.baseAgent,
    enabled: item.enabled,
    command: item.command ?? item.baseAgent,
    binding: item.binding,
    account: {
      ...(prevMatch?.account ?? { status: 'ok' as const }),
      status: 'ok',
      error: null,
      email: update.email ?? prevMatch?.account.email ?? null,
      plan: update.rateLimits.planType ?? prevMatch?.account.plan ?? null
    },
    rateLimits: update.rateLimits,
    probedAt: timestamp,
    isFetching: false
  }
  accountCache.set(profileId, {
    bindingRevision: item.binding.bindingRevision,
    snapshot,
    savedAt: timestamp,
    expiresAt: timestamp + FRESH_CACHE_TTL_MS
  })
  persistCache(cacheDirectory, timestamp)
}

export async function probeProfileAccount(
  item: ProfileDetailItem,
  deps: ProfileAccountProbeDeps = {}
): Promise<AgentProfileAccountSnapshot> {
  const now = deps.now ?? Date.now
  const command = item.command ?? item.baseAgent
  const resolvedEnv = await (deps.resolveWrapperEnv ?? resolveProfileWrapperEnv)(
    command,
    item.preferences?.env
  ).catch(() => EMPTY_WRAPPER_ENV)

  if (!item.enabled) {
    return {
      profileId: item.binding.profileId,
      name: item.name,
      baseAgent: item.baseAgent,
      enabled: item.enabled,
      command,
      binding: item.binding,
      account: {
        status: 'unavailable',
        email: await disabledStaticEmail(item, resolvedEnv, deps),
        accountHome: disabledAccountHome(item, resolvedEnv)
      },
      rateLimits: null,
      probedAt: now(),
      isFetching: false
    }
  }

  let probed: Pick<AgentProfileAccountSnapshot, 'account' | 'rateLimits'>
  if (item.baseAgent === 'codex') {
    probed = await probeCodexProfileAccount(item, command, resolvedEnv, deps, now)
  } else if (item.baseAgent === 'antigravity') {
    probed = await runSerializedAntigravity(() =>
      probeAntigravityProfileAccount(item, command, resolvedEnv, deps, now)
    )
  } else if (item.baseAgent === 'grok') {
    probed = await probeGrokProfileAccount(item, command, resolvedEnv, deps, now)
  } else if (item.baseAgent === 'cursor') {
    probed = await probeCursorProfileAccount(command, resolvedEnv, deps)
  } else if (item.baseAgent === 'claude') {
    probed = await probeClaudeProfileAccount(command, resolvedEnv, deps)
  } else {
    probed = { account: { status: 'ok', accountHome: null }, rateLimits: null }
  }

  return {
    profileId: item.binding.profileId,
    name: item.name,
    baseAgent: item.baseAgent,
    enabled: item.enabled,
    command,
    binding: item.binding,
    ...probed,
    probedAt: now(),
    isFetching: false
  }
}

async function resolveWithCacheAndInflight(
  item: ProfileDetailItem,
  options: { refresh: boolean; missingOnly: boolean },
  deps: ProfileAccountProbeDeps
): Promise<AgentProfileAccountSnapshot> {
  const now = deps.now ?? Date.now
  const profileId = item.binding.profileId
  const cached = accountCache.get(profileId)
  const revisionMatches = cached?.bindingRevision === item.binding.bindingRevision
  if (!options.refresh && revisionMatches && cached) {
    if (options.missingOnly || cached.expiresAt > now()) {
      return syncCachedSnapshotMetadata(item, cached.snapshot)
    }
  }

  const inflightKey = `${profileId}:${item.binding.bindingRevision}`
  const existing = inflightProbes.get(inflightKey)
  if (existing && !options.refresh) {
    return existing
  }

  const previousSnapshot = revisionMatches ? cached?.snapshot : undefined
  const promise = probeProfileAccount(item, deps)
    .then((rawSnapshot) => {
      const timestamp = now()
      const merged = mergeRetainedUsageOnFailure(previousSnapshot, rawSnapshot)
      const previousWasPersistable =
        previousSnapshot !== undefined && isPersistableAccountSnapshot(previousSnapshot)
      const currentIsPersistable = isPersistableAccountSnapshot(rawSnapshot)
      accountCache.set(profileId, {
        bindingRevision: item.binding.bindingRevision,
        snapshot: merged,
        savedAt: currentIsPersistable ? timestamp : (cached?.savedAt ?? timestamp),
        expiresAt: timestamp + FRESH_CACHE_TTL_MS
      })
      if (currentIsPersistable || !previousWasPersistable) {
        persistCache(deps.cacheDirectory, timestamp)
      }
      return merged
    })
    .finally(() => {
      if (inflightProbes.get(inflightKey) === promise) {
        inflightProbes.delete(inflightKey)
      }
    })
  inflightProbes.set(inflightKey, promise)
  return promise
}

export async function listAgentProfileAccounts(
  items: readonly ProfileDetailItem[],
  options: {
    refresh?: boolean
    cacheOnly?: boolean
    missingOnly?: boolean
    profileId?: string
  } = {},
  deps: ProfileAccountProbeDeps = {}
): Promise<AgentProfileAccountSnapshot[]> {
  const now = deps.now ?? Date.now
  ensureDiskCacheHydrated(deps.cacheDirectory, now())

  const filtered = options.profileId
    ? items.filter((item) => item.binding.profileId === options.profileId)
    : items
  if (filtered.length === 0) {
    return []
  }

  if (options.cacheOnly === true) {
    return filtered.map((item) => {
      if (!item.enabled) {
        return unprobedSnapshot(item)
      }
      const cached = accountCache.get(item.binding.profileId)
      if (cached && cached.bindingRevision === item.binding.bindingRevision) {
        return syncCachedSnapshotMetadata(item, cached.snapshot)
      }
      return unprobedSnapshot(item)
    })
  }

  const results = Array.from<AgentProfileAccountSnapshot>({ length: filtered.length })
  let nextIndex = 0
  const worker = async (): Promise<void> => {
    while (nextIndex < filtered.length) {
      const idx = nextIndex++
      results[idx] = await resolveWithCacheAndInflight(
        filtered[idx]!,
        {
          refresh: options.refresh === true,
          missingOnly: options.missingOnly === true
        },
        deps
      )
    }
  }
  const workerCount = Math.min(MAX_CONCURRENCY, filtered.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return results
}
