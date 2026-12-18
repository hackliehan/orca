import { tokenizeStartupCommand } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { codexStructuredLaunchArgs } from './codex-structured-launch-args'
import { isNativeLocalLocation } from '../../../../shared/execution-host/execution-host'
import {
  agentSessionAccountHomesEqual,
  requireLegacyAgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { codexStructuredPermissionPolicy } from '../../../../shared/agent-launch/permissions/codex-permission-policy'
import { reserveProfileConnection } from '../../../agent-launch/named-codex-connection-registry'
import {
  prepareInstance,
  localProfileDirectory,
  preflightLocalProfile
} from '../../../agent-launch/named-agent-profile-store'
import {
  profileConnectError,
  profileEnvironment,
  checkCodexProfile
} from '../../../agent-launch/named-codex-chat'
import { CODEX_WRAPPER_ENV_TO_DELETE } from '../../../agent-launch/named-codex-terminal'
import type {
  StructuredAgentLaunchBasis,
  StructuredAgentLaunchPart
} from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { CodexStructuredLaunch } from '../session-lifecycle/codex-structured-session-state'
import { spawnCodexAppServerConnection } from '../../app-server/codex-app-server-connection'
import { codexOrcaHooksOffArgs } from './codex-structured-orca-hooks-off'

export async function namedCodexStructuredLaunch(
  basis: StructuredAgentLaunchBasis
): Promise<StructuredAgentLaunchPart<CodexStructuredLaunch>> {
  const { record } = basis
  const profile = record.codexProfile
  const home = requireLegacyAgentSessionAccountHome(record.accountHome)
  if (
    !profile ||
    record.provider !== 'codex' ||
    !isNativeLocalLocation(record.location) ||
    home.variable !== 'CODEX_HOME' ||
    basis.readOnly ||
    (record.launchedAccount &&
      !agentSessionAccountHomesEqual(record.launchedAccount.accountHome, home))
  ) {
    throw new Error('agent_profile_binding_mismatch')
  }
  const { chat, preferences } = await prepareInstance(profile.binding, 'codex')
  const args = tokenizeStartupCommand(preferences?.args ?? '', 'posix')
  if (!args.ok) {
    throw new Error('agent_profile_invalid_arguments')
  }
  const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
  const permission = basis.permissionMode
  return {
    launch: {
      command: chat.command,
      args: [
        ...codexOrcaHooksOffArgs(home.path),
        ...codexStructuredLaunchArgs(args.tokens),
        'app-server'
      ],
      customCommand: true,
      profileBinding: profile.binding,
      codexProfile: profile,
      codexHome: home.path,
      launchAccount: { route: 'unknown', codexHome: home.path },
      resumeThreadId: head?.handle.nativeId ?? null,
      ...(permission === 'own'
        ? {}
        : { permissionPolicy: codexStructuredPermissionPolicy(permission ?? 'ask') }),
      ...(record.options?.model ? { model: record.options.model } : {})
    },
    env: profileEnvironment({ ...(await basis.baseEnvironment()), ...preferences?.env }),
    inheritedEnvToDelete: CODEX_WRAPPER_ENV_TO_DELETE
  }
}

// A bound chat never adopts a relay or pooled server created under another account.
export function openNamedCodexConnection(
  profile: NonNullable<CodexStructuredLaunch['codexProfile']>
): typeof spawnCodexAppServerConnection {
  return async (launch, handlers) => {
    const lease = reserveProfileConnection(await localProfileDirectory(), profile)
    try {
      const { chat } = await preflightLocalProfile(profile.binding)
      if (launch.command !== chat.command) {
        throw new Error('agent_profile_command_mismatch')
      }
      lease.check()
      const connection = await spawnCodexAppServerConnection(launch, {
        ...handlers,
        onClose(error) {
          lease.release()
          handlers?.onClose?.(error)
        }
      }).catch((error) => {
        throw profileConnectError(launch.command, error)
      })
      lease.attach(connection)
      await preflightLocalProfile(profile.binding)
      lease.check()
      const request = connection.request.bind(connection)
      connection.request = async (method, params, options) => {
        lease.check()
        if (
          (method.startsWith('turn/') && method !== 'turn/interrupt') ||
          method.startsWith('thread/') ||
          method === 'account/rateLimits/read'
        ) {
          try {
            await checkCodexProfile({ request }, profile)
          } catch (error) {
            lease.retire()
            throw error
          }
          lease.check()
        }
        try {
          const result = await request(
            method,
            params,
            method === 'initialize' ? { ...options, timeoutMs: 20000 } : options
          )
          lease.check()
          return result
        } catch (error) {
          if (method === 'initialize') {
            lease.retire()
            throw profileConnectError(launch.command, error)
          }
          throw error
        }
      }
      return connection
    } catch (error) {
      lease.retire()
      throw error
    }
  }
}
