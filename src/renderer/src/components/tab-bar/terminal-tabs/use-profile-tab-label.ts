import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { useProfileTabState } from '@/components/agent/use-named-codex-profiles'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'

export function useProfileTabLabel(
  tab: { id: string; worktreeId: string },
  sessionId: string | undefined,
  hasAgent: boolean
) {
  const t = useTranslate()
  const target = useAgentDetectionTargetForWorktree(tab.worktreeId)
  const local =
    hasAgent && target?.kind === 'local' && window.api?.platform?.get()?.platform === 'darwin'
  const layout = useAppStoreEntry('terminalLayoutsByTabId', local && !sessionId ? tab.id : null)
  const leaf = layout?.activeLeafId
  const paneKey = leaf && isTerminalLeafId(leaf) ? makePaneKey(tab.id, leaf) : null
  const pty = leaf ? layout?.ptyIdsByLeafId?.[leaf] : undefined
  const label = useProfileTabState(local, sessionId, paneKey, pty)
  if (!label) {
    return null
  }
  if (!label.name) {
    return t('profiles.invalid', 'Instance unavailable')
  }
  return label.enabled ? label.name : `${label.name} (${t('profiles.disabled', 'Disabled')})`
}
