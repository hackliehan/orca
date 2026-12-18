import { useState } from 'react'
import { Terminal } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { launchInstance } from '@/components/agent/instance-launch'
import {
  buildInstanceLaunchSessionOptions,
  InstanceLaunchOptionsFields,
  resolveInstanceDefaultSurface,
  type InstanceLaunchOptionPick
} from '@/components/agent/InstanceLaunchOptionsFields'
import { useNamedCodexProfiles } from '@/components/agent/use-named-codex-profiles'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'

const STANDARD_PICKER_VALUE = '__standard__'

export function useWorkspaceInstance(local: boolean, contextKey: unknown) {
  const t = useTranslate()
  const { active, loading, profiles, defaultProfileId } = useNamedCodexProfiles(local)
  const [instancePick, setInstancePick] = useState<{
    key: typeof contextKey
    id: string
  }>()
  const [optionsPick, setOptionsPick] = useState<{
    profileId: string
    pick: InstanceLaunchOptionPick
  }>()
  const instanceId = active
    ? instancePick?.key === contextKey && instancePick
      ? instancePick.id
      : defaultProfileId
    : null
  const instance = profiles?.find((item) => item.binding.profileId === instanceId && item.enabled)
  const missingOrDisabled = instanceId
    ? profiles?.find((item) => item.binding.profileId === instanceId)
    : undefined
  const instanceBlocked = Boolean(
    active && ((loading && !instancePick) || (instanceId && !instance))
  )
  const launchPick: InstanceLaunchOptionPick | undefined = instance
    ? optionsPick?.profileId === instance.binding.profileId
      ? optionsPick.pick
      : { surface: resolveInstanceDefaultSurface(instance) }
    : undefined

  const instancePicker = active ? (
    <div className="space-y-2">
      <Select
        disabled={loading}
        value={loading ? '' : instanceId || STANDARD_PICKER_VALUE}
        onValueChange={(value) => {
          const nextId = value === STANDARD_PICKER_VALUE ? '' : value
          setInstancePick({ key: contextKey, id: nextId })
          const nextProfile = profiles?.find((item) => item.binding.profileId === nextId)
          if (nextProfile) {
            setOptionsPick({
              profileId: nextProfile.binding.profileId,
              pick: { surface: resolveInstanceDefaultSurface(nextProfile) }
            })
          }
        }}
      >
        <SelectTrigger
          size="sm"
          data-agent-launch-picker-trigger="true"
          aria-label={t('profiles.selectAgent', 'Local agent')}
          className="w-full"
        >
          {loading ? (
            <span className="text-muted-foreground">
              {t('profiles.loading', 'Loading local agents…')}
            </span>
          ) : (
            <SelectValue />
          )}
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          <SelectItem value={STANDARD_PICKER_VALUE}>
            <span className="inline-flex min-w-0 items-center gap-2">
              <Terminal className="size-3.5 shrink-0" />
              <span className="truncate">
                {t('auto.components.agent.AgentCombobox.986f946354', 'Blank Terminal')}
              </span>
            </span>
          </SelectItem>
          {instanceId && !instance && (
            <SelectItem disabled value={instanceId}>
              {missingOrDisabled
                ? `${formatAgentTypeLabel(missingOrDisabled.baseAgent)} / ${missingOrDisabled.name} (${t('profiles.disabled', 'Disabled')})`
                : t('profiles.invalid', 'Instance unavailable')}
            </SelectItem>
          )}
          {(profiles?.some((item) => item.enabled) ?? false) && <SelectSeparator />}
          {profiles
            ?.filter((item) => item.enabled)
            .map((item) => (
              <SelectItem key={item.binding.profileId} value={item.binding.profileId}>
                <span className="inline-flex min-w-0 items-center gap-2">
                  <span className="inline-flex size-4 shrink-0 items-center justify-center">
                    <AgentVariantIcon agent={item.baseAgent} size={14} />
                  </span>
                  <span className="truncate">
                    {formatAgentTypeLabel(item.baseAgent)} / {item.name}
                  </span>
                </span>
              </SelectItem>
            ))}
        </SelectContent>
      </Select>
      {instance && launchPick ? (
        <InstanceLaunchOptionsFields
          profile={instance}
          value={launchPick}
          onChange={(pick) => setOptionsPick({ profileId: instance.binding.profileId, pick })}
        />
      ) : null}
      {!loading && instanceId && !instance && (
        <p className="text-xs text-destructive">
          {t(
            'profiles.workspaceUnavailable',
            'The selected local agent is unavailable. Choose another option or review Settings.'
          )}
        </p>
      )}
    </div>
  ) : null

  return { active, instanceId, instancePicker, instance, launchPick, instanceBlocked }
}

export function workspaceInstanceOptions(
  instance: NonNullable<ReturnType<typeof useWorkspaceInstance>['instance']>,
  note = '',
  isSubmissionCancelled: () => boolean = () => false,
  launchPick?: InstanceLaunchOptionPick
) {
  const trimmedNote = note.trim()
  const surface = launchPick?.surface ?? resolveInstanceDefaultSurface(instance)
  const sessionOptions = launchPick ? buildInstanceLaunchSessionOptions(launchPick) : undefined
  return {
    setupOnly: true as const,
    onInstanceReady: (
      worktreeId: string,
      context?: {
        prompt?: string
        draftPrompt?: string
        presentation?: 'focused' | 'background'
      }
    ) => {
      if (isSubmissionCancelled()) {
        return
      }
      const draftText = context?.draftPrompt?.trim()
      const submitText = context?.prompt?.trim() || trimmedNote
      const prompt = draftText
        ? { text: draftText, delivery: 'draft' as const }
        : submitText
          ? {
              text: submitText,
              delivery:
                instance.baseAgent === 'claude' && surface === 'terminal'
                  ? ('draft' as const)
                  : ('submit' as const)
            }
          : undefined
      void launchInstance(instance, worktreeId, undefined, surface, {
        ...(prompt ? { prompt } : {}),
        ...(sessionOptions ? { sessionOptions } : {}),
        presentation: context?.presentation ?? 'focused'
      })
    }
  }
}
