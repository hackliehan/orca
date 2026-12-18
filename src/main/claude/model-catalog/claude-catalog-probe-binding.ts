import { requireLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type {
  AgentModelCatalogLookup,
  AgentModelCatalogProbe,
  AgentModelCatalogResolvedProbe
} from '../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { StructuredAgentResolutionOperation } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import { claudeConfigDirEnvPatch } from '../structured/launch/claude-config-dir-pin'

export type ClaudeInstanceProbeLaunch = {
  command: string
  prefixArgs: string[]
  args: string[]
  env: Record<string, string>
  envToDelete: string[]
  configDir: string
}

function definedEnv(env: NodeJS.ProcessEnv | undefined): Record<string, string> {
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(env ?? {})) {
    if (value !== undefined) {
      next[key] = value
    }
  }
  return next
}

export function bindClaudeCatalogProbe(
  resolveInheritedEnv: (() => Promise<NodeJS.ProcessEnv> | NodeJS.ProcessEnv) | undefined,
  resolve: (
    accountHome: Parameters<AgentModelCatalogProbe>[0],
    cwd?: string,
    lookup?: AgentModelCatalogLookup,
    operation?: StructuredAgentResolutionOperation,
    launchDirectory?: string,
    instanceLaunch?: ClaudeInstanceProbeLaunch
  ) => Promise<AgentModelCatalogResolvedProbe>
): AgentModelCatalogProbe {
  return Object.assign<
    AgentModelCatalogProbe,
    Pick<AgentModelCatalogProbe, 'resolve' | 'resolveLegacy' | 'resolveInstance'>
  >(
    async (home, options) =>
      (
        await resolve(
          home,
          options?.cwd ?? options?.workspacePath ?? process.cwd(),
          'recover',
          options?.operation
        )
      ).run(options?.signal, options?.operation, options?.selectedModels, options?.publish),
    {
      resolve: (home, cwd, lookup, operation, launchDirectory) =>
        resolve(home, cwd, lookup, operation, launchDirectory),
      resolveLegacy: (home, operation, lookup) => resolve(home, undefined, lookup, operation),
      resolveInstance: async (record, cwd, operation) => {
        if (!record.agentProfile || record.provider !== 'claude') {
          throw new Error('agent_profile_unavailable')
        }
        const { resolveInstanceChat } = await import('../../agent-launch/instance-chat')
        const instance = await resolveInstanceChat(record.agentProfile, 'claude')
        const baseEnv = await instance.environment(
          Promise.resolve(resolveInheritedEnv?.() ?? process.env).then(definedEnv)
        )
        const configDir =
          instance.env.CLAUDE_CONFIG_DIR ??
          requireLegacyAgentSessionAccountHome(record.accountHome).path
        const env = { ...baseEnv, ...claudeConfigDirEnvPatch(configDir, { env: baseEnv }) }
        for (const key of instance.envToDelete) {
          if (!(key in instance.env)) {
            delete env[key]
          }
        }
        return resolve(record.accountHome, cwd, 'recover', operation, cwd, {
          command: instance.command,
          prefixArgs: [],
          args: instance.args,
          env,
          envToDelete: instance.envToDelete,
          configDir
        })
      }
    }
  )
}
