import type { TuiAgent } from '../catalog/tui-agent'
import { isNativeLocalLocation } from '../../execution-host/execution-host'
import type { ExecutionHostId } from '../../execution-host/execution-host'

export function wrapperPrefixForAgent(agent: TuiAgent): string {
  if (agent === 'antigravity') {
    return 'agy'
  }
  if (agent === 'cursor') {
    return 'cursor-agent'
  }
  return agent
}

/** Serializable identity only. Paths and credentials stay on the execution host. */
export type AgentProfileBinding = Readonly<{
  executionHostId: ExecutionHostId
  profileId: string
  bindingRevision: string
}>

export function sameAgentProfileBinding(a: AgentProfileBinding, b: AgentProfileBinding): boolean {
  return (
    a.executionHostId === b.executionHostId &&
    a.profileId === b.profileId &&
    a.bindingRevision === b.bindingRevision
  )
}

export type CodexProfileIdentity = Readonly<{ binding: AgentProfileBinding; accountDigest: string }>

export function validSessionProfile(
  record: Record<string, unknown>,
  location: Parameters<typeof isNativeLocalLocation>[0]
): boolean {
  if (record.agentProfile !== undefined) {
    return (
      record.provider !== 'codex' &&
      record.codexProfile === undefined &&
      isNativeLocalLocation(location) &&
      isLocalAgentProfileBinding(record.agentProfile)
    )
  }
  if (record.codexProfile === undefined) {
    return true
  }
  return (
    record.provider === 'codex' &&
    isNativeLocalLocation(location) &&
    isCodexProfileIdentity(record.codexProfile)
  )
}

function isCodexProfileIdentity(value: unknown): value is CodexProfileIdentity {
  if (!value || typeof value !== 'object' || !('binding' in value) || !('accountDigest' in value)) {
    return false
  }
  const { binding, accountDigest } = value
  return (
    typeof accountDigest === 'string' &&
    /^[a-f0-9]{64}$/.test(accountDigest) &&
    isLocalAgentProfileBinding(binding)
  )
}

export function isLocalAgentProfileBinding(binding: unknown): binding is AgentProfileBinding {
  return (
    !!binding &&
    typeof binding === 'object' &&
    'executionHostId' in binding &&
    binding.executionHostId === 'local' &&
    'profileId' in binding &&
    typeof binding.profileId === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      binding.profileId
    ) &&
    'bindingRevision' in binding &&
    typeof binding.bindingRevision === 'string' &&
    /^[a-f0-9]{64}$/.test(binding.bindingRevision)
  )
}

type SessionProfile = { agentProfile?: AgentProfileBinding; codexProfile?: CodexProfileIdentity }
export function sameSessionProfile(a: SessionProfile, b: SessionProfile): boolean {
  if (a.agentProfile || b.agentProfile) {
    return (
      !!a.agentProfile &&
      !!b.agentProfile &&
      sameAgentProfileBinding(a.agentProfile, b.agentProfile)
    )
  }
  return sameCodexProfile(a.codexProfile, b.codexProfile)
}

export function sameCodexProfile(a?: CodexProfileIdentity, b?: CodexProfileIdentity): boolean {
  if (!a || !b) {
    return a === b
  }
  return a.accountDigest === b.accountDigest && sameAgentProfileBinding(a.binding, b.binding)
}
