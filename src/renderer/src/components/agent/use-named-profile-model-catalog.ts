import { useCallback, useEffect, useRef, useState } from 'react'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-wire'
import { localDesktop, type CodexProfile } from './use-named-codex-profiles'

function cacheKey(profile: CodexProfile, worktreeId?: string): string {
  return JSON.stringify([
    profile.baseAgent,
    profile.binding.profileId,
    profile.binding.bindingRevision,
    worktreeId ?? ''
  ])
}

export function useNamedProfileModelCatalog(
  profile: CodexProfile | null | undefined,
  worktreeId?: string,
  enabled = true
): {
  catalog: AgentSessionModelCatalogResult | null
  loading: boolean
  failed: boolean
  refresh: () => void
} {
  const key = profile && enabled ? cacheKey(profile, worktreeId) : null
  const [state, setState] = useState<{
    key: string | null
    catalog: AgentSessionModelCatalogResult | null
    loading: boolean
    failed?: boolean
  }>({ key, catalog: null, loading: !!key })
  const requestEpoch = useRef(0)

  const invalidate = useCallback(() => {
    requestEpoch.current++
  }, [])
  const load = useCallback(
    async (targetProfile: CodexProfile, targetKey: string, relist: boolean) => {
      const epoch = ++requestEpoch.current
      setState((prev) => ({
        key: targetKey,
        catalog: prev.key === targetKey ? prev.catalog : null,
        loading: true
      }))
      const baseParams = {
        agent: targetProfile.baseAgent,
        profileBinding: targetProfile.binding,
        ...(worktreeId ? { worktree: `id:${worktreeId}` } : {})
      }
      try {
        let result = await callStructuredAgentSession<AgentSessionModelCatalogResult>(
          localDesktop,
          'agentSession.modelCatalog',
          { ...baseParams, ...(relist ? { relist: true as const } : {}) }
        )
        const deadline = Date.now() + 120_000
        while (result.listingInProgress && !result.unavailable && Date.now() < deadline) {
          if (requestEpoch.current !== epoch) {
            return
          }
          if (result.origin !== 'unknown' || result.instanceDefault) {
            setState({ key: targetKey, catalog: result, loading: true })
          }
          result = await callStructuredAgentSession<AgentSessionModelCatalogResult>(
            localDesktop,
            'agentSession.modelCatalog',
            { ...baseParams, waitForListing: true }
          )
        }
        if (requestEpoch.current !== epoch) {
          return
        }
        const failed = !!(
          result.unavailable ||
          result.listingFailed ||
          result.listingInProgress ||
          result.origin === 'unknown' ||
          !result.models.length
        )
        setState({ key: targetKey, catalog: result, loading: false, failed })
      } catch {
        if (requestEpoch.current === epoch) {
          setState((prev) => ({
            key: targetKey,
            catalog: prev.key === targetKey ? prev.catalog : null,
            failed: true,
            loading: false
          }))
        }
      }
    },
    [worktreeId]
  )

  useEffect(() => {
    if (!profile || !enabled || !key || !profile.enabled || !profile.supportsChat) {
      requestEpoch.current++
      setState({ key: null, catalog: null, loading: false })
      return
    }
    void load(profile, key, false)
    return invalidate
  }, [profile, enabled, key, load, invalidate])

  const refresh = useCallback(() => {
    if (!profile || !enabled || !key || !profile.enabled || !profile.supportsChat) {
      return
    }
    void load(profile, key, true)
  }, [profile, enabled, key, load])

  return {
    catalog: state.key === key ? state.catalog : null,
    loading: state.key === key ? state.loading : false,
    failed: state.key === key && !!state.failed,
    refresh
  }
}
