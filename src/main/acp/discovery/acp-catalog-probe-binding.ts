import { createHash } from 'node:crypto'
import { grokLocalModels } from '../../grok/grok-local-models'
import { agySignsInWithPersonalGoogle } from '../../antigravity/antigravity-host-acp'
import { antigravityUserHome } from '../../antigravity/antigravity-chat-user-skills'
import { agyOfflineModels } from '../../antigravity/antigravity-model-listing'
import { basename, join } from 'node:path'
import { agentExecutableStamp } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import type {
  AgentModelCatalogProbe,
  AgentModelCatalogResolvedProbe,
  AgentModelCatalogLookup
} from '../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { StructuredAgentResolutionOperation } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { instanceInvocation, type AcpLaunchInvocationDeps } from '../launch/acp-launch-invocation'
import { signedOutAsUnavailable } from './acp-listing-signed-out'

export function bindAcpCatalogProbe(
  agentSpec: AcpLaunchSpec,
  deps: AcpLaunchInvocationDeps,
  resolve: (
    home: Parameters<AgentModelCatalogProbe>[0],
    cwd: string,
    lookup?: AgentModelCatalogLookup,
    operation?: StructuredAgentResolutionOperation,
    launch?: Awaited<ReturnType<typeof instanceInvocation>>
  ) => Promise<
    AgentModelCatalogResolvedProbe & {
      answerSignIn?: NonNullable<AcpLaunchSpec['signIn']>['answered']
    }
  >
): AgentModelCatalogProbe {
  const probe: AgentModelCatalogProbe = (home, options) =>
    resolve(home, options?.workspacePath ?? '', 'recover', options?.operation).then((resolved) =>
      resolved
        .run(options?.signal, options?.operation, options?.selectedModels, options?.publish)
        .catch(signedOutAsUnavailable(agentSpec.dialect, resolved.answerSignIn))
    )
  return Object.assign(probe, {
    resolveInstance: async (
      record: Parameters<NonNullable<AgentModelCatalogProbe['resolveInstance']>>[0],
      cwd: string,
      operation?: StructuredAgentResolutionOperation
    ) => {
      if (!record.agentProfile || record.provider !== agentSpec.agent) {
        throw new Error('agent_profile_unavailable')
      }
      const { resolveInstanceChat } = await import('../../agent-launch/instance-chat')
      const instance = await resolveInstanceChat(record.agentProfile, record.provider)
      const invocation = await instanceInvocation(agentSpec, {
        instance,
        record,
        environment: () => instance.environment(deps.resolveEnvironment())
      })
      const { answerSignIn, ...resolved } = await resolve(
        record.accountHome,
        cwd,
        'recover',
        operation,
        invocation
      )
      const model =
        record.provider === 'antigravity'
          ? await invocation.spec.configuredModel?.(invocation.env, invocation.antigravityChatAuth)
          : undefined
      const grok =
        record.provider === 'grok' &&
        (instance.isHarnessProxyWrapper || /^grok(?:\.exe)?$/i.test(basename(instance.command)))
          ? await grokLocalModels(instance.env)
          : undefined
      const offline =
        record.provider === 'antigravity' &&
        (instance.isHarnessProxyWrapper || /^agy(?:\.exe)?$/i.test(basename(instance.command))) &&
        (await agySignsInWithPersonalGoogle(antigravityUserHome(invocation.env)))
      const target =
        record.provider === 'antigravity' && invocation.env.HARNESS_REAL_HOME
          ? invocation.env.AGY_BIN || join(invocation.env.HARNESS_REAL_HOME, '.local/bin/agy')
          : undefined
      const binary =
        target && (await agentExecutableStamp({ command: target, env: invocation.env, cwd }))
      return {
        ...resolved,
        ...(binary
          ? {
              inputStamp: createHash('sha256')
                .update(JSON.stringify([resolved.inputStamp, binary]))
                .digest('hex')
            }
          : {}),
        ...(grok ? { local: grok } : {}),
        ...(offline
          ? { local: { model, models: agyOfflineModels(), builtIn: true } }
          : model
            ? { local: { model } }
            : {}),
        run: (...runArgs: Parameters<typeof resolved.run>) =>
          resolved.run(...runArgs).catch(signedOutAsUnavailable(agentSpec.dialect, answerSignIn))
      }
    },
    resolve: async (...args: Parameters<typeof resolve>) => {
      const { answerSignIn, ...resolved } = await resolve(...args)
      return {
        ...resolved,
        run: (...runArgs: Parameters<typeof resolved.run>) =>
          resolved.run(...runArgs).catch(signedOutAsUnavailable(agentSpec.dialect, answerSignIn))
      }
    }
  })
}
