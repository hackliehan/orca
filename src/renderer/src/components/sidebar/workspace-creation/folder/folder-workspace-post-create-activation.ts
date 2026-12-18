import type { AgentStartupPlan } from '../../../../../../shared/agent-launch/startup/tui-agent-startup'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { FolderWorkspaceCreateResult } from '../../../../../../shared/folder-workspaces/folder-workspace-create'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { seedNativeChatLaunchDraftForAgentTab } from '@/lib/agent-session/launch/prompt/agent-launch-prompt-delivery'
import type { planAgentSessionLaunch } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { beginStructuredAgentSessionProvisionalLaunch } from '@/lib/agent-session/structured-agent-session-provisional-tab'
import { activateAndRevealFolderWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { ensureAgentStartupInTerminal } from '@/lib/workspace/creation/new-workspace'
import type { WorktreeStartupPayload } from '@/lib/workspace/creation/worktree-startup-payload'

export function activateCreatedFolderWorkspace({
  workspaceId,
  result,
  launchFailed,
  quickAgent,
  structuredLaunch,
  hostStartsTerminal,
  startup,
  startupPlan,
  plan,
  agentArgs,
  launchDraftPrompt,
  runtimeEnvironmentId,
  onInstanceReady
}: {
  workspaceId: string
  result: FolderWorkspaceCreateResult
  launchFailed: boolean
  quickAgent: TuiAgent | null
  structuredLaunch: boolean
  hostStartsTerminal: boolean
  startup: WorktreeStartupPayload | undefined
  startupPlan: AgentStartupPlan | null
  plan: ReturnType<typeof planAgentSessionLaunch> | null
  agentArgs: string | null | undefined
  launchDraftPrompt: string | null
  runtimeEnvironmentId: string | null
  onInstanceReady?: (
    worktreeId: string,
    context?: {
      prompt?: string
      draftPrompt?: string
      presentation?: 'focused' | 'background'
    }
  ) => void
}): void {
  const worktreeId = folderWorkspaceKey(workspaceId)
  try {
    const activationHolder: {
      value: ReturnType<typeof activateAndRevealFolderWorkspace>
    } = { value: false }
    const revealWorkspace = (): boolean => {
      activationHolder.value = activateAndRevealFolderWorkspace(workspaceId, {
        agent: launchFailed ? null : quickAgent,
        ...(!launchFailed && !structuredLaunch && !hostStartsTerminal && startup
          ? { startup }
          : {}),
        ...(result.setup ? { setup: result.setup } : {}),
        backendStartupTerminalSpawned: result.startupTerminal?.spawned === true,
        ...(!launchFailed && structuredLaunch ? { providesInitialSurface: true } : {}),
        runtimeEnvironmentId
      })
      return activationHolder.value !== false
    }
    if (!launchFailed && plan?.route === 'structured-native-chat') {
      beginStructuredAgentSessionProvisionalLaunch({
        plan,
        hooks: {},
        declinedTerminal: { agentArgs },
        target: { worktreeId },
        beforeOpen: revealWorkspace
      })
    } else {
      revealWorkspace()
    }
    const activation = activationHolder.value
    const draftTabId = hostStartsTerminal
      ? result.startupTerminal?.tabId
      : activation !== false
        ? activation.primaryTabId
        : undefined
    if (!launchFailed && !structuredLaunch && quickAgent && launchDraftPrompt && draftTabId) {
      // TUI prefill needs a separate chat-composer copy to remain visible after switching views.
      seedNativeChatLaunchDraftForAgentTab({
        tabId: draftTabId,
        agent: quickAgent,
        text: launchDraftPrompt
      })
    }
    if (
      !launchFailed &&
      !runtimeEnvironmentId &&
      !structuredLaunch &&
      startupPlan &&
      (startupPlan.followupPrompt || startupPlan.draftPrompt) &&
      activation !== false
    ) {
      void ensureAgentStartupInTerminal({
        worktreeId,
        primaryTabId: activation.primaryTabId,
        startup: startupPlan
      })
    }
  } catch (error) {
    // Creation succeeded; a transient activation failure must not keep its completed modal open.
    console.error('Failed to activate folder workspace after create:', error)
  }
  if (!launchFailed) {
    onInstanceReady?.(worktreeId, {
      ...(launchDraftPrompt ? { draftPrompt: launchDraftPrompt } : {}),
      presentation: 'focused'
    })
  }
}
