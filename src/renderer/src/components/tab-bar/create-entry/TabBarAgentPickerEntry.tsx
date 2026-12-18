import { NamedCodexMenu } from '../../agent/launch-menu/NamedCodexMenu'
import { useMemo, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import {
  useAgentPickerInventoryEntries,
  type AgentPickerInventorySource
} from '../../agent/agent-picker-inventory-source'
import { launchInstance } from '../../agent/instance-launch'
import { useNamedCodexProfiles, type CodexProfile } from '../../agent/use-named-codex-profiles'
import { buildBotNewChatSearchOptions } from '../../bots/bot-new-chat-search-options'
import { useBotNewChatLaunch } from '../../bots/use-bot-new-chat-launch'
import type { BotNewChatAgent } from '../../../../../shared/bots/bot-agent-choices'
import type { Bot } from '../../../../../shared/bot-types'
import {
  buildAgentPickerLaunchOptions,
  type TabAgentLaunchOption
} from './tab-agent-launch-options'
import TabBarCreateEntry from './TabBarCreateEntry'
import type { TabBarCreateEntryProps } from './tab-create-entry-props'

type PickerEntryProps = Omit<TabBarCreateEntryProps, 'agentPickerEntries' | 'agentOptions'> & {
  inventory: AgentPickerInventorySource
  hideAgents?: boolean
  showInstances?: boolean
}

function buildInstanceSearchOptions(
  profiles: readonly CodexProfile[] | undefined,
  capabilities: { chat: boolean; terminal: boolean },
  t: ReturnType<typeof useTranslate>
): {
  options: TabAgentLaunchOption[]
  byId: Map<string, { profile: CodexProfile; surface: 'chat' | 'terminal' }>
} {
  const options: TabAgentLaunchOption[] = []
  const byId = new Map<string, { profile: CodexProfile; surface: 'chat' | 'terminal' }>()
  for (const profile of profiles ?? []) {
    const entry = getAgentCatalog().find((item) => item.id === profile.baseAgent)
    const baseLabel = formatAgentTypeLabel(profile.baseAgent)
    const surfaces = !profile.supportsChat
      ? (['terminal'] as const)
      : profile.preferences?.opensAs === 'terminal'
        ? (['terminal', 'chat'] as const)
        : (['chat', 'terminal'] as const)
    for (const surface of surfaces) {
      const id = `profile:${profile.binding.profileId}:${surface}`
      const surfaceText =
        surface === 'chat'
          ? t('agentPicker.surfaceChat', 'Chat')
          : t('agentPicker.surfaceTerminal', 'Terminal')
      const aliases = [
        profile.name.toLowerCase(),
        profile.baseAgent.toLowerCase(),
        baseLabel.toLowerCase(),
        surface,
        ...(entry?.searchAliases ?? []).map((item) => item.toLowerCase())
      ]
      byId.set(id, { profile, surface })
      options.push({
        id,
        agent: profile.baseAgent,
        label: `${baseLabel} / ${profile.name} (${surfaceText})`,
        aliases,
        disabled:
          !profile.enabled || !(surface === 'chat' ? capabilities.chat : capabilities.terminal)
      })
    }
  }
  return { options, byId }
}

// Subscribe inside the menu so inventory updates do not re-render the tab bar.
export function TabBarAgentPickerEntry({
  inventory,
  hideAgents = false,
  showInstances = false,
  botHome = null,
  ...props
}: PickerEntryProps & {
  /** In a bot's home its chats take the agents' place: typing an agent's name finds its side chat.
   *  `agents` are the ones its + menu offers (a shared agent's are its owner's). */
  botHome?: { bot: Bot; agents: BotNewChatAgent[] } | null
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const entries = useAgentPickerInventoryEntries(inventory)
  const commandOverrides = useAppStoreKey('settings', (settings) => settings?.agentCmdOverrides)
  const launchOptions = useMemo(
    () => buildAgentPickerLaunchOptions(entries, commandOverrides),
    [entries, commandOverrides]
  )
  const localProfiles = useNamedCodexProfiles(showInstances)
  const instanceSearch = useMemo(
    () =>
      showInstances
        ? buildInstanceSearchOptions(
            localProfiles.profiles,
            { chat: localProfiles.chat, terminal: localProfiles.terminal },
            t
          )
        : null,
    [showInstances, localProfiles.profiles, localProfiles.chat, localProfiles.terminal, t]
  )
  if (botHome) {
    return <BotChatPickerEntry {...props} {...botHome} overrides={commandOverrides} />
  }
  const handleLaunchOption = (option: TabAgentLaunchOption): boolean | void | Promise<boolean> => {
    if (showInstances && option.id && instanceSearch?.byId.has(option.id)) {
      const target = instanceSearch.byId.get(option.id)!
      void launchInstance(target.profile, props.worktreeId, props.groupId, target.surface)
      return true
    }
    return props.onLaunchAgentOption?.(option)
  }
  return hideAgents ? (
    <TabBarCreateEntry {...props} />
  ) : (
    <>
      <TabBarCreateEntry
        {...props}
        agentPickerEntries={showInstances ? undefined : entries}
        agentOptions={showInstances ? instanceSearch?.options : launchOptions}
        onLaunchAgentOption={handleLaunchOption}
        onQueryChange={(value) => {
          if (showInstances) {
            setQuery(value)
          }
          props.onQueryChange?.(value)
        }}
      />
      {showInstances && query.trim().length === 0 && (
        <NamedCodexMenu worktreeId={props.worktreeId} groupId={props.groupId} showSetupSubmenu />
      )}
    </>
  )
}

function BotChatPickerEntry({
  bot,
  agents,
  overrides,
  onLaunchAgentOption,
  ...props
}: Omit<PickerEntryProps, 'inventory' | 'hideAgents'> & {
  bot: Bot
  agents: BotNewChatAgent[]
  overrides: Partial<Record<TabAgentLaunchOption['agent'], string>> | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const { startSideChat } = useBotNewChatLaunch(bot, props.worktreeId)
  const agentsKey = agents
    .map(({ agent, unavailable }) => (unavailable ? `${agent}:${unavailable}` : agent))
    .join(',')
  const [offered, setOffered] = useState({ key: agentsKey, agents })
  if (offered.key !== agentsKey) {
    setOffered({ key: agentsKey, agents })
  }
  const agentOptions = useMemo(
    () => buildBotNewChatSearchOptions(bot, offered.agents, overrides, t),
    [bot, offered.agents, overrides, t]
  )
  const launch = (option: TabAgentLaunchOption): boolean | void | Promise<boolean> => {
    if (!option.botChat) {
      return onLaunchAgentOption?.(option)
    }
    startSideChat(option.botChat.agent)
    return true
  }
  return <TabBarCreateEntry {...props} agentOptions={agentOptions} onLaunchAgentOption={launch} />
}
