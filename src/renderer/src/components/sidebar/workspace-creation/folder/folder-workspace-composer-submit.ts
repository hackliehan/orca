import { toast } from 'sonner'
import { activateCreatedFolderWorkspace } from './folder-workspace-post-create-activation'
import {
  buildFolderWorkspaceStartupPayload,
  buildFolderWorkspaceHostStartupPayload
} from './folder-workspace-startup-payload'
import { reviewSetupTrustMismatch } from '@/store/slices/worktrees/create/created-worktree-setup-trust'
import { projectGroupHookTrustKey } from '../../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { ensureAgentLaunchPreferences } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { resolveAgentStartupPlanInputs } from '../../../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { buildAgentStartupPlan } from '../../../../../../shared/agent-launch/startup/tui-agent-startup'
import { claimCreatedWorkspaceInCurrentWindow } from '@/lib/workspace/ownership/claim-created-in-window'
import { isWorkspaceWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  resolveFolderWorkspaceName,
  toFolderWorkspaceLinkedTask
} from './folder-workspace-source-selection'
import {
  planAgentSessionLaunch,
  adoptAgentSessionLaunchVerdict
} from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { resolveExecutionHostAgentStartupShell } from '@/runtime/hosts/platform/execution-host-facts'
import {
  buildFolderWorkspaceLinkedStartupPlan,
  getFolderWorkspaceAgentLaunchFact,
  resolveFolderWorkspaceLaunchDraft
} from './folder-workspace-agent-startup'

import { translate } from '@/i18n/i18n'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import type { SubmitFolderWorkspaceCreateParams } from './folder-workspace-composer-submit-input'

