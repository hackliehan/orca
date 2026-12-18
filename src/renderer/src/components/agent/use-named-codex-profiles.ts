import { useCallback, useEffect, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AgentProfileBinding } from '../../../../shared/agent-launch/contracts/named-agent-profile'
import {
  NAMED_CODEX_CHAT_CAPABILITY,
  NAMED_CODEX_TERMINAL_CAPABILITY
} from '../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { InstancePreferences } from '../../../../shared/rpc-contract/agent-launch/agent-launch-settings-params'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'

export type CodexProfile = {
  supportsChat?: boolean
  baseAgent: TuiAgent
  command: string
  preferences?: InstancePreferences
  digestChanged?: boolean
  name: string
  enabled: boolean
  binding: AgentProfileBinding
}

export type LocalProfilesSnapshot = {
  loaded: boolean
  error: boolean
  profiles: CodexProfile[]
  chatAgents?: string[]
  capabilities: string[]
  defaultProfileId: string | null
}

export const localDesktop = { kind: 'local' } as const
const PROFILE_CHANGED = 'orca:local-codex-profiles-changed'
const WINDOW_SOURCE_ID = Math.random().toString(36).slice(2)
const EMPTY_SNAPSHOT: LocalProfilesSnapshot = {
  loaded: false,
  error: false,
  profiles: [],
  capabilities: [],
  defaultProfileId: null
}

let cachedSnapshot: LocalProfilesSnapshot = EMPTY_SNAPSHOT
let inflightRefresh: Promise<LocalProfilesSnapshot> | null = null
let snapshotEpoch = 0
const snapshotListeners = new Set<() => void>()
const broadcastListeners = new Set<() => void>()

function invalidateLocalProfilesCatalog() {
  snapshotEpoch++
  inflightRefresh = null
  cachedSnapshot = { ...cachedSnapshot, loaded: false, error: false }
}

const syncChannel =
  typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel(PROFILE_CHANGED)
    : null

if (typeof window !== 'undefined') {
  window.addEventListener(PROFILE_CHANGED, invalidateLocalProfilesCatalog)
  syncChannel?.addEventListener('message', (event: MessageEvent<{ source?: string } | null>) => {
    if (event.data?.source === WINDOW_SOURCE_ID) {
      return
    }
    invalidateLocalProfilesCatalog()
    for (const listener of broadcastListeners) {
      listener()
    }
  })
}

export function isLocalMacDesktop(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.api?.platform?.get()?.platform === 'darwin' &&
    typeof window.api?.runtime?.call === 'function'
  )
}

function notifySnapshotListeners() {
  for (const listener of snapshotListeners) {
    listener()
  }
}

export function getCachedLocalProfilesCatalog(): LocalProfilesSnapshot {
  return cachedSnapshot
}

export function refreshLocalProfilesCatalog(): Promise<LocalProfilesSnapshot> {
  if (!isLocalMacDesktop()) {
    return Promise.resolve({ ...EMPTY_SNAPSHOT, loaded: true })
  }
  const epoch = snapshotEpoch
  const pending = callRuntimeRpc<{
    profiles: CodexProfile[]
    chatAgents?: string[]
    capabilities: string[]
    defaultProfileId?: string | null
  }>(localDesktop, 'settings.getAgentProfiles')
    .then((value): LocalProfilesSnapshot => {
      const next: LocalProfilesSnapshot = {
        loaded: true,
        error: false,
        chatAgents: value.chatAgents ?? ['codex'],
        profiles: (value.profiles ?? []).map((row) => ({
          ...row,
          supportsChat: row.supportsChat ?? (value.chatAgents ?? ['codex']).includes(row.baseAgent)
        })),
        capabilities: value.capabilities ?? [],
        defaultProfileId: value.defaultProfileId ?? null
      }
      if (epoch === snapshotEpoch) {
        cachedSnapshot = next
        notifySnapshotListeners()
      }
      return next
    })
    .catch((error): LocalProfilesSnapshot => {
      if (epoch === snapshotEpoch) {
        cachedSnapshot = {
          ...EMPTY_SNAPSHOT,
          loaded: true,
          error: true
        }
        notifySnapshotListeners()
      }
      throw error
    })
    .finally(() => {
      if (inflightRefresh === pending) {
        inflightRefresh = null
      }
    })
  inflightRefresh = pending
  return pending
}

export function ensureLocalProfilesCatalog(): Promise<LocalProfilesSnapshot> {
  if (!isLocalMacDesktop()) {
    return Promise.resolve({ ...EMPTY_SNAPSHOT, loaded: true })
  }
  if (cachedSnapshot.loaded && !cachedSnapshot.error) {
    return Promise.resolve(cachedSnapshot)
  }
  return inflightRefresh ?? refreshLocalProfilesCatalog()
}

