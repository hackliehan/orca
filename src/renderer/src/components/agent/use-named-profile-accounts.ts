import { useCallback, useEffect, useMemo, useState } from 'react'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentProfileAccountSnapshot } from '../../../../shared/agent-launch/contracts/named-agent-profile-account'
import {
  fetchProfileAccounts,
  getProfileAccountsStoreState,
  subscribeProfileAccountsStore,
  triggerProbeForMode,
  updateProfileAccountsStore,
  type AccountsStoreState,
  type ProfileAccountProbeMode
} from './named-profile-accounts-store'
import {
  onProfilesChanged,
  useNamedCodexProfiles,
  type CodexProfile
} from './use-named-codex-profiles'

export type { ProfileAccountProbeMode }

function placeholderSnapshot(
  profile: CodexProfile,
  isFetching: boolean
): AgentProfileAccountSnapshot {
  return {
    profileId: profile.binding.profileId,
    name: profile.name,
    baseAgent: profile.baseAgent,
    enabled: profile.enabled,
    command: profile.command,
    binding: profile.binding,
    account: { status: 'unavailable' },
    rateLimits: null,
    probedAt: null,
    isFetching
  }
}

export type NamedProfileAccountsResult = {
  active: boolean
  loading: boolean
  refreshing: boolean
  error: boolean
  accounts: AgentProfileAccountSnapshot[]
  refreshingIds: ReadonlySet<string>
  refreshAll: () => Promise<void>
  refreshOne: (profileId: string) => Promise<void>
}

export function profileAccountsForAgent(
  accounts: readonly AgentProfileAccountSnapshot[],
  agent: TuiAgent
): AgentProfileAccountSnapshot[] {
  return accounts.filter((item) => item.baseAgent === agent)
}

export function useNamedProfileAccounts(
  enabled: boolean,
  probe: boolean | ProfileAccountProbeMode = 'missing-only'
): NamedProfileAccountsResult {
  const mode: ProfileAccountProbeMode =
    typeof probe === 'string' ? probe : probe ? 'auto' : 'cache-only'
  const catalog = useNamedCodexProfiles(enabled)
  const active = catalog.active
  const [state, setState] = useState<AccountsStoreState>(() => getProfileAccountsStoreState())

  useEffect(() => {
    if (!active) {
      return
    }
    const sync = () => setState(getProfileAccountsStoreState())
    const unsubscribeStore = subscribeProfileAccountsStore(sync)
    sync()
    const unsubscribeProfiles = onProfilesChanged(() => {
      updateProfileAccountsStore((prev) => ({
        ...prev,
        cacheHydrated: false,
        loaded: false,
        error: false
      }))
      void fetchProfileAccounts({ cacheOnly: true })
    })
    return () => {
      unsubscribeStore()
      unsubscribeProfiles()
    }
  }, [active])

  const profiles = catalog.profiles
  const catalogKey = useMemo(
    () =>
      (profiles ?? [])
        .map((item) => `${item.binding.profileId}:${item.binding.bindingRevision}:${item.enabled}`)
        .join('|'),
    [profiles]
  )

  useEffect(() => {
    if (!active || !profiles || profiles.length === 0) {
      return
    }
    if (!getProfileAccountsStoreState().cacheHydrated) {
      void fetchProfileAccounts({ cacheOnly: true }).then(() => {
        triggerProbeForMode(mode, profiles)
      })
      return
    }
    triggerProbeForMode(mode, profiles)
  }, [active, mode, profiles, catalogKey, state.cacheHydrated])

  const accounts = useMemo((): AgentProfileAccountSnapshot[] => {
    if (!active || !profiles || profiles.length === 0) {
      return []
    }
    return profiles.map((profile) => {
      const id = profile.binding.profileId
      const cached = state.byId[id]
      const matchesRevision =
        cached && cached.binding.bindingRevision === profile.binding.bindingRevision
      const itemFetching = state.refreshingIds.has(id) || (state.refreshingAll && profile.enabled)
      if (!matchesRevision || cached.enabled !== profile.enabled) {
        return placeholderSnapshot(profile, itemFetching)
      }
      return {
        ...cached,
        name: profile.name,
        enabled: profile.enabled,
        command: profile.command,
        isFetching: itemFetching
      }
    })
  }, [active, profiles, state])

  const refreshAll = useCallback(async () => {
    if (active) {
      await fetchProfileAccounts({ refresh: true })
    }
  }, [active])

  const refreshOne = useCallback(
    async (profileId: string) => {
      if (active) {
        await fetchProfileAccounts({ refresh: true, profileId })
      }
    },
    [active]
  )

  return {
    active,
    loading: active && catalog.loading && accounts.length === 0,
    refreshing: state.refreshingAll || state.refreshingIds.size > 0,
    error: catalog.error || state.error,
    accounts,
    refreshingIds: state.refreshingIds,
    refreshAll,
    refreshOne
  }
}
