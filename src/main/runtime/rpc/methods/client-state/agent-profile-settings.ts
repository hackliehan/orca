import { sameAgentProfileBinding } from '../../../../../shared/agent-launch/contracts/named-agent-profile'
import { requireInstalledStructuredHost } from '../structured-sessions/creation/structured-agent-session-gate'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import {
  NAMED_CODEX_CHAT_CAPABILITY,
  NAMED_CODEX_TERMINAL_CAPABILITY
} from '../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import {
  localProfileDirectory,
  namedAgentProfileStore
} from '../../../../agent-launch/named-agent-profile-store'
import {
  invalidateProfileAccountCache,
  listAgentProfileAccounts
} from '../../../../agent-launch/named-agent-profile-accounts'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import {
  AgentProfileAccountsQuery,
  AgentProfileInspectCommand,
  LocalAgentProfileBinding,
  AgentProfileTab,
  AgentProfileMutation
} from '../../../../../shared/rpc-contract/agent-launch/agent-launch-settings-params'
function desktopProfiles({ caller, callerScope, plugin, runtime }: RpcContext) {
  if (
    caller?.kind !== 'desktop' ||
    callerScope?.kind !== 'owner' ||
    plugin !== undefined ||
    process.platform !== 'darwin'
  ) {
    throw new InvalidArgumentError('agent_profile_local_desktop_required')
  }
  return namedAgentProfileStore(getProfileUserDataPath(), (binding) =>
    runtime.hasNamedTerminal(binding)
  )
}

export const AGENT_PROFILE_SETTINGS_METHODS = [
  defineMethod({
    name: 'settings.getAgentProfileTab',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentProfileTab,
    handler: async (input, context) => {
      const store = desktopProfiles(context)
      const statement =
        'paneKey' in input ? context.runtime.getInstanceStatement(input.paneKey) : null
      if (statement === undefined) {
        return { pending: true as const }
      }
      const record =
        'sessionId' in input
          ? (
              await requireInstalledStructuredHost(context, input.sessionId, true)
            ).deps.store.getRecord(input.sessionId)
          : undefined
      const binding =
        record?.agentProfile ?? record?.codexProfile?.binding ?? statement?.profileBinding
      if (!binding) {
        return null
      }
      const profile = (await store.read()).list.find((row) =>
        sameAgentProfileBinding(row.binding, binding)
      )
      return profile
        ? { name: profile.name, enabled: profile.enabled }
        : { name: null, enabled: false }
    }
  }),

  defineMethod({
    name: 'settings.previewAgentProfiles',
    permission: 'settings-write',
    share: 'not-shared',
    params: null,
    handler: (_params, context) => desktopProfiles(context).previewLocalWrappers()
  }),
  defineMethod({
    name: 'settings.verifyAgentProfile',
    permission: 'settings-write',
    share: 'not-shared',
    params: LocalAgentProfileBinding,
    handler: async (binding, context) => {
      const catalog = await desktopProfiles(context).read()
      const agent = catalog.list.find((row) =>
        sameAgentProfileBinding(row.binding, binding)
      )?.baseAgent
      if (!agent) {
        throw new Error('agent_profile_binding_mismatch')
      }
      await catalog.preflight(agent, binding)
      return { verified: true }
    }
  }),
  defineMethod({
    name: 'settings.inspectAgentProfileCommand',
    permission: 'settings-write',
    share: 'not-shared',
    params: AgentProfileInspectCommand,
    handler: (params, context) => desktopProfiles(context).inspectCommand(params)
  }),
  defineMethod({
    name: 'settings.getAgentProfiles',
    permission: 'settings-write',
    share: 'not-shared',
    params: null,
    handler: async (_params, context) => {
      const store = desktopProfiles(context)
      const { STRUCTURED_AGENT_RUNTIME_METADATA } =
        await import('../../../agent-session/installation/structured-agent-runtime-metadata')
      const chatAgents = STRUCTURED_AGENT_RUNTIME_METADATA.map(({ definition }) => definition.agent)
      return {
        chatAgents,
        profiles: await store.detailsWithStatus(),
        capabilities: [NAMED_CODEX_CHAT_CAPABILITY, NAMED_CODEX_TERMINAL_CAPABILITY],
        defaultProfileId: await store.readDefault()
      }
    }
  }),
  defineMethod({
    name: 'settings.listAgentProfileAccounts',
    permission: 'settings-write',
    share: 'not-shared',
    params: AgentProfileAccountsQuery,
    handler: async (params, context) => {
      const store = desktopProfiles(context)
      return {
        accounts: await listAgentProfileAccounts(await store.details(), params ?? undefined, {
          cacheDirectory: await localProfileDirectory()
        })
      }
    }
  }),
  defineMethod({
    name: 'settings.mutateAgentProfiles',
    permission: 'settings-write',
    share: 'not-shared',
    params: AgentProfileMutation,
    handler: async (params, context) => {
      const store = desktopProfiles(context)
      const profiles = await store.mutate(params)
      if (params.type !== 'rename' && params.type !== 'default') {
        const targetId =
          'binding' in params && params.binding ? params.binding.profileId : undefined
        if (targetId) {
          await invalidateProfileAccountCache(targetId, await localProfileDirectory())
        }
      }
      return {
        profiles,
        defaultProfileId: await store.readDefault()
      }
    }
  })
]
