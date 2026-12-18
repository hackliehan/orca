import type { AgentLaunchResult } from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { executeAgentLaunch } from '../../../../agent-launch/agent-launch-executor'
import { agentLaunchSurfaceFactory } from './agent-launch-surfaces'
import { agentLaunchWorkspaceFactory } from './agent-launch-worktree-creation'
import type { resolveUnlaunchedIntent } from './agent-launch-intent-resolution'
import type { HostLaunchContext } from './agent-launch-host-context'
import type { ReplaySafeLaunch } from './agent-launch-replay'
import { agentLaunchCallerNavigationId, selectLaunchedTab } from './agent-launch-caller-selection'
import { withPlacement, type AgentLaunchView } from './agent-launch-tab-publication'

export async function runAgentLaunch(
  { intent, decidedMode }: Awaited<ReturnType<typeof resolveUnlaunchedIntent>>,
  context: HostLaunchContext,
  view: AgentLaunchView,
  replaySafe?: ReplaySafeLaunch
): Promise<AgentLaunchResult> {
  const callerNavigationId = agentLaunchCallerNavigationId(context)
  const result = await executeAgentLaunch({
    runtime: context.runtime,
    intent,
    decidedMode,
    ...(context.agentLaunchPolicy?.signal && { signal: context.agentLaunchPolicy.signal }),
    surfaces: agentLaunchSurfaceFactory(
      context,
      replaySafe?.attachOperationId,
      replaySafe?.callerKey,
      // Workspace creation keeps host-wide chat activation, so the host's other clients open the new workspace on the chat.
      callerNavigationId !== null && intent.target.kind === 'existing',
      replaySafe?.terminalSpawn,
      view
    ),
    workspaces: agentLaunchWorkspaceFactory(context, intent.agent),
    // The tab is shown as it is published, not after a prompt that can take a minute to land.
    onSurfacePublished: async (surface) => {
      try {
        context.agentLaunchPolicy?.onSurfacePublished?.(surface)
      } catch (error) {
        console.warn('[agent-launch] publication bookkeeping failed', error)
      }
      view.early?.surfacePublished(surface)
      replaySafe?.recordSurface(withPlacement(surface, view))
      if (
        context.profileBinding &&
        view.presentation === 'focused' &&
        surface.outcome.kind === 'structured'
      ) {
        context.runtime.focusLaunchedChatInHostWindow(
          surface.worktreeId,
          surface.outcome.sessionId,
          {
            inPlace: true
          }
        )
        return
      }
      await selectLaunchedTab(
        context,
        surface,
        view.presentation,
        callerNavigationId,
        intent.target.kind !== 'existing'
      )
    }
  })
  return withPlacement(result, view)
}
