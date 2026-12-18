import {
  sameCodexProfile,
  type CodexProfileIdentity
} from '../../shared/agent-launch/contracts/named-agent-profile'
import type { CodexAppServerConnection } from '../codex/app-server/codex-app-server-connection-types'
import { mapCodexRpcRateLimits } from '../rate-limits/providers/codex/codex-rpc-rate-limit-mapper'
import { CodexUsageLimits } from '../codex/structured/catalog/codex-usage-limits'
import { checkCodexProfile } from './named-codex-chat'
import { profileConnection } from './named-codex-connection-registry'
import { localProfileDirectory } from './named-agent-profile-store'

// Read a fresh snapshot on the session's own server. Never merge across account changes.
export async function readProfileUsage(
  connection: CodexAppServerConnection,
  profile: CodexProfileIdentity,
  signal: AbortSignal
) {
  const active = profileConnection(connection)
  if (
    !active ||
    connection.closed ||
    active.directory !== (await localProfileDirectory()) ||
    !sameCodexProfile(active.profile, profile)
  ) {
    throw new Error('agent_profile_binding_mismatch')
  }
  signal.throwIfAborted()
  const reply = await connection.request('account/rateLimits/read', {}, { timeoutMs: 10000 })
  signal.throwIfAborted()
  await checkCodexProfile(connection, profile)
  signal.throwIfAborted()
  if (connection.closed || profileConnection(connection) !== active) {
    throw new Error('agent_profile_usage_unavailable')
  }
  const usage = new CodexUsageLimits()
  usage.observe('notification:account/rateLimits/updated', reply)
  const rateLimits = mapCodexRpcRateLimits({ rateLimits: usage.accountWindows() })
  for (const key of ['session', 'weekly', 'monthly'] as const) {
    if ((rateLimits[key]?.resetsAt ?? 0) <= Date.now()) {
      rateLimits[key] = null
    }
  }
  if (!rateLimits.session && !rateLimits.weekly && !rateLimits.monthly) {
    throw new Error('agent_profile_usage_unavailable')
  }
  return { live: true, rateLimits }
}
