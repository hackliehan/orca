import { isNativeChatAgent } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { InstancePreferences } from '../../shared/rpc-contract/agent-launch/agent-launch-settings-params'

export function validatePreferences(preferences: InstancePreferences, agent: TuiAgent) {
  const { env, opensAs } = preferences
  if (opensAs === 'chat' && !isNativeChatAgent(agent)) {
    throw new Error('agent_profile_surface_unsupported')
  }
  if (
    Object.keys(env ?? {}).some((k) =>
      /^(PANEL_URL|PROFILE_NAME|PROXY_.*|TLS_.*|ISOLATED|HARNESS_.*|HOME|PATH|BASH_ENV|ENV|NODE_OPTIONS|DYLD_.*|LD_.*|XDG_CONFIG_HOME|GLOBAL_AGENT_.*|ORCA_.*|.*_TOKEN|.*_PASSWORD|.*_KEY|.*_PROXY|.*_AUTH.*|.*_HOME|.*_BIN|.*_SCHEME|.*_PORT)$/i.test(
        k
      )
    )
  ) {
    throw new Error('agent_profile_reserved_environment')
  }
}