export async function submitFolderWorkspaceCreate({
  onInstanceReady,
  projectGroup,
  setupSupported = false,
  setupApproval,
  isCancelled = () => false,
  name,
  lastAutoName,
  linkedWorkItem,
  linkedTaskSourceContext,
  note,
  quickAgent,
  launchChoice,
  launchInputs,
  legacyLaunchInputs,
  sessionOptions: requestedSessionOptions,
  chatSessionOptions: requestedChatSessionOptions,
  autoRenameBranchFromWork,
  settings,
  agentCmdOverrides,
  agentArgs: requestedAgentArgs,
  agentEnv,
  terminalWindowsShell,
  launchSource = 'sidebar',
  runtimeEnvironmentId = null,
  createFolderWorkspace,
  onOpenChange
}: SubmitFolderWorkspaceCreateParams): Promise<boolean> {
  const legacyInputs = legacyLaunchInputs ?? launchInputs
  const agentArgs = legacyInputs ? legacyInputs.agentArgs : requestedAgentArgs
  const sessionOptions = launchInputs ? launchInputs.sessionOptions : requestedSessionOptions
  const chatSessionOptions = launchInputs
    ? launchInputs.chatSessionOptions
    : requestedChatSessionOptions
  const workspaceName = resolveFolderWorkspaceName({
    projectGroup,
    name,
    lastAutoName,
    linkedWorkItem
  })
  const launchHost = getFolderWorkspaceAgentLaunchFact(
    useAppStore.getState(),
    readRuntimeStatuses(),
    projectGroup
  )
  const launchPlatform = launchHost.kind === 'known' ? launchHost.platform : null
  // SSH folders use the plain orca relay shim; keep the Linux-only local executable rename out of remote launches.
  const launchIsRemote = Boolean(projectGroup.connectionId)
  const launchShell = resolveExecutionHostAgentStartupShell(launchHost, terminalWindowsShell)
  const preferences =
    quickAgent && settings
      ? await ensureAgentLaunchPreferences(useAppStore.getState(), {
          kind: 'folder',
          runtimeEnvironmentId,
          executionHostId: getRepoExecutionHostId(projectGroup)
        })
      : undefined
  const effectiveSettings = settings
    ? {
        ...settings,
        agentLaunchChoices: launchInputs
          ? {}
          : (preferences?.agentLaunchChoices ?? settings.agentLaunchChoices)
      }
    : settings
  const startupPlan =
    quickAgent && launchPlatform && linkedWorkItem
      ? buildFolderWorkspaceLinkedStartupPlan({
          agent: quickAgent,
          settings: effectiveSettings,
          linkedWorkItem,
          note,
          agentCmdOverrides,
          agentArgs,
          sessionOptions,
          agentEnv,
          platform: launchPlatform,
          shell: launchShell,
          isRemote: launchIsRemote
        })
      : quickAgent && launchPlatform
        ? buildAgentStartupPlan({
            ...resolveAgentStartupPlanInputs({
              agent: quickAgent,
              settings: effectiveSettings ?? { agentCmdOverrides },
              agentArgs: settings ? agentArgs : (agentArgs ?? null),
              sessionOptions,
              platform: launchPlatform,
              shell: launchShell,
              isRemote: launchIsRemote
            }),
            ...(agentEnv ? { agentEnv } : {}),
            prompt: note,
            allowEmptyPromptLaunch: true
          })
        : null
  // Argv prefill embeds the draft in launchCommand, so draftPrompt alone cannot detect it.
  const launchDraftPrompt =
    (quickAgent || onInstanceReady) && linkedWorkItem
      ? resolveFolderWorkspaceLaunchDraft(linkedWorkItem, note)
      : null
  const launchRequest = quickAgent
    ? {
        requestId: createBrowserUuid(),
        agent: quickAgent,
        ...(sessionOptions ? { launchOptions: sessionOptions } : {}),
        ...(chatSessionOptions !== undefined ? { chatLaunchOptions: chatSessionOptions } : {}),
        workspace: {
          kind: 'folder' as const,
          runtimeEnvironmentId,
          executionHostId: getRepoExecutionHostId(projectGroup)
        },
        prompt: launchDraftPrompt ?? note,
        promptDelivery: launchDraftPrompt ? ('draft' as const) : ('auto-submit' as const)
      }
    : null
  // Creation retains its chosen route, but admission after materialization may fall back.
  const plan = launchRequest
    ? launchChoice
      ? adoptAgentSessionLaunchVerdict({
          ...launchRequest,
          route: launchChoice.route,
          executionHostId: launchChoice.executionHostId
        })
      : planAgentSessionLaunch(useAppStore.getState(), launchRequest)
    : null
  const structuredLaunch = plan?.route === 'structured-native-chat'
  const hostStartsTerminal =
    setupSupported && Boolean(runtimeEnvironmentId) && Boolean(quickAgent) && !structuredLaunch
  if (quickAgent && !hostStartsTerminal && launchHost.kind === 'withheld') {
    throw new Error(launchHost.reason)
  }
  if (quickAgent && !structuredLaunch && !hostStartsTerminal && !startupPlan) {
    throw new Error(
      translate(
        'agentPicker.workspaceStartupFailed',
        'Could not start {{agent}}. Check Arguments in this setup and try again.',
        { agent: getAgentLabel(quickAgent) }
      )
    )
  }
  // Show pending rename only when the submitted prompt can produce a naming message.
  const pendingFirstAgentMessageRename =
    autoRenameBranchFromWork === true &&
    !name.trim() &&
    !linkedWorkItem &&
    Boolean(quickAgent || onInstanceReady) &&
    note.trim().length > 0

  if (startupPlan && !startupPlan.launchToken) {
    startupPlan.launchToken = createBrowserUuid()
  }
  const result = await createFolderWorkspace({
    ...(setupSupported ? setupApproval : {}),
    ...(setupSupported && structuredLaunch ? { agentLaunchMode: 'structured' as const } : {}),
    ...(hostStartsTerminal
      ? {
          ...buildFolderWorkspaceHostStartupPayload({
            quickAgent,
            note,
            launchDraftPrompt,
            agentArgs,
            sessionOptions,
            launchSource
          })
        }
      : {}),
    projectGroupId: projectGroup.id,
    name: workspaceName,
    // Retain the SSH target even when another host owns the focused runtime.
    connectionId: projectGroup.connectionId ?? null,
    linkedTask: toFolderWorkspaceLinkedTask(linkedWorkItem),
    ...(linkedTaskSourceContext ? { linkedTaskSourceContext } : {}),
    ...(quickAgent ? { createdWithAgent: quickAgent } : {}),
    ...(pendingFirstAgentMessageRename ? { pendingFirstAgentMessageRename: true } : {})
  })
  if (!result) {
    return false
  }
  const workspace = result.folderWorkspace
  if (isWorkspaceWindow()) {
    await claimCreatedWorkspaceInCurrentWindow({
      hostId: getRepoExecutionHostId(projectGroup),
      workspaceKey: folderWorkspaceKey(workspace.id)
    })
  }
  reviewSetupTrustMismatch(
    useAppStore.getState,
    projectGroupHookTrustKey(projectGroup),
    getRepoExecutionHostId(projectGroup),
    { ...result, worktree: folderWorkspaceToWorktree(workspace) },
    runtimeEnvironmentId
      ? { kind: 'environment', environmentId: runtimeEnvironmentId }
      : { kind: 'local' }
  )
  const launchFailed = isCancelled()

  const startup = buildFolderWorkspaceStartupPayload({
    quickAgent,
    startupPlan,
    launchInputs,
    requestedAgentArgs,
    sessionOptions,
    launchDraftPrompt,
    note,
    launchSource
  })
  if (result.warning) {
    toast.warning(result.warning)
  }
  onOpenChange(false)
  activateCreatedFolderWorkspace({
    workspaceId: workspace.id,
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
  })
  return true
}
