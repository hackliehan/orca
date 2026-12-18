import { createContext, useContext } from 'react'
import {
  useNamedProfileAccounts,
  profileAccountsForAgent,
  type NamedProfileAccountsResult
} from '@/components/agent/use-named-profile-accounts'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { RefreshCw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentProfileAccountSnapshot } from '../../../../../shared/agent-launch/contracts/named-agent-profile-account'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { formatRateLimitUserFacingError } from '../../../../../shared/agent-usage/status-copy/rate-limit-user-facing-error'
import { profileFailure } from '@/components/agent/use-named-codex-profiles'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Badge } from '../../ui/badge'
import { AccountCard, AccountCardTag } from './account-card'
import { AccountUsageDetails, AccountUsageSummary } from './account-card-usage'
import { AccountRowActionButton } from './provider-account-list'
import { AccountUsageReading } from '../../status-bar/accounts/AccountUsageGauge'
import { AccountProvider, useAccountFilter } from './account-provider'

const ProfileDirectory = createContext<NamedProfileAccountsResult | null>(null)

export function NamedProfileAccountsProvider({ children }: { children: React.ReactNode }) {
  const accounts = useNamedProfileAccounts(true, 'missing-only')
  return <ProfileDirectory value={accounts}>{children}</ProfileDirectory>
}

export function useProfileDirectory() {
  return useContext(ProfileDirectory)
}

function useNamedProfileAccountsSlot(agent: TuiAgent, name: string) {
  const directory = useProfileDirectory()
  const { query, match } = useAccountFilter(name)
  const accounts = profileAccountsForAgent(directory?.accounts ?? [], agent)
  const matched = query
    ? accounts.filter((item) => match(profileAccountSearchText(item))).length
    : 0
  return {
    query,
    match,
    matched,
    count: accounts.length,
    rows: <NamedProfileAccountsGroup accounts={accounts} onRefreshOne={directory?.refreshOne} />
  }
}

export function profileCommandLabel(command: string): string {
  return command.split(/[\\/]/).pop() || command
}

export function profileAccountSearchText(item: AgentProfileAccountSnapshot): string {
  return [
    item.name,
    profileCommandLabel(item.command),
    item.command,
    item.baseAgent,
    item.account.email,
    item.account.displayName,
    item.account.workspaceLabel,
    item.account.plan,
    item.account.accountHome
  ]
    .filter(Boolean)
    .join(' ')
}

export function formatProfileAccountErrorMessage(
  error: string | null | undefined,
  t: ReturnType<typeof useTranslate>
): string | null {
  if (!error) {
    return null
  }
  if (/agent_profile_[a-z_]+/.test(error)) {
    return profileFailure(new Error(error))
  }
  return formatRateLimitUserFacingError(error, t) || error
}

export function NamedProfileAccountsGroup({
  accounts,
  onRefreshOne
}: {
  accounts: readonly AgentProfileAccountSnapshot[]
  onRefreshOne?: (profileId: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { query, match } = useAccountFilter()

  if (accounts.length === 0) {
    return null
  }

  const visible = query
    ? accounts.filter((item) => match(profileAccountSearchText(item)))
    : accounts
  if (visible.length === 0) {
    return null
  }

  return (
    <div className="mt-2 border-t border-border/60 pt-2">
      <div className="pb-1 text-[11px] font-medium text-muted-foreground">
        {t('profiles.accountsGroupTitle', 'Configured instances')}
      </div>
      <div className="divide-y divide-border/40">
        {visible.map((item) => {
          const cmdLabel = profileCommandLabel(item.command)
          const identity = item.account.email ?? item.account.displayName ?? null
          const errorText = formatProfileAccountErrorMessage(item.account.error, t)
          const statusDetail =
            errorText === null
              ? identity
                ? [identity, item.account.workspaceLabel].filter(Boolean).join(' · ')
                : item.account.status === 'signed-out'
                  ? t(
                      'profiles.accountSignedOut',
                      'Not signed in — run {{command}} in a terminal to sign in.',
                      { command: cmdLabel }
                    )
                  : (item.account.accountHome ??
                    (item.enabled
                      ? t('profiles.accountReady', 'Ready via {{command}}', { command: cmdLabel })
                      : t('profiles.accountDisabledDetail', 'Disabled in Agents settings')))
              : null

          const detail = (
            <div className="space-y-0.5">
              {statusDetail ? (
                <div className="truncate text-xs text-muted-foreground">{statusDetail}</div>
              ) : null}
              {errorText ? (
                <div className="text-xs text-destructive [overflow-wrap:anywhere]">{errorText}</div>
              ) : null}
            </div>
          )

          const summary = item.rateLimits ? (
            <AccountUsageSummary limits={item.rateLimits} refreshing={item.isFetching} />
          ) : item.isFetching ? (
            <AccountUsageReading />
          ) : !item.enabled ? (
            <span className="text-xs text-muted-foreground">
              {t('profiles.disabledBadge', 'Disabled')}
            </span>
          ) : item.account.status === 'signed-out' ? (
            <span className="text-xs text-muted-foreground">
              {t('profiles.statusSignedOut', 'Signed out')}
            </span>
          ) : item.account.status === 'error' ? (
            <span className="text-xs text-destructive">
              {t('profiles.statusError', 'Connect error')}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">
              {t('profiles.statusConnected', 'Connected')}
            </span>
          )

          return (
            <AccountCard
              key={item.profileId}
              title={item.name}
              label={[item.name, cmdLabel !== item.name && cmdLabel, identity]
                .filter(Boolean)
                .join(' · ')}
              tags={
                <>
                  {cmdLabel !== item.name && (
                    <AccountCardTag tone="runtime">{cmdLabel}</AccountCardTag>
                  )}
                  {item.account.plan ? (
                    <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                      {item.account.plan}
                    </Badge>
                  ) : null}
                  {!item.enabled ? (
                    <AccountCardTag tone="attention">
                      {t('profiles.disabledBadge', 'Disabled')}
                    </AccountCardTag>
                  ) : null}
                </>
              }
              detail={detail}
              info={item.rateLimits ? <AccountUsageDetails limits={item.rateLimits} /> : undefined}
              usage={
                <>
                  {item.enabled && onRefreshOne ? (
                    <AccountRowActionButton
                      icon={<RefreshCw className="size-3.5" />}
                      label={t('profiles.refreshAccount', 'Refresh instance usage')}
                      pending={item.isFetching}
                      onClick={(event) => {
                        event.stopPropagation()
                        void onRefreshOne(item.profileId)
                      }}
                    />
                  ) : null}
                  {summary}
                </>
              }
            />
          )
        })}
      </div>
    </div>
  )
}

function ProfileCategory({ agent }: { agent: TuiAgent }) {
  const label = formatAgentTypeLabel(agent)
  const profiles = useNamedProfileAccountsSlot(agent, label)
  return (
    <AccountProvider
      id={`accounts-${agent}`}
      name={label}
      count={profiles.count}
      matchedCount={profiles.matched}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent={agent} size={16} />
          {label}
        </span>
      }
    >
      {profiles.rows}
    </AccountProvider>
  )
}

export function ProfileCategories({ agents }: { agents: readonly TuiAgent[] }) {
  return (
    <>
      {agents.map((agent) => (
        <ProfileCategory key={agent} agent={agent} />
      ))}
    </>
  )
}
