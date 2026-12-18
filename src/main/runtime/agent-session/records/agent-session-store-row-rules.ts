// Loads and transactions share validation so every committed row remains readable.

import {
  agentSessionOperationKey,
  isAgentSessionOperationRow,
  type AgentSessionOperationRow
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  isAgentSessionId,
  isPersistedAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { PersistedAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/leases/agent-session-legacy-handoff-lease'
import { isAgentSessionSurfaceTabId } from '../../../../shared/agent-session/view/agent-session-surface-tab-id'
import type { RetiredAgentSessionClaimKey } from './agent-session-store-state'
import type { PersistedAgentSessionTab } from './agent-session-tab-table'

export function unreadableRecordReason(value: unknown): string {
  if (isPersistedAgentSessionRecord(value)) {
    return 'record_key_session_id_mismatch'
  }
  const schemaVersion =
    typeof value === 'object' && value !== null && 'schemaVersion' in value
      ? value.schemaVersion
      : undefined
  return schemaVersion === AGENT_SESSION_RECORD_SCHEMA_VERSION
    ? 'current_shape_invalid'
    : 'unsupported_schema'
}

export function isReadableAgentSessionStoreRecord(
  sessionId: string,
  value: unknown
): value is PersistedAgentSessionRecord {
  return isPersistedAgentSessionRecord(value) && value.sessionId === sessionId
}

// Some node:sqlite versions truncate TEXT at the caller/id NUL separator. Read hex(operation_key).
export function decodeOperationKey(hex: unknown): string {
  return typeof hex === 'string' ? Buffer.from(hex, 'hex').toString('utf8') : ''
}

export function isReadableAgentSessionStoreOperation(
  key: string,
  value: unknown
): value is AgentSessionOperationRow {
  return (
    isAgentSessionOperationRow(value) &&
    key === agentSessionOperationKey(value.callerKey, value.operationId)
  )
}

export function isReadableRetiredAgentSessionClaimKey(
  entry: unknown
): entry is RetiredAgentSessionClaimKey {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    'keyId' in entry &&
    typeof entry.keyId === 'string' &&
    entry.keyId.length > 0 &&
    entry.keyId.length <= 512 &&
    'retiredAt' in entry &&
    typeof entry.retiredAt === 'number' &&
    Number.isSafeInteger(entry.retiredAt) &&
    entry.retiredAt >= 0
  )
}

export function isReadableAgentSessionStoreTab(entry: unknown): entry is PersistedAgentSessionTab {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    'tabId' in entry &&
    isAgentSessionSurfaceTabId(entry.tabId) &&
    'sessionId' in entry &&
    isAgentSessionId(entry.sessionId)
  )
}
