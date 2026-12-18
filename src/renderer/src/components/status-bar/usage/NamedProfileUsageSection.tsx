import React from 'react'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { AgentProfileAccountSnapshot } from '../../../../../shared/agent-launch/contracts/named-agent-profile-account'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { createPoolGroupLabelIndex } from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { getBlockedUsageWindows } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import {
  formatProfileAccountErrorMessage,
  profileCommandLabel
} from '../../settings/accounts/NamedProfileAccountsGroup'
import { ProviderPanel, formatTimeAgo } from './provider-usage-panel'
import { DetailMetric } from './usage-roster-metrics'
import { shortUsageLabel, usedSections } from './usage-headline-sections'
import { soonestResetLabel } from './usage-reset-caption'
import { formatScopedUsageTitle } from './usage-percentage-label'
import { formatBlockedUsageReason } from './usage-blocked-reason'
import { UsageRosterRowSummary } from './UsageRosterRowSummary'
import { UsageDisplayToggle } from './usage-meter'
import { UsageRefreshButton } from './UsageRefreshButton'
import { useResetCountdownClock } from './useResetCountdownClock'
import { isUsageDialogTarget } from './ProviderDetailsMenu'

function ProfileUsageRow({
  item,
  display,
  mode,
  now,
  onRefresh,
  actionsAvailable
}: {
  item: AgentProfileAccountSnapshot
  display: UsagePercentageDisplay
  mode: StatusBarUsageMode
  now: number
  onRefresh: () => void
  actionsAvailable: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const limits = item.rateLimits
  const sections = limits ? usedSections(limits, t) : []
  const hasUsage = sections.length > 0
  const isCompact = mode === 'compact'
  const showDetails = hasUsage && !isCompact
  const blocked = showDetails && limits ? getBlockedUsageWindows(limits) : null
  const soonestReset =
    showDetails && limits ? soonestResetLabel(sections, now, intlLocale, t, blocked) : null
  const poolContext =
    showDetails && limits
      ? {
          poolLabels: createPoolGroupLabelIndex(limits.buckets ?? []),
          bucketNames: limits.buckets?.length
            ? new Set(limits.buckets.map((bucket) => bucket.name))
            : undefined
        }
      : undefined

  const cmdLabel = profileCommandLabel(item.command)
  const identity = item.account.email ?? item.account.displayName ?? null
  const errorText = formatProfileAccountErrorMessage(item.account.error, t)
  const subtitle = identity ?? cmdLabel
  const statusBadge = item.isFetching
    ? t('auto.components.status.bar.UsageRosterPanel.refreshing', 'Refreshing…')
    : item.account.status === 'signed-out'
      ? t('profiles.statusSignedOut', 'Signed out')
      : errorText
        ? t('profiles.statusError', 'Connect error')
        : limits?.status === 'unavailable'
          ? t('auto.components.status.bar.UsageRosterPanel.noUsageData', 'No usage data')
          : cmdLabel

  const pulseClass = item.isFetching ? 'animate-pulse motion-reduce:animate-none' : undefined

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex items-center gap-2.5">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
          <AgentIcon agent={item.baseAgent} size={13} />
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1 text-[13px] font-medium text-foreground">
          <span className="truncate">
            {item.name}
            {item.account.plan ? (
              <span className="font-normal text-muted-foreground"> · {item.account.plan}</span>
            ) : subtitle !== item.name ? (
              <span className="font-normal text-muted-foreground"> · {subtitle}</span>
            ) : null}
          </span>
          {actionsAvailable ? (
            <UsageRefreshButton
              providerName={item.name}
              isRefreshing={item.isFetching}
              onRefresh={onRefresh}
              stopRowEvents
            />
          ) : null}
        </span>
        {!hasUsage ? (
          <span
            className={cn(
              'shrink-0 text-[11px]',
              errorText ? 'text-destructive' : 'text-muted-foreground',
              pulseClass
            )}
          >
            {statusBadge}
          </span>
        ) : showDetails ? (
          soonestReset ? (
            <span className={cn('shrink-0 text-[11px] text-muted-foreground', pulseClass)}>
              {soonestReset}
            </span>
          ) : null
        ) : limits ? (
          <span className={cn('shrink-0', pulseClass)}>
            <UsageRosterRowSummary p={limits} display={display} now={now} />
          </span>
        ) : null}
      </div>
      {errorText ? (
        <span className="pl-[30px] text-[11px] break-words text-destructive">{errorText}</span>
      ) : null}
      {showDetails && limits && sections.length > 0 ? (
        <div className={cn('flex flex-wrap items-center gap-x-2.5 gap-y-1 pl-[30px]', pulseClass)}>
          {sections.map((section) => {
            const label = shortUsageLabel(limits, section, false, t, poolContext)
            const blocker = blocked?.get(section.window)
            const title = formatScopedUsageTitle(limits, { ...section, label }, display, t)
            const reason = formatBlockedUsageReason(limits, blocker, now, t)
            return (
              <DetailMetric
                key={section.label}
                section={section}
                label={label}
                display={display}
                title={title && reason ? `${title}. ${reason}` : (reason ?? title)}
                blocked={blocker !== undefined}
              />
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

export function NamedProfileUsageSection({
  accounts,
  display,
  statusBarUsageMode,
  actionsAvailable,
  onRefreshOne,
  onOpenSettings
}: {
  accounts: readonly AgentProfileAccountSnapshot[]
  display: UsagePercentageDisplay
  statusBarUsageMode: StatusBarUsageMode
  actionsAvailable: boolean
  onRefreshOne: (profileId: string) => void
  onOpenSettings: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const enabled = accounts.filter((item) => item.enabled)
  const resetTimestamps = enabled.flatMap((item) =>
    item.rateLimits
      ? [
          item.rateLimits.session?.resetsAt ?? null,
          item.rateLimits.weekly?.resetsAt ?? null,
          item.rateLimits.monthly?.resetsAt ?? null
        ]
      : []
  )
  const now = useResetCountdownClock(resetTimestamps, enabled.length > 0)

  if (enabled.length === 0) {
    return (
      <p className="px-3.5 py-3 text-muted-foreground">
        {t(
          'profiles.noEnabledInstances',
          'No enabled instances. Configure them in Settings → Agents.'
        )}
      </p>
    )
  }

  return (
    <>
      <div className="px-3.5 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
        {t('profiles.statusBarSectionTitle', 'Configured instances')}
      </div>
      {enabled.map((item) => {
        const cmdLabel = profileCommandLabel(item.command)
        const errorText = formatProfileAccountErrorMessage(item.account.error, t)
        const hasSubmenu =
          actionsAvailable && Boolean(item.rateLimits || errorText || item.account.email)
        const rowNode = (
          <ProfileUsageRow
            item={item}
            display={display}
            mode={statusBarUsageMode}
            now={now}
            onRefresh={() => onRefreshOne(item.profileId)}
            actionsAvailable={actionsAvailable}
          />
        )

        if (!hasSubmenu) {
          return (
            <DropdownMenuItem
              key={item.profileId}
              disabled={!actionsAvailable}
              onSelect={onOpenSettings}
              className="w-full cursor-pointer rounded-none px-3.5 py-2"
            >
              {rowNode}
            </DropdownMenuItem>
          )
        }

        const limits = item.rateLimits
        return (
          <DropdownMenuSub key={item.profileId}>
            <DropdownMenuSubTrigger className="w-full items-center gap-3 px-3.5 py-2">
              {rowNode}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent
              {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
              collisionPadding={{ top: 8, bottom: 32, left: 8, right: 8 }}
              scrollable
              className="w-[400px] max-w-[calc(100vw-1rem)] p-3"
              onInteractOutside={(event) => {
                if (isUsageDialogTarget(event.target)) {
                  event.preventDefault()
                }
              }}
            >
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                    <AgentIcon agent={item.baseAgent} size={14} />
                    <span className="truncate">{item.name}</span>
                    <span className="text-xs font-normal text-muted-foreground">· {cmdLabel}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1 text-muted-foreground">
                    {item.isFetching ? (
                      <span>
                        {t('auto.components.status.bar.UsageRosterPanel.refreshing', 'Refreshing…')}
                      </span>
                    ) : item.probedAt ? (
                      <span>
                        {t('auto.components.status.bar.tooltip.updatedAgo', 'Updated {{time}}', {
                          time: formatTimeAgo(item.probedAt, t)
                        })}
                      </span>
                    ) : null}
                    <UsageRefreshButton
                      providerName={item.name}
                      isRefreshing={item.isFetching}
                      onRefresh={() => onRefreshOne(item.profileId)}
                    />
                  </div>
                </div>
                {item.account.email || item.account.workspaceLabel || item.account.accountHome ? (
                  <div className="truncate text-muted-foreground">
                    {[
                      item.account.email,
                      item.account.workspaceLabel,
                      !item.account.email ? item.account.accountHome : null
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                ) : null}
                {errorText ? (
                  <div className="rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-2 text-destructive [overflow-wrap:anywhere]">
                    {errorText}
                  </div>
                ) : null}
                {limits ? (
                  <ProviderPanel
                    p={limits}
                    usagePercentageDisplay={display}
                    headerAction={
                      hasUsageData(limits) ? <UsageDisplayToggle asMenuItem /> : undefined
                    }
                  />
                ) : null}
              </div>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )
      })}
    </>
  )
}
