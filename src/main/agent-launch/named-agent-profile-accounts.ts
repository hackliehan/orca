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
  loadAccountEntries,
  FRESH_CACHE_TTL_MS,
  type CacheEntry,
  mergeRetainedUsageOnFailure,
  saveAccountEntries,
  syncCachedSnapshotMetadata,
  unprobedSnapshot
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

const MAX_CONCURRENCY = 2

type AccountCache = {
  entries: Map<string, CacheEntry>
  probes: Map<string, { revision: string; promise: Promise<AgentProfileAccountSnapshot> }>
  invalidated: Map<string, number>
  ready: Promise<void>
}

const caches = new Map<string | undefined, AccountCache>()
let antigravityProbeTail: Promise<void> = Promise.resolve()

function accountCacheFor(directory: string | undefined, now: number): AccountCache {
  const existing = caches.get(directory)
  if (existing) {
    return existing
  }
  const entries = new Map<string, CacheEntry>()
  const ready = directory ? loadAccountEntries(directory, entries, now) : Promise.resolve()
  const cache: AccountCache = { entries, ready, probes: new Map(), invalidated: new Map() }
  caches.set(directory, cache)
  return cache
}

async function persistCache(cache: AccountCache, cacheDirectory: string | undefined, now: number) {
  if (!cacheDirectory || caches.get(cacheDirectory) !== cache) {
    return
  }
  await saveAccountEntries(cacheDirectory, cache.entries, now)
}

function runSerializedAntigravity<T>(task: () => Promise<T>): Promise<T> {
  const previous = antigravityProbeTail
  let release!: () => void
  antigravityProbeTail = new Promise<void>((resolve) => {
    release = resolve
  })
  return previous.then(task).finally(release)
}

export async function invalidateProfileAccountCache(profileId?: string, cacheDirectory?: string) {
  if (!cacheDirectory && !profileId) {
    caches.clear()
    clearAgyVersionCache()
    return
  }
  const now = Date.now()
  const cache = accountCacheFor(cacheDirectory, now)
  await cache.ready
  if (profileId) {
    cache.invalidated.set(profileId, (cache.invalidated.get(profileId) ?? 0) + 1)
    cache.probes.delete(profileId)
    cache.entries.delete(profileId)
  } else {
    cache.entries.clear()
    cache.probes.clear()
    clearAgyVersionCache()
    const saved = persistCache(cache, cacheDirectory, now)
    caches.delete(cacheDirectory)
    return saved
  }
  await persistCache(cache, cacheDirectory, now)
}

export async function recordProfileAccountUsage(
  item: ProfileDetailItem,
  update: { rateLimits: ProviderRateLimits; email?: string | null },
  cacheDirectory?: string,
  now: () => number = Date.now
) {
  const timestamp = now()
  const cache = accountCacheFor(cacheDirectory, timestamp)
  await cache.ready
  const profileId = item.binding.profileId
  cache.probes.delete(profileId)
  const previous = cache.entries.get(profileId)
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
  cache.entries.set(profileId, {
    bindingRevision: item.binding.bindingRevision,
    snapshot,
    savedAt: timestamp,
    expiresAt: timestamp + FRESH_CACHE_TTL_MS
  })
  await persistCache(cache, cacheDirectory, timestamp)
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
  cache: AccountCache,
  item: ProfileDetailItem,
  options: { refresh: boolean; missingOnly: boolean },
  deps: ProfileAccountProbeDeps
): Promise<AgentProfileAccountSnapshot> {
  const now = deps.now ?? Date.now
  const profileId = item.binding.profileId
  const cached = cache.entries.get(profileId)
  const revisionMatches = cached?.bindingRevision === item.binding.bindingRevision
  if (!options.refresh && revisionMatches && cached) {
    if (options.missingOnly || cached.expiresAt > now()) {
      return syncCachedSnapshotMetadata(item, cached.snapshot)
    }
  }

  const existing = cache.probes.get(profileId)
  if (existing?.revision === item.binding.bindingRevision && !options.refresh) {
    return existing.promise
  }

  const previousSnapshot = revisionMatches ? cached?.snapshot : undefined
  const promise = probeProfileAccount(item, deps)
    .then(async (rawSnapshot) => {
      if (
        cache.probes.get(profileId)?.promise !== promise ||
        caches.get(deps.cacheDirectory) !== cache
      ) {
        return unprobedSnapshot(item)
      }
      const timestamp = now()
      const merged = mergeRetainedUsageOnFailure(previousSnapshot, rawSnapshot)
      const previousWasPersistable =
        previousSnapshot !== undefined && isPersistableAccountSnapshot(previousSnapshot)
      const currentIsPersistable = isPersistableAccountSnapshot(rawSnapshot)
      cache.entries.set(profileId, {
        bindingRevision: item.binding.bindingRevision,
        snapshot: merged,
        savedAt: currentIsPersistable ? timestamp : (cached?.savedAt ?? timestamp),
        expiresAt: timestamp + FRESH_CACHE_TTL_MS
      })
      if (currentIsPersistable || !previousWasPersistable) {
        await persistCache(cache, deps.cacheDirectory, timestamp)
      }
      return merged
    })
    .finally(() => {
      if (cache.probes.get(profileId)?.promise === promise) {
        cache.probes.delete(profileId)
      }
    })
  cache.probes.set(profileId, { revision: item.binding.bindingRevision, promise })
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
  const cache = accountCacheFor(deps.cacheDirectory, now())
  const versions = new Map(cache.invalidated)
  await cache.ready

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
      const cached = cache.entries.get(item.binding.profileId)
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
      const item = filtered[idx]!
      const id = item.binding.profileId
      if (
        cache.invalidated.get(id) !== versions.get(id) ||
        caches.get(deps.cacheDirectory) !== cache
      ) {
        results[idx] = unprobedSnapshot(item)
        continue
      }
      results[idx] = await resolveWithCacheAndInflight(
        cache,
        item,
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
