import { floatingTerminalCreateActions } from '../../floating-terminal/workspace/use-floating-terminal-create-actions'
import { launchDefaultInstance, launchInstance } from '@/components/agent/instance-launch'
import {
  ensureLocalProfilesCatalog,
  isLocalMacDesktop,
  profileFailure
} from '@/components/agent/use-named-codex-profiles'
import {
  getAgentDetectionTargetKeyForWorktree,
  parseAgentDetectionTargetKey
} from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { toast } from 'sonner'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'

import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { translate } from '@/i18n/i18n'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { useAppStore } from '../../../store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import {
  captureAgentTabLaunchContext,
  type AgentTabLaunchContext
} from '../../../lib/agent-session/launch/pane/agent-tab-launch-context'
import type { TerminalAgentTabShortcut } from './terminal-agent-tab-shortcut'

function launchAgentTab(
  worktreeId: string,
  agent: TuiAgent,
  { groupId, focusIntent }: AgentTabLaunchContext
): void {
  launchAgentInNewTabWithOutcome({
    requestId: createNonSecureContextUuid(),
    focusIntent,
    agent,
    worktreeId,
    groupId,
    launchSource: 'shortcut'
  })
}

function launchFallbackShortcutAgent(
  worktreeId: string,
  agent: TuiAgent | null,
  pendingAgent: Promise<TuiAgent | null> | undefined,
  context: AgentTabLaunchContext,
  isTargetCurrent: () => boolean
): void {
  if (agent) {
    launchAgentTab(worktreeId, agent, context)
    return
  }
  void pendingAgent?.then((settledAgent) => {
    // Why: a slow host probe must not open a tab in a pane (or on a host) the user has since left.
    const targetCurrent = isTargetCurrent()
    if (settledAgent && targetCurrent) {
      launchAgentTab(worktreeId, settledAgent, context)
      return
    }
    context.focusIntent.cancel()
    if (targetCurrent) {
      toast.message(
        translate(
          'auto.components.Terminal.5b2c1a9e44',
          'No agent CLI detected — install one or pick a default agent in Settings.'
        )
      )
    }
  })
}

/** Launch a resolved new-agent-tab shortcut in the pane it was pressed in, waiting on detection if needed. */
export function launchAgentTabShortcut(
  worktreeId: string,
  {
    agent,
    pendingAgent,
    actionId
  }: Pick<TerminalAgentTabShortcut, 'agent' | 'pendingAgent'> &
    Partial<Pick<TerminalAgentTabShortcut, 'actionId'>>,
  isTargetCurrent: () => boolean,
  onBlank?: () => void
): void {
  const context = captureAgentTabLaunchContext(worktreeId)
  const isLocalTarget =
    isLocalMacDesktop() &&
    parseAgentDetectionTargetKey(
      getAgentDetectionTargetKeyForWorktree(useAppStore.getState(), worktreeId)
    )?.kind === 'local'
  if (isLocalTarget) {
    context.focusIntent.cancel()
    void ensureLocalProfilesCatalog()
      .then((catalog) => {
        if (!isTargetCurrent()) {
          return
        }
        if (actionId === 'tab.newAgent') {
          if (catalog.defaultProfileId) {
            void launchDefaultInstance(
              catalog.defaultProfileId,
              worktreeId,
              context.groupId,
              isTargetCurrent
            )
          } else {
            onBlank?.()
          }
          return
        }
        const matches = catalog.profiles.filter((p) => p.enabled && p.baseAgent === agent)
        const preferred =
          matches.length === 1
            ? matches[0]
            : matches.find((p) => p.binding.profileId === catalog.defaultProfileId)
        if (preferred) {
          void launchInstance(preferred, worktreeId, context.groupId, undefined, {
            launchSource: 'shortcut'
          })
        } else {
          toast.message(translate('profiles.choose', 'Choose a local agent instance'))
        }
      })
      .catch((error) => {
        if (isTargetCurrent()) {
          toast.error(profileFailure(error))
        }
      })
    return
  }
  launchFallbackShortcutAgent(worktreeId, agent, pendingAgent, context, isTargetCurrent)
}

export function launchFloatingWorkspaceAgentShortcut(
  shortcut: Pick<TerminalAgentTabShortcut, 'agent' | 'pendingAgent'> &
    Partial<Pick<TerminalAgentTabShortcut, 'actionId'>>
): void {
  launchAgentTabShortcut(
    FLOATING_TERMINAL_WORKTREE_ID,
    shortcut,
    () => selectFloatingWorkspacePanelVisible(useAppStore.getState()),
    () => floatingTerminalCreateActions.createFloatingTerminalTab()
  )
}
