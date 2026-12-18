import {
  sameAgentProfileBinding,
  type AgentProfileBinding,
  type CodexProfileIdentity
} from '../../shared/agent-launch/contracts/named-agent-profile'
import type { CodexAppServerConnection } from '../codex/app-server/codex-app-server-connection-types'

type Lease = {
  directory: string
  binding: AgentProfileBinding
  profile?: CodexProfileIdentity
  connection?: CodexAppServerConnection
  closing?: Promise<boolean>
}
const active = new Set<Lease>()

function stop(lease: Lease) {
  if (!lease.connection) {
    return Promise.resolve(false)
  }
  if (!lease.closing) {
    const warn = () => console.warn('[agent-profile] Codex process exit unconfirmed')
    lease.closing = lease.connection.close().catch(() => false)
    void lease.closing.then((proven) => {
      if (!proven) {
        warn()
      }
    })
  }
  return lease.closing
}

export function profileConnection(connection: CodexAppServerConnection) {
  for (const lease of active) {
    if (lease.profile && lease.connection === connection) {
      return lease
    }
  }
  return undefined
}

// Reserve before the first await so a disable followed by re-enable still cancels startup.
export function reserveProfileConnection(
  directory: string,
  identity: CodexProfileIdentity | Pick<CodexProfileIdentity, 'binding'>
) {
  // Probes can be retired, but cannot serve usage until identity is known.
  const lease: Lease = {
    directory,
    binding: identity.binding,
    ...('accountDigest' in identity ? { profile: identity } : {})
  }
  active.add(lease)
  const release = () => {
    active.delete(lease)
  }
  const checkActive = () => {
    if (!active.has(lease)) {
      throw new Error('agent_profile_connection_retired')
    }
  }
  const check = () => {
    checkActive()
    if (lease.connection?.closed) {
      release()
      throw new Error('agent_profile_connection_retired')
    }
  }
  return {
    check,
    checkActive,
    release,
    close: () => stop(lease),
    attach(connection: CodexAppServerConnection) {
      lease.connection = connection
      if (!active.has(lease) && !connection.closed) {
        void stop(lease)
      }
      check()
    },
    retire() {
      if (active.delete(lease) && lease.connection) {
        void stop(lease)
      }
    }
  }
}

export function retireProfileConnections(
  directory: string,
  catalog: readonly { enabled: boolean; binding: AgentProfileBinding }[]
) {
  for (const lease of active) {
    if (
      lease.directory !== directory ||
      catalog.some((row) => row.enabled && sameAgentProfileBinding(row.binding, lease.binding))
    ) {
      continue
    }
    active.delete(lease)
    if (lease.connection) {
      void stop(lease)
    }
  }
}