export function useNamedCodexProfiles(local: boolean) {
  const active = local && isLocalMacDesktop()
  const [snapshot, setSnapshot] = useState<LocalProfilesSnapshot>(() =>
    getCachedLocalProfilesCatalog()
  )
  const reload = useCallback(() => {
    if (!active) {
      return
    }
    void (inflightRefresh ?? refreshLocalProfilesCatalog()).catch(() => {})
  }, [active])

  useEffect(() => {
    if (!active) {
      return
    }
    const sync = () => setSnapshot(getCachedLocalProfilesCatalog())
    snapshotListeners.add(sync)
    sync()
    const unsubscribe = onProfilesChanged(() => {
      void (inflightRefresh ?? refreshLocalProfilesCatalog()).catch(() => {})
    })
    void (inflightRefresh ?? refreshLocalProfilesCatalog()).catch(() => {})
    return () => {
      snapshotListeners.delete(sync)
      unsubscribe()
    }
  }, [active])

  return {
    active,
    loading: active && !snapshot.loaded,
    error: active && snapshot.error,
    reload,
    profiles: active && !snapshot.error ? snapshot.profiles : undefined,
    defaultProfileId: active && !snapshot.error ? snapshot.defaultProfileId : null,
    chat: active && snapshot.capabilities.includes(NAMED_CODEX_CHAT_CAPABILITY),
    terminal: active && snapshot.capabilities.includes(NAMED_CODEX_TERMINAL_CAPABILITY)
  }
}

export function profileFailure(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  const connectMatch = /agent_profile_connect_failed:([^\s\r\n]+)/.exec(message)
  if (connectMatch) {
    return translate(
      'profiles.connectFailedWithCmd',
      'Could not connect to {{command}}. Run it in a terminal to update its proxy port or re-whitelist.',
      { command: connectMatch[1]! }
    )
  }
  if (message.includes('agent_profile_connect_failed')) {
    return translate(
      'profiles.connectFailed',
      'Could not connect to this agent wrapper. Run it in a terminal to update its proxy port or re-whitelist.'
    )
  }
  if (message.includes('agent_profile_reserved_environment')) {
    return translate('profiles.errReservedEnv', 'Account, proxy and secret overrides are reserved.')
  }
  if (message.includes('agent_profile_terminal_active')) {
    return translate(
      'profiles.errTerminalActive',
      'Close the terminals running this instance before changing its script, disabling or removing it.'
    )
  }
  if (message.includes('agent_profile_account_unknown')) {
    return translate(
      'profiles.errAccountUnknown',
      'Chat requires a signed-in ChatGPT account. Check the login used by this script.'
    )
  }
  if (/agent_profile_(home|account)_mismatch/.test(message)) {
    return translate(
      'profiles.errAccountMismatch',
      'This chat belongs to a different Codex account or home. Restore the original login or start a new chat.'
    )
  }
  if (message.includes('agent_profile_duplicate')) {
    return translate('profiles.errDuplicate', 'An instance with this name already exists.')
  }
  if (message.includes('agent_profile_wrapper_unavailable')) {
    return translate('profiles.errWrapperUnavailable', 'Choose an executable file on this Mac.')
  }
  if (message.includes('agent_profile_wrapper_changed')) {
    return translate(
      'profiles.errWrapperChanged',
      'The script changed. Re-trust it in Settings before launching.'
    )
  }
  if (/agent_profile_(binding_mismatch|unavailable|write_conflict)/.test(message)) {
    return translate(
      'profiles.errUnavailable',
      'The instance changed or is disabled. Refresh and check its settings.'
    )
  }
  return translate(
    'profiles.errGeneric',
    'Could not complete the action. Check the local agent in Settings.'
  )
}

export function publishProfilesChanged() {
  invalidateLocalProfilesCatalog()
  window.dispatchEvent(new Event(PROFILE_CHANGED))
  syncChannel?.postMessage({ source: WINDOW_SOURCE_ID })
}

export function onProfilesChanged(read: () => void) {
  broadcastListeners.add(read)
  window.addEventListener(PROFILE_CHANGED, read)
  return () => {
    broadcastListeners.delete(read)
    window.removeEventListener(PROFILE_CHANGED, read)
  }
}

type Label = { name: string | null; enabled: boolean }

function scheduleProfileRetry(retry: () => void, attempt: number) {
  return window.setTimeout(retry, 200 * 2 ** attempt)
}

export function useProfileTabState(
  local: boolean,
  sessionId?: string,
  paneKey: string | null = null,
  pty?: string | null
) {
  const key = local && (sessionId || paneKey) ? JSON.stringify([sessionId, paneKey, pty]) : null
  const [result, setResult] = useState<{ key: string; label: Label | null }>()
  useEffect(() => {
    if (!key || (!sessionId && !paneKey) || !isLocalMacDesktop()) {
      return
    }
    let version = 0
    let timer: number | undefined
    const read = (attempt = 0) => {
      window.clearTimeout(timer)
      version += 1
      const request = version
      const commit = (label: Label | null | { pending: true }) => {
        if (request !== version) {
          return
        }
        if (label && 'pending' in label) {
          if (attempt < 5) {
            timer = scheduleProfileRetry(() => read(attempt + 1), attempt)
          }
          setResult({ key, label: null })
          return
        }
        setResult({ key, label })
      }
      void callRuntimeRpc<Label | null | { pending: true }>(
        localDesktop,
        'settings.getAgentProfileTab',
        sessionId ? { sessionId } : { paneKey }
      ).then(commit, () => commit(null))
    }
    read()
    const unsubscribe = onProfilesChanged(() => read())
    return () => {
      version += 1
      window.clearTimeout(timer)
      unsubscribe()
    }
  }, [key, sessionId, paneKey])
  return !key ? null : result?.key === key ? result.label : undefined
}
