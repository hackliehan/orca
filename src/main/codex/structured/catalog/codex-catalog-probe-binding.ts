import { join } from 'node:path'
import { agentModelCatalogInputStamp } from '../../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { isNativeLocalLocation } from '../../../../shared/execution-host/execution-host'
import { requireLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { tokenizeStartupCommand } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type {
  AgentModelCatalogLookup,
  AgentModelCatalogProbe,
  AgentModelCatalogResolvedProbe
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { StructuredAgentResolutionOperation } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { prepareInstance } from '../../../agent-launch/named-agent-profile-store'
import { resolveProfileWrapperEnv } from '../../../agent-launch/named-agent-profile-wrapper-env'
import { codexCatalogHome, codexLocalModels } from './codex-local-models'
import { profileEnvironment } from '../../../agent-launch/named-codex-chat'
import { CODEX_WRAPPER_ENV_TO_DELETE } from '../../../agent-launch/named-codex-terminal'
import { codexStructuredLaunchArgs } from '../launch/codex-structured-launch-args'
import { codexOrcaHooksOffArgs } from '../launch/codex-structured-orca-hooks-off'

export type CodexInstanceProbeLaunch = {
  command: string
  prefixArgs: string[]
  userArgs: string[]
  env: Record<string, string>
  envToDelete: readonly string[]
  codexProfile: NonNullable<AgentSessionRecord['codexProfile']>
  accountHomePath: string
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

export function bindCodexCatalogProbe(
  resolveEnvironment: (() => Promise<NodeJS.ProcessEnv>) | undefined,
  resolve: (
    accountHome: Parameters<AgentModelCatalogProbe>[0],
    cwd?: string,
    lookup?: AgentModelCatalogLookup,
    operation?: StructuredAgentResolutionOperation,
    launchDirectory?: string,
    instanceLaunch?: CodexInstanceProbeLaunch
  ) => Promise<AgentModelCatalogResolvedProbe>
): AgentModelCatalogProbe {
  return Object.assign<
    AgentModelCatalogProbe,
    Pick<AgentModelCatalogProbe, 'resolve' | 'resolveLegacy' | 'resolveInstance'>
  >(
    async (home, options) =>
      (await resolve(home, options?.cwd ?? process.cwd(), 'recover', options?.operation)).run(
        options?.signal,
        options?.operation,
        options?.selectedModels,
        options?.publish
      ),
    {
      resolve: (home, cwd, lookup, operation, launchDirectory) =>
        resolve(home, cwd, lookup, operation, launchDirectory),
      resolveLegacy: (home, operation, lookup) => resolve(home, undefined, lookup, operation),
      resolveInstance: async (record, cwd, operation) => {
        const profile = record.codexProfile
        const isSessionless = !profile?.accountDigest
        const home = isSessionless ? null : requireLegacyAgentSessionAccountHome(record.accountHome)
        if (
          !profile ||
          record.provider !== 'codex' ||
          !isNativeLocalLocation(record.location) ||
          (home && home.variable !== 'CODEX_HOME')
        ) {
          throw new Error('agent_profile_unavailable')
        }
        const { chat, preferences } = await prepareInstance(profile.binding, 'codex')
        const parsed = tokenizeStartupCommand(preferences?.args ?? '', 'posix')
        if (!parsed.ok) {
          throw new Error('agent_profile_invalid_arguments')
        }
        const env = profileEnvironment({
          ...definedEnv(await resolveEnvironment?.()),
          ...preferences?.env
        })
        const homePath = home?.path ?? ''
        const resolved = await resolve(record.accountHome, cwd, 'recover', operation, cwd, {
          command: chat.command,
          prefixArgs: [],
          userArgs: [
            ...(homePath ? codexOrcaHooksOffArgs(homePath) : []),
            ...codexStructuredLaunchArgs(parsed.tokens)
          ],
          env,
          envToDelete: CODEX_WRAPPER_ENV_TO_DELETE,
          codexProfile: profile,
          accountHomePath: homePath
        })
        const wrapper = await resolveProfileWrapperEnv(chat.command, preferences?.env)
        const path = home?.path ?? codexCatalogHome(wrapper, env.HOME)
        const local = await codexLocalModels(path, isSessionless)
        if (!wrapper.isHarnessProxyWrapper) {
          return { ...resolved, local }
        }
        const inputStamp = await agentModelCatalogInputStamp({
          command: env.CODEX_BIN || 'codex',
          cwd,
          env,
          credentialFiles: path ? [join(path, 'auth.json')] : []
        })
        return { ...resolved, inputStamp: [resolved.inputStamp, inputStamp].join(':'), local }
      }
    }
  )
}
