import { setDefaultInstance } from '@/components/agent/instance-launch'
import { useNamedCodexProfiles } from '@/components/agent/use-named-codex-profiles'
import { useId } from 'react'
import { Sparkles, Terminal } from 'lucide-react'
import type { AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { useTranslate } from '@/i18n/use-translate'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '../../../ui/select'
import {
  DEFAULT_AGENT_AUTO_VALUE,
  DEFAULT_AGENT_BLANK_VALUE,
  defaultTuiAgentToSelectValue,
  resolveDefaultAgentSelectOptions,
  selectValueToDefaultTuiAgent
} from './default-agent-select-value'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'

export type DefaultAgentSettingProps = {
  value: GlobalSettings['defaultTuiAgent'] | undefined
  local?: boolean
  loading?: boolean
  agents: readonly AgentCatalogEntry[]
  disabledTuiAgents?: readonly TuiAgent[] | null
  catalog?: readonly AgentCatalogEntry[]
  onChange: (agent: GlobalSettings['defaultTuiAgent']) => void
}

function DefaultAgentOptionLabel({
  icon,
  label
}: {
  icon: React.ReactNode
  label: string
}): React.JSX.Element {
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span className="inline-flex size-4 shrink-0 items-center justify-center [&_svg]:text-current">
        {icon}
      </span>
      <span className="truncate">{label}</span>
    </span>
  )
}

export function DefaultAgentSetting({
  value,
  local = false,
  loading = false,
  agents,
  disabledTuiAgents,
  catalog = agents,
  onChange
}: DefaultAgentSettingProps): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const title = t('settings.agents.defaultAgentTitle', 'Default agent')
  const {
    active: profilesActive,
    profiles,
    defaultProfileId,
    loading: profilesLoading
  } = useNamedCodexProfiles(local)
  const isLoading = loading || profilesLoading
  const selected = profilesActive ? defaultProfileId : null
  const selectValue = selected
    ? `instance:${selected}`
    : profilesActive
      ? DEFAULT_AGENT_BLANK_VALUE
      : defaultTuiAgentToSelectValue(value)
  const options = profilesActive
    ? []
    : resolveDefaultAgentSelectOptions({
        installedAgents: agents,
        disabledTuiAgents,
        savedDefault: value,
        catalog
      })

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <h3 id={labelId} className="text-sm font-semibold">
        {title}
      </h3>
      <Select
        value={isLoading ? '' : selectValue}
        disabled={isLoading}
        onValueChange={(next) => {
          if (profilesActive && next.startsWith('instance:')) {
            void setDefaultInstance(next.slice(9))
            return
          }
          if (profilesActive && selected) {
            void setDefaultInstance(null).then((cleared) => {
              if (cleared) {
                onChange(selectValueToDefaultTuiAgent(next))
              }
            })
            return
          }
          onChange(selectValueToDefaultTuiAgent(next))
        }}
      >
        <SelectTrigger size="sm" aria-labelledby={labelId} className="w-52 max-w-full">
          {isLoading ? <span className="h-4" /> : <SelectValue />}
        </SelectTrigger>
        <SelectContent position="popper" align="end">
          {!profilesActive && (
            <SelectItem value={DEFAULT_AGENT_AUTO_VALUE}>
              <DefaultAgentOptionLabel
                icon={<Sparkles className="size-3.5" />}
                label={t('settings.agents.defaultAgentAuto', 'Auto')}
              />
            </SelectItem>
          )}
          <SelectItem value={DEFAULT_AGENT_BLANK_VALUE}>
            <DefaultAgentOptionLabel
              icon={<Terminal className="size-3.5" />}
              label={t('auto.components.agent.AgentCombobox.986f946354', 'Blank Terminal')}
            />
          </SelectItem>
          {selected && !profiles?.some((p) => p.binding.profileId === selected) && (
            <SelectItem disabled value={selectValue}>
              {t('profiles.invalid', 'Instance unavailable')}
            </SelectItem>
          )}
          {profiles?.map((p) => (
            <SelectItem
              key={p.binding.profileId}
              value={`instance:${p.binding.profileId}`}
              disabled={!p.enabled}
            >
              <DefaultAgentOptionLabel
                icon={<AgentVariantIcon agent={p.baseAgent} size={14} />}
                label={
                  p.enabled
                    ? `${formatAgentTypeLabel(p.baseAgent)} / ${p.name}`
                    : `${formatAgentTypeLabel(p.baseAgent)} / ${p.name} (${t('profiles.disabled', 'Disabled')})`
                }
              />
            </SelectItem>
          ))}
          {options.length > 0 ? <SelectSeparator /> : null}
          {options.map((agent) => (
            <SelectItem key={agent.id} value={agent.id}>
              <DefaultAgentOptionLabel
                icon={<AgentVariantIcon agent={agent.id} size={14} />}
                label={agent.label}
              />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
