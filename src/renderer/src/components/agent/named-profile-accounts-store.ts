import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AgentProfileAccountSnapshot } from '../../../../shared/agent-launch/contracts/named-agent-profile-account'
import { isLocalMacDesktop, localDesktop, type CodexProfile } from './use-named-codex-profiles'

export type ProfileAccountProbeMode = 'cache-only' | 'missing-only' | 'auto'

export type AccountsStoreState = {
  byId: Record<string, AgentProfileAccountSnapshot>
  cacheHydrated: boolean
  loaded: boolean
  error: boolean
  refreshingAll: boolean
  refreshingIds: ReadonlySet<string>
}

let storeState: AccountsStoreState = {
  byId: {},
  cacheHydrated: false,
  loaded: false,
  error: false,
  refreshingAll: false,
  refreshingIds: new Set()
}

let inflightCacheRead: Promise<void> | null = null
let inflightAll: Promise<void> | null = null
const storeListeners = new Set<() => void>()

export function getProfileAccountsStoreState(): AccountsStoreState {
  return storeState
}

export function subscribeProfileAccountsStore(listener: () => void): () => void {
  storeListeners.add(listener)
  return () => {
    storeListeners.delete(listener)
  }
}

export function updateProfileAccountsStore(
  updater: (prev: AccountsStoreState) => AccountsStoreState
): void {
  storeState = updater(storeState)
  for (const listener of storeListeners) {
    listener()
  }
}

export function findMissingEnabledProfileIds(profiles: readonly CodexProfile[]): string[] {
  return profiles
    .filter((profile) => {
      if (!profile.enabled) {
        return false
      }
      const cached = storeState.byId[profile.binding.profileId]
      return (
        !cached ||
        cached.binding.bindingRevision !== profile.binding.bindingRevision ||
        cached.probedAt === null
      )
    })
    .map((profile) => profile.binding.profileId)
}

function hydrateCachedAccounts(): Promise<void> {
  if (inflightCacheRead) {
    return inflightCacheRead
  }
  const run = callRuntimeRpc<{ accounts: AgentProfileAccountSnapshot[] }>(
    localDesktop,
    'settings.listAgentProfileAccounts',
    { cacheOnly: true }
  )
    .then((result) => {
      const incoming = result.accounts ?? []
      updateProfileAccountsStore((prev) => {
        const nextById: Record<string, AgentProfileAccountSnapshot> = {}
        for (const item of incoming) {
          const existing = prev.byId[item.profileId]
          const keepExisting =
            existing &&
            existing.binding.bindingRevision === item.binding.bindingRevision &&
            existing.probedAt !== null &&
            (item.probedAt === null || existing.probedAt > item.probedAt)
          nextById[item.profileId] = keepExisting ? existing : item
        }
        return { ...prev, byId: nextById, cacheHydrated: true, error: false }
      })
    })
    .catch(() => updateProfileAccountsStore((prev) => ({ ...prev, cacheHydrated: true })))
    .finally(() => {
      if (inflightCacheRead === run) {
        inflightCacheRead = null
      }
    })
  inflightCacheRead = run
  return run
}

function nextRefreshingIds(
  prev: ReadonlySet<string>,
  trackedIds: readonly string[],
  action: 'add' | 'delete'
): Set<string> {
  const next = new Set(prev)
  for (const id of trackedIds) {
    if (action === 'add') {
      next.add(id)
    } else {
      next.delete(id)
    }
  }
  return next
}

export async function fetchProfileAccounts(
  options?: {
    refresh?: boolean
    cacheOnly?: boolean
    missingOnly?: boolean
    profileId?: string
  },
  pendingMissingIds?: readonly string[]
): Promise<void> {
  if (!isLocalMacDesktop()) {
    return
  }
  if (options?.cacheOnly === true) {
    return hydrateCachedAccounts()
  }
  const singleId = options?.profileId
  const missingOnly = options?.missingOnly === true
  const forceRefresh = options?.refresh === true

  if (!singleId && inflightAll && !forceRefresh) {
    return inflightAll
  }

  const trackedIds = singleId
    ? [singleId]
    : missingOnly && pendingMissingIds?.length
      ? pendingMissingIds
      : []

  updateProfileAccountsStore((prev) => ({
    ...prev,
    error: false,
    refreshingAll: !singleId && !missingOnly ? true : prev.refreshingAll,
    refreshingIds: nextRefreshingIds(prev.refreshingIds, trackedIds, 'add')
  }))

  const run = callRuntimeRpc<{ accounts: AgentProfileAccountSnapshot[] }>(
    localDesktop,
    'settings.listAgentProfileAccounts',
    options ?? null
  )
    .then((result) => {
      const incoming = result.accounts ?? []
      updateProfileAccountsStore((prev) => {
        const nextById = singleId ? { ...prev.byId } : {}
        for (const item of incoming) {
          nextById[item.profileId] = item
        }
        return {
          ...prev,
          byId: nextById,
          cacheHydrated: true,
          loaded: singleId ? prev.loaded : true,
          error: false,
          refreshingAll: !singleId && !missingOnly ? false : prev.refreshingAll,
          refreshingIds: nextRefreshingIds(prev.refreshingIds, trackedIds, 'delete')
        }
      })
    })
    .catch(() => {
      updateProfileAccountsStore((prev) => ({
        ...prev,
        cacheHydrated: true,
        loaded: singleId ? prev.loaded : true,
        error: true,
        refreshingAll: !singleId && !missingOnly ? false : prev.refreshingAll,
        refreshingIds: nextRefreshingIds(prev.refreshingIds, trackedIds, 'delete')
      }))
    })
    .finally(() => {
      if (!singleId && inflightAll === run) {
        inflightAll = null
      }
    })

  if (!singleId) {
    inflightAll = run
  }
  return run
}

export function triggerProbeForMode(
  mode: ProfileAccountProbeMode,
  profiles: readonly CodexProfile[]
): void {
  if (mode === 'cache-only') {
    return
  }
  const missingIds = findMissingEnabledProfileIds(profiles)
  if (mode === 'missing-only') {
    if (missingIds.length > 0) {
      void fetchProfileAccounts({ missingOnly: true }, missingIds)
    }
    return
  }
  if (!storeState.loaded || missingIds.length > 0) {
    void fetchProfileAccounts({ refresh: false })
  }
}
