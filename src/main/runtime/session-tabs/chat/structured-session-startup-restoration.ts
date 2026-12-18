import type { OrcaRuntimeWithRestoreStructuredAgentSessionTabsOnce as RestoreStructuredAgentSessionTabsOnceMethods } from './structured-session-tab-restoration'
import { OrcaRuntimeWithStructuredResumeFolderCheck } from './structured-session-resume-folder-check'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { hasPersistedStructuredAgentSessionStore as hasPersistedStructuredAgentSessionStoreOnDisk } from '../../agent-session/records/agent-session-record-store-slot'
import { ensureStructuredAgentSessionHostUnlessRefused } from '../../agent-session/installation/structured-agent-session-host-refusal'
import { ensureStructuredAgentSessionHostAfterStartupOpen } from '../../agent-session/installation/structured-agent-session-runtime'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'

export abstract class OrcaRuntimeWithStructuredSessionStartupRestoration extends OrcaRuntimeWithStructuredResumeFolderCheck {
  protected abstract restoreStructuredAgentSessionTabsOnce(
    ...args: Parameters<
      RestoreStructuredAgentSessionTabsOnceMethods['restoreStructuredAgentSessionTabsOnce']
    >
  ): ReturnType<
    RestoreStructuredAgentSessionTabsOnceMethods['restoreStructuredAgentSessionTabsOnce']
  >

  restoreStructuredAgentSessionTabs(): Promise<void> {
    this.structuredAgentSessionTabRestorePromise ??=
      this.restoreStructuredAgentSessionTabsOnce().then(
        () => {
          // Only host answers finalize restoration; without one, retry so journals opened later can publish.
          if (
            this.structuredAgentSessionInventoryUnverifiable ||
            !getStructuredAgentSessionHost()
          ) {
            this.structuredAgentSessionTabRestorePromise = null
          }
        },
        (error) => {
          this.structuredAgentSessionTabRestorePromise = null
          throw error
        }
      )
    return this.structuredAgentSessionTabRestorePromise
  }

  prepareStructuredAgentSessionStartupRestoration(): Promise<void> {
    this.structuredAgentSessionStartupRestorePromise ??= this.continueAfterStartupRestoration(
      this.prepareStructuredAgentSessionStartupRestorationOnce()
    ).catch((error) => {
      this.structuredAgentSessionStartupRestorePromise = null
      throw error
    })
    return this.structuredAgentSessionStartupRestorePromise
  }

  protected async prepareStructuredAgentSessionStartupRestorationOnce(): Promise<void> {
    const startup = this.structuredAgentSessionStartupOpen
    this.structuredAgentSessionStartupOpen = undefined
    if (!(startup ? startup.persisted : this.hasPersistedStructuredAgentSessionStore())) {
      return
    }
    // Load durable agent records before reconciling daemon inventory; refused hosts block only structured requests, not app startup.
    // This startup's refused open is its answer; a later chat request retries the install.
    await ensureStructuredAgentSessionHostUnlessRefused(() =>
      ensureStructuredAgentSessionHostAfterStartupOpen(startup?.opened, (request) =>
        this.ensureStructuredAgentSessionHost(request)
      )
    )
    await this.refreshMobileSessionPtyRecords()
    await getStructuredAgentSessionHost()?.reconcileRestartLeases()
  }

  protected hasPersistedStructuredAgentSessionStore(): boolean {
    return hasPersistedStructuredAgentSessionStoreOnDisk(getProfileUserDataPath())
  }
}
