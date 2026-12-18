import React from 'react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { AgentProfileAccountSnapshot } from '../../../../../shared/agent-launch/contracts/named-agent-profile-account'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { UsageRosterRowSummary } from './UsageRosterRowSummary'
import { useResetCountdownClock } from './useResetCountdownClock'

const MAX_INLINE_PROFILE_CHIPS = 4

export function ProfileStatusBarChips({
  accounts,
  display,
  compact
}: {
  accounts: readonly AgentProfileAccountSnapshot[]
  display: UsagePercentageDisplay
  compact: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const visible = accounts.filter(
    (item) => item.enabled && item.rateLimits && hasUsageData(item.rateLimits)
  )
  const resetTimestamps = visible.flatMap((item) =>
    item.rateLimits
      ? [
          item.rateLimits.session?.resetsAt ?? null,
          item.rateLimits.weekly?.resetsAt ?? null,
          item.rateLimits.monthly?.resetsAt ?? null
        ]
      : []
  )
  const now = useResetCountdownClock(resetTimestamps, visible.length > 0)
  if (visible.length === 0) {
    return (
      <span className="text-muted-foreground">
        {t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')}
      </span>
    )
  }
  const shown = visible.slice(0, MAX_INLINE_PROFILE_CHIPS)
  const overflowCount = visible.length - shown.length
  return (
    <>
      {shown.map((item) => (
        <span
          key={item.profileId}
          data-profile-usage-chip={item.profileId}
          className={cn(
            'inline-flex items-center gap-1.5',
            item.isFetching && 'animate-pulse motion-reduce:animate-none'
          )}
        >
          <AgentIcon agent={item.baseAgent} size={12} />
          {!compact ? (
            <span className="max-w-24 truncate text-muted-foreground">{item.name}</span>
          ) : null}
          {item.rateLimits ? (
            <UsageRosterRowSummary p={item.rateLimits} display={display} now={now} />
          ) : null}
        </span>
      ))}
      {overflowCount > 0 ? <span className="text-muted-foreground">+{overflowCount}</span> : null}
    </>
  )
}
