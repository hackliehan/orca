import React, { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { dismissVisibleSparsePresetEditor } from '@/components/sparse/sparse-preset-draft'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import {
  formatWorkspaceCreateError,
  getWorkspaceCreateErrorToastMessage
} from '@/lib/workspace/creation/workspace-create-error-format'
import { getWorkspaceComposerInitialFocusTarget } from '@/lib/workspace/creation/workspace-composer-initial-focus'
import { useAppStore } from '@/store/index'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { ComposerModalData } from './composer-modal-data'

export function NewWorkspaceComposerDialogShell({
  onClose,
  children
}: {
  onClose: () => void
  children: (isSubmissionCancelled: () => boolean) => React.ReactNode
}): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  const [submission] = useState(() => new AbortController())
  const handleDismiss = useCallback(() => {
    submission.abort()
    onClose()
  }, [onClose, submission])
  const isSubmissionCancelled = useCallback(() => submission.signal.aborted, [submission])

  return (
    <Dialog open onOpenChange={(open) => !open && handleDismiss()}>
      <DialogContent
        ref={dialogRef}
        className="flex max-h-[min(85vh,720px)] flex-col overflow-hidden sm:max-w-lg"
        onEscapeKeyDown={(event) => {
          if (dismissVisibleSparsePresetEditor(dialogRef.current)) {
            event.preventDefault()
          }
        }}
        onOpenAutoFocus={(event) => {
          // Override Radix’s first-tabbable close button with the name/source field for immediate typing.
          event.preventDefault()
          const content = event.currentTarget as HTMLElement
          getWorkspaceComposerInitialFocusTarget(content)?.focus({ preventScroll: true })
        }}
      >
        {children(isSubmissionCancelled)}
      </DialogContent>
    </Dialog>
  )
}

export function notifyWorkspaceLegacyPreparationFailure({
  error,
  isSubmissionCancelled,
  modalData,
  cardProps,
  quickAgentPick,
  quickAgent
}: {
  error: unknown
  isSubmissionCancelled: () => boolean
  modalData: ComposerModalData
  cardProps: {
    name: string
    note: string
    repoId: string
    baseBranch?: string
    selectedProjectId?: string | null
    selectedRepoExecutionHostId: ExecutionHostId | null
    selectedProjectHostSetupId?: string | null
    linkedWorkItem: ComposerModalData['linkedWorkItem']
  }
  quickAgentPick: Omit<NonNullable<ComposerModalData['recovery']>, 'note'>
  quickAgent: TuiAgent | null
}): void {
  if (isSubmissionCancelled()) {
    return
  }
  const snapshot: ComposerModalData = {
    ...modalData,
    prefilledName: cardProps.name,
    initialRepoId: cardProps.repoId,
    initialBaseBranch: cardProps.baseBranch,
    initialWorkspaceTarget:
      cardProps.selectedProjectId && cardProps.selectedRepoExecutionHostId
        ? {
            projectId: cardProps.selectedProjectId,
            hostId: cardProps.selectedRepoExecutionHostId,
            projectHostSetupId: cardProps.selectedProjectHostSetupId ?? null
          }
        : modalData.initialWorkspaceTarget,
    linkedWorkItem: cardProps.linkedWorkItem ?? null,
    recovery: { ...quickAgentPick, agent: quickAgent, note: cardProps.note }
  }
  toast.error(getWorkspaceCreateErrorToastMessage(formatWorkspaceCreateError(error)), {
    action: {
      label: translate('auto.lib.composerCreateHandoff.reopen', 'Reopen'),
      onClick: () => {
        if (!isSubmissionCancelled() && useAppStore.getState().activeModal === 'none') {
          useAppStore.getState().openModal('new-workspace-composer', snapshot)
        }
      }
    }
  })
}
