import {
  NAMED_CODEX_CHAT_CAPABILITY,
  NAMED_CODEX_TERMINAL_CAPABILITY
} from '../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { AgentProfileBinding } from '../../../../../shared/agent-launch/contracts/named-agent-profile'
import type { AgentLaunchResult } from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { RpcContext } from '../../core'

/** An in-process launch: `onSurfacePublished` sees the tab as it is published; an aborted
 *  `signal` (its caller gave up) stops the launch at its next boundary. */
export type HostLaunchContext = RpcContext & {
  profileBinding?: AgentProfileBinding
  profilePlacement?: { groupId?: string; afterTabId?: string }
  profileSurface?: 'chat' | 'terminal'
  agentLaunchPolicy?: {
    onSurfacePublished?: (surface: AgentLaunchResult) => void
    signal?: AbortSignal
    deliverTerminalPromptAfterStart?: true
    assertActive?: () => void
  }
}

export function pluginAgentLaunchPolicy(
  context: RpcContext
): HostLaunchContext['agentLaunchPolicy'] {
  const plugin = context.plugin
  const onSurfacePublished = plugin?.onAgentLaunchPublished
  return onSurfacePublished
    ? {
        onSurfacePublished,
        signal: context.signal,
        deliverTerminalPromptAfterStart: true,
        assertActive: plugin?.assertActive
      }
    : undefined
}

export function namedLaunchContext(
  context: RpcContext,
  profileBinding: AgentProfileBinding,
  profileSurface: 'chat' | 'terminal'
): HostLaunchContext {
  const capability =
    profileSurface === 'chat' ? NAMED_CODEX_CHAT_CAPABILITY : NAMED_CODEX_TERMINAL_CAPABILITY
  if (
    context.caller?.kind !== 'desktop' ||
    context.callerScope?.kind !== 'owner' ||
    context.plugin !== undefined ||
    process.platform !== 'darwin' ||
    !context.clientCapabilities?.includes(capability)
  ) {
    throw new Error('agent_profile_launch_unsupported')
  }
  return { ...context, profileBinding, profileSurface }
}
