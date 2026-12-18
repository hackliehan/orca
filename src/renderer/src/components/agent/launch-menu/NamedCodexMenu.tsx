import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import type { LaunchSource } from '../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { useState } from 'react'
import {
  buildInstanceLaunchSessionOptions,
  InstanceLaunchOptionsFields,
  resolveInstanceDefaultSurface,
  type InstanceLaunchOptionPick
} from '../InstanceLaunchOptionsFields'
import { launchInstance, setDefaultInstance } from '../instance-launch'
import { useNamedCodexProfiles, type CodexProfile } from '../use-named-codex-profiles'

function matchesProfileQuery(profile: CodexProfile, query: string): boolean {
  if (!query) {
    return true
  }
  const aliases =
    getAgentCatalog()
      .find((item) => item.id === profile.baseAgent)
      ?.searchAliases?.join(' ') ?? ''
  return `${formatAgentTypeLabel(profile.baseAgent)} ${profile.baseAgent} ${aliases} / ${profile.name}`
    .toLowerCase()
    .includes(query)
}

function ProfileSetupSubmenu({
  profile,
  worktreeId,
  isDefault,
  onLaunch
}: {
  profile: CodexProfile
  worktreeId: string
  isDefault: boolean
  onLaunch: (surface: 'chat' | 'terminal', sessionOptions?: Record<string, string>) => void
}) {
  const t = useTranslate()
  const [pick, setPick] = useState<InstanceLaunchOptionPick>(() => ({
    surface: resolveInstanceDefaultSurface(profile)
  }))
  return (
    <div
      className="grid w-64 gap-2.5 p-2"
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <InstanceLaunchOptionsFields
        profile={profile}
        worktreeId={worktreeId}
        value={pick}
        onChange={setPick}
      />
      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={isDefault}
          onClick={() => void setDefaultInstance(profile.binding.profileId)}
        >
          {isDefault
            ? t('profiles.defaultBadge', 'Default')
            : t('agentPicker.setAsDefault', 'Set as default')}
        </Button>
        <Button
          type="button"
          size="xs"
          onClick={() => onLaunch(pick.surface, buildInstanceLaunchSessionOptions(pick))}
        >
          {pick.surface === 'chat'
            ? t('agentPicker.launchChat', 'Launch chat')
            : t('agentPicker.launchTerminal', 'Launch terminal')}
        </Button>
      </div>
    </div>
  )
}

export function NamedCodexMenu({
  worktreeId,
  groupId,
  query = '',
  disabled = false,
  showSetupSubmenu = false,
  prompt,
  promptDelivery,
  canSendPrompt,
  onPromptDelivered,
  onPromptHandedOff,
  onFocusTerminal,
  launchSource
}: {
  worktreeId: string
  groupId: string
  query?: string
  disabled?: boolean
  showSetupSubmenu?: boolean
  prompt?: string
  promptDelivery?: 'auto-submit' | 'draft' | 'submit-after-ready'
  canSendPrompt?: () => boolean
  onPromptDelivered?: () => void
  onPromptHandedOff?: (delivered: Promise<unknown>) => void
  onFocusTerminal?: (tabId: string) => void
  launchSource?: LaunchSource
}) {
  const t = useTranslate()
  const target = useAgentDetectionTargetForWorktree(worktreeId)
  const { profiles, defaultProfileId, loading, chat, terminal } = useNamedCodexProfiles(
    target?.kind === 'local'
  )
  const search = query.trim().toLowerCase()
  const matches = profiles?.filter((profile) => matchesProfileQuery(profile, search))

  const runProfileLaunch = async (
    profile: CodexProfile,
    surface: 'chat' | 'terminal',
    sessionOptions?: Record<string, string>
  ) => {
    if (prompt && canSendPrompt && !canSendPrompt()) {
      return
    }
    const delivery: 'submit' | 'draft' =
      promptDelivery === 'draft' ||
      (profile.baseAgent === 'claude' && surface === 'terminal' && promptDelivery !== 'auto-submit')
        ? 'draft'
        : 'submit'
    const result = await launchInstance(profile, worktreeId, groupId, surface, {
      ...(prompt ? { prompt: { text: prompt, delivery } } : {}),
      ...(sessionOptions ? { sessionOptions } : {}),
      ...(launchSource ? { launchSource } : {})
    })
    if (!result) {
      return
    }
    if (result.outcome.kind === 'terminal') {
      onFocusTerminal?.(result.outcome.handle)
    }
    if (prompt) {
      const confirmed =
        (result.outcome.kind === 'structured' && result.prompt?.outcome === 'journaled') ||
        (result.outcome.kind === 'terminal' && result.prompt?.outcome === 'handed-to-terminal')
      onPromptHandedOff?.(Promise.resolve(confirmed))
      if (confirmed) {
        onPromptDelivered?.()
      }
    }
  }

  if (loading && !profiles?.length) {
    return (
      <>
        <DropdownMenuItem variant="launch" disabled>
          <span className="text-xs text-muted-foreground">
            {t('auto.components.tab.bar.QuickLaunchButton.agentsLoading', 'Loading agents')}
          </span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
      </>
    )
  }
  if (!matches?.length) {
    if (search) {
      return null
    }
    return (
      <>
        <DropdownMenuItem variant="launch" disabled>
          <span className="text-xs text-muted-foreground">
            {t(
              'profiles.noEnabledInstances',
              'No enabled instances. Configure them in Settings → Agents.'
            )}
          </span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
      </>
    )
  }
  return (
    <>
      {matches.flatMap((profile) => {
        const surfaces = !profile.supportsChat
          ? (['terminal'] as const)
          : profile.preferences?.opensAs === 'terminal'
            ? (['terminal', 'chat'] as const)
            : (['chat', 'terminal'] as const)
        const isDefault = defaultProfileId === profile.binding.profileId
        const items = surfaces.map((surface) => (
          <DropdownMenuItem
            key={profile.binding.profileId + surface}
            variant="launch"
            disabled={disabled || !profile.enabled || !(surface === 'chat' ? chat : terminal)}
            onSelect={() => void runProfileLaunch(profile, surface)}
          >
            <AgentIcon agent={profile.baseAgent} size={14} />
            <span className="min-w-0 flex-1 truncate">
              {formatAgentTypeLabel(profile.baseAgent)} / {profile.name}
            </span>
            <span className="text-xs text-muted-foreground">
              {surface === 'chat'
                ? t('profiles.localChat', 'Local chat · Script')
                : t('profiles.localTerminal', 'Local terminal · Script')}
            </span>
          </DropdownMenuItem>
        ))
        if (showSetupSubmenu && profile.enabled && profile.supportsChat && !disabled && chat) {
          items.push(
            <DropdownMenuSub key={`${profile.binding.profileId}:setup`}>
              <DropdownMenuSubTrigger className="pl-7 text-xs text-muted-foreground">
                {t('agentPicker.setupInstance', 'Configure {{name}}…', { name: profile.name })}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent sideOffset={6}>
                <ProfileSetupSubmenu
                  profile={profile}
                  worktreeId={worktreeId}
                  isDefault={isDefault}
                  onLaunch={(surface, sessionOptions) =>
                    void runProfileLaunch(profile, surface, sessionOptions)
                  }
                />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )
        }
        return items
      })}
      <DropdownMenuSeparator />
    </>
  )
}
