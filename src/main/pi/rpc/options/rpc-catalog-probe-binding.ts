import { requireLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type {
  AgentModelCatalogLookup,
  AgentModelCatalogProbe,
  AgentModelCatalogResolvedProbe
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { StructuredAgentResolutionOperation } from '../../../native-chat/agent-launch/structured-agent-command-resolution'

export type PiInstanceProbeLaunch = {
  command: string
  prefixArgs: string[]
  env: Record<string, string>
  envToDelete: string[]
  accountDir: string
}

function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      next[key] = value
    }
  }
  return next
}

export function bindPiCatalogProbe(
  resolveEnvironment: () => Promise<NodeJS.ProcessEnv>,
  resolve: (
    accountHome: Parameters<AgentModelCatalogProbe>[0],
    workspace: string,
    lookup?: AgentModelCatalogLookup,
    operation?: StructuredAgentResolutionOperation,
    instanceLaunch?: PiInstanceProbeLaunch
  ) => Promise<AgentModelCatalogResolvedProbe>
): AgentModelCatalogProbe {
  return Object.assign<
    AgentModelCatalogProbe,
    Pick<AgentModelCatalogProbe, 'resolve' | 'resolveInstance'>
  >(
    async (home, options) =>
      (await resolve(home, '', 'recover', options?.operation)).run(
        options?.signal,
        options?.operation,
        options?.selectedModels,
        options?.publish
      ),
    {
      resolve: (home, cwd, lookup, operation) => resolve(home, cwd, lookup, operation),
      resolveInstance: async (record, cwd, operation) => {
        if (!record.agentProfile || record.provider !== 'pi') {
          throw new Error('agent_profile_unavailable')
        }
        const { resolveInstanceChat } = await import('../../../agent-launch/instance-chat')
        const instance = await resolveInstanceChat(record.agentProfile, 'pi')
        const env = await instance.environment(resolveEnvironment().then(definedEnv))
        const accountDir =
          env.PI_CODING_AGENT_DIR || requireLegacyAgentSessionAccountHome(record.accountHome).path
        env.PI_CODING_AGENT_DIR = accountDir
        return resolve(record.accountHome, cwd, 'recover', operation, {
          command: instance.command,
          prefixArgs: [],
          env,
          envToDelete: instance.envToDelete,
          accountDir
        })
      }
    }
  )
}
