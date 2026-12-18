import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AgentLaunchResult } from '../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { LaunchSource } from '../../../../shared/telemetry/schemas/telemetry-property-schemas'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  getCachedLocalProfilesCatalog,
  isLocalMacDesktop,
  localDesktop,
  profileFailure,
  publishProfilesChanged,
  refreshLocalProfilesCatalog,
  type CodexProfile
} from './use-named-codex-profiles'

export function defaultInstanceId(): string | null {
  return isLocalMacDesktop() ? getCachedLocalProfilesCatalog().defaultProfileId : null
}

export async function setDefaultInstance(id: string | null): Promise<boolean> {
  if (!isLocalMacDesktop()) {
    return false
  }
  try {
    await callRuntimeRpc(localDesktop, 'settings.mutateAgentProfiles', {
      type: 'default',
      profileId: id
    })
    await refreshLocalProfilesCatalog().catch(() => {})
    publishProfilesChanged()
    return true
  } catch (error) {
    toast.error(profileFailure(error))
    return false
  }
}

export function launchInstance(
  profile: CodexProfile,
  worktreeId: string,
  groupId?: string,
  surface = profile.preferences?.opensAs ?? (profile.supportsChat ? 'chat' : 'terminal'),
  options?: {
    presentation?: 'focused' | 'background'
    prompt?: { text: string; delivery: 'submit' | 'draft' }
    sessionOptions?: Record<string, string>
    cwd?: string
    launchSource?: LaunchSource
  }
): Promise<AgentLaunchResult | null> {
  const request = {
    agent: profile.baseAgent,
    surface,
    profileBinding: profile.binding,
    target: { kind: 'existing', worktree: `id:${worktreeId}` },
    ...(groupId ? { placement: { groupId } } : {}),
    ...(options?.prompt ? { prompt: options.prompt } : {}),
    ...(options?.sessionOptions ? { sessionOptions: options.sessionOptions } : {}),
    ...(surface === 'terminal' && options?.cwd ? { cwd: options.cwd } : {}),
    ...(options?.launchSource ? { launchSource: options.launchSource } : {}),
    presentation: options?.presentation ?? 'focused',
    operationId: createStructuredAgentSessionOperationId(createNonSecureContextUuid)
  }
  return callRuntimeRpc<AgentLaunchResult>(localDesktop, 'agent.launchNamedProfile', request).catch(
    (error) => {
      toast.error(profileFailure(error))
      return null
    }
  )
}

export function launchDefaultInstance(
  expectedId: string | null,
  worktreeId: string,
  groupId: string | undefined,
  current: () => boolean,
  options?: { presentation?: 'focused' | 'background' }
): Promise<AgentLaunchResult | null> {
  return refreshLocalProfilesCatalog()
    .then((catalog) => {
      if (!current()) {
        return null
      }
      if (expectedId !== null && catalog.defaultProfileId !== expectedId) {
        throw new Error('agent_profile_unavailable')
      }
      const targetId = expectedId ?? catalog.defaultProfileId
      if (!targetId) {
        return null
      }
      const selected = catalog.profiles.find(
        (item) => item.binding.profileId === targetId && item.enabled
      )
      if (!selected) {
        throw new Error('agent_profile_unavailable')
      }
      return launchInstance(selected, worktreeId, groupId, undefined, options)
    })
    .catch((error) => {
      toast.error(profileFailure(error))
      return null
    })
}
