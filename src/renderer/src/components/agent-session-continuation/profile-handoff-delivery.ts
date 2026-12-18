import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { workspaceNavigationToastAction } from '@/lib/workspace/activation/workspace-navigation-toast-action'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import { formatAgentTypeLabel } from '../../../../shared/agent-status/presentation/agent-type-label'
import {
  buildAgentSessionContinuationPrompt,
  type AgentSessionContinuationContextMode,
  type AgentSessionContinuationRequest
} from '../../../../shared/agent-session/conversation-context/agent-session-continuation'
import type { AgentLaunchResult } from '../../../../shared/agent-launch/contracts/agent-launch-intent'
import { localDesktop, type CodexProfile } from '../agent/use-named-codex-profiles'

export function chooseInitialProfile(
  profiles: CodexProfile[] | undefined,
  defaultProfileId: string | null | undefined,
  sourceAgent: AgentSessionContinuationRequest['source']['sourceAgent'],
  avoidSourceAgent?: boolean
): CodexProfile | undefined {
  const enabled = (profiles ?? []).filter((row) => row.enabled)
  if (enabled.length === 0) {
    return undefined
  }
  if (defaultProfileId) {
    const def = enabled.find((row) => row.binding.profileId === defaultProfileId)
    if (def) {
      return def
    }
  }
  if (!avoidSourceAgent && sourceAgent) {
    const same = enabled.find((row) => row.baseAgent === sourceAgent)
    if (same) {
      return same
    }
  }
  return enabled[0]
}

export function buildHandoffText(
  request: AgentSessionContinuationRequest,
  contextMode: AgentSessionContinuationContextMode,
  includeMetadata: boolean
): string {
  const source = includeMetadata
    ? request.source
    : {
        ...request.source,
        transcriptPath: null,
        sourceWorkingDirectory: null,
        sourceLabel: null
      }
  return (
    buildAgentSessionContinuationPrompt(source, includeMetadata ? contextMode : 'focused') ?? ''
  )
}

function adoptProfileContinuedHome(
  request: Pick<AgentSessionContinuationRequest, 'replacedSessionId' | 'worktreeId'>,
  nextSessionId: string
): void {
  if (!request.replacedSessionId) {
    return
  }
  const bot = botOfHomeWorkspace(readHostBots(LOCAL_EXECUTION_HOST_ID), request.worktreeId)
  if (!bot) {
    return
  }
  void callBotRpc({ hostId: LOCAL_EXECUTION_HOST_ID }, 'bots.chats.adoptContinuedHome', {
    botId: bot.id,
    replacedSessionId: request.replacedSessionId,
    nextSessionId
  }).catch((error) => {
    console.warn('[bots] Failed to adopt continued Home Chat:', error)
  })
}

function notifyProfileHandoffSent(
  label: string,
  request: Pick<AgentSessionContinuationRequest, 'worktreeId' | 'initialCwd'>
): void {
  const workspace = useAppStore
    .getState()
    .getKnownWorktreeById(request.worktreeId, LOCAL_EXECUTION_HOST_ID)
  const workspaceName =
    (workspace && resolveWorktreeDisplayName(workspace)) || request.initialCwd || request.worktreeId
  toast.success(
    translate(
      'components.agentSessionContinuation.sent',
      'Session context sent to {{agent}} in a new session.',
      { agent: label }
    ),
    {
      description: workspaceName,
      duration: Infinity,
      dismissible: true,
      action: workspaceNavigationToastAction({
        workspaceId: request.worktreeId,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
    }
  )
}

function notifyProfileHandoffUnconfirmed(label: string, prompt: string): void {
  toast.warning(
    translate(
      'components.agentSessionContinuation.deliveryUnconfirmed',
      'Orca could not confirm {{agent}} received the session context. Check the new session, and paste it yourself if its input is empty.',
      { agent: label }
    ),
    {
      action: {
        label: translate('components.agentSessionContinuation.copyPrompt', 'Copy prompt'),
        onClick: () => {
          void window.api.ui.writeClipboardText(prompt)
        }
      }
    }
  )
}

export async function submitProfileHandoff(args: {
  request: AgentSessionContinuationRequest
  profile: CodexProfile
  surface: 'chat' | 'terminal'
  sessionOptions?: Record<string, string>
  text: string
  operationId: string
  abort: AbortSignal
}): Promise<'confirmed' | 'unconfirmed' | 'aborted'> {
  const { request, profile, surface, sessionOptions, text, operationId, abort } = args
  // Avoid auto-Enter on Claude terminal TUI startup warning screen (#21912).
  const delivery = profile.baseAgent === 'claude' && surface === 'terminal' ? 'draft' : 'submit'
  const result = await callRuntimeRpc<AgentLaunchResult>(localDesktop, 'agent.launchNamedProfile', {
    ...(request.groupId ? { placement: { groupId: request.groupId } } : {}),
    agent: profile.baseAgent,
    surface,
    presentation: 'focused',
    profileBinding: profile.binding,
    target: { kind: 'existing', worktree: `id:${request.worktreeId}` },
    prompt: { text, delivery },
    ...(sessionOptions ? { sessionOptions } : {}),
    ...(surface === 'terminal' && request.initialCwd ? { cwd: request.initialCwd } : {}),
    launchSource: request.launchSource,
    operationId
  })
  if (abort.aborted) {
    return 'aborted'
  }
  if (result.outcome.kind === 'structured') {
    adoptProfileContinuedHome(request, result.outcome.sessionId)
  }
  const confirmed =
    (result.outcome.kind === 'structured' && result.prompt?.outcome === 'journaled') ||
    (result.outcome.kind === 'terminal' && result.prompt?.outcome === 'handed-to-terminal')
  const displayLabel = `${formatAgentTypeLabel(profile.baseAgent)} / ${profile.name}`
  if (confirmed) {
    notifyProfileHandoffSent(displayLabel, request)
    return 'confirmed'
  }
  notifyProfileHandoffUnconfirmed(displayLabel, text)
  return 'unconfirmed'
}
