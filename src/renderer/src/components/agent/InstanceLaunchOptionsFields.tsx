import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { parseAntigravityLevelModelId } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { collapseAntigravityOrchestratorRows } from '../../../../shared/agent-session/options/catalog-providers/antigravity-orchestrator-presets'
import { AntigravityOrchestratorBar } from './AntigravityOrchestratorBar'
import type { CodexProfile } from './use-named-codex-profiles'
import { useNamedProfileModelCatalog } from './use-named-profile-model-catalog'

export type InstanceLaunchOptionPick = {
  surface: 'chat' | 'terminal'
  model?: string
  effort?: string
}

const DEFAULT_MODEL_VALUE = '__instance_default__'

export function resolveInstanceDefaultSurface(profile: CodexProfile): 'chat' | 'terminal' {
  return profile.supportsChat && (profile.preferences?.opensAs ?? 'chat') === 'chat'
    ? 'chat'
    : 'terminal'
}

export function buildInstanceLaunchSessionOptions(
  pick: Pick<InstanceLaunchOptionPick, 'model' | 'effort'>
): Record<string, string> | undefined {
  const options: Record<string, string> = {}
  if (pick.model) {
    options.model = pick.model
  }
  if (pick.effort) {
    options.effort = pick.effort
  }
  return Object.keys(options).length > 0 ? options : undefined
}

export function InstanceLaunchOptionsFields({
  profile,
  worktreeId,
  value,
  disabled,
  showSurfaceToggle = true,
  onChange
}: {
  profile: CodexProfile
  worktreeId?: string
  value: InstanceLaunchOptionPick
  disabled?: boolean
  showSurfaceToggle?: boolean
  onChange: (next: InstanceLaunchOptionPick) => void
}) {
  const t = useTranslate()
  const { catalog, loading, refresh, failed } = useNamedProfileModelCatalog(
    profile,
    worktreeId,
    Boolean(profile.enabled && profile.supportsChat)
  )
  const rawModels = catalog && catalog.origin !== 'unknown' ? catalog.models : []
  const configured = profile.preferences?.model || catalog?.instanceDefault?.model
  const leveled =
    profile.baseAgent === 'antigravity' && configured
      ? parseAntigravityLevelModelId(configured)
      : null
  const family =
    profile.baseAgent === 'antigravity' ? configured?.match(/^(.+) \(([^()]+)\)$/) : null
  const exact = rawModels.find((m) => m.id === configured || m.label === configured)
  const inherited =
    exact ??
    rawModels.find(
      (m) => m.id === leveled?.family || m.label === family?.[1] || m.id === family?.[1]
    )
  const level = leveled?.level ?? family?.[2]
  const configuredLevel =
    !exact && level
      ? inherited?.efforts.find((e) =>
          [e.value, e.label].some((v) => v.toLowerCase() === level.toLowerCase())
        )
      : undefined
  const defaultModel = configured ? inherited : rawModels.find((m) => m.isDefault)
  const effectiveModelId = value.model ?? defaultModel?.id
  const collapsed = collapseAntigravityOrchestratorRows(
    profile.baseAgent,
    rawModels,
    effectiveModelId
  )
  const selectedRawModel = rawModels.find((m) => m.id === effectiveModelId)
  const activePreset =
    collapsed.activePreset ??
    (effectiveModelId ? (collapsed.presets.find((p) => p.id === effectiveModelId) ?? null) : null)
  const orchestratorSelected = Boolean(collapsed.presets.length >= 2 && activePreset)
  const efforts = orchestratorSelected ? [] : (selectedRawModel?.efforts ?? [])
  const inheritedEffort =
    profile.preferences?.effort ||
    configuredLevel?.value ||
    (!profile.preferences?.model || profile.preferences.model === catalog?.instanceDefault?.model
      ? catalog?.instanceDefault?.effort
      : undefined)
  const activeEffort =
    value.effort ?? (!value.model ? inheritedEffort : undefined) ?? selectedRawModel?.defaultEffort
  const defaultLabel = defaultModel?.label || configured
  const defaultTitle = t('agentPicker.instanceDefaultModel', 'Instance default')
  const defaultDescription = defaultLabel
    ? [
        defaultLabel,
        !defaultModel?.efforts.length && !configured?.includes('(') ? inheritedEffort : undefined
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined
  const selectValue = value.model ?? DEFAULT_MODEL_VALUE
  const canToggleSurface = showSurfaceToggle && Boolean(profile.supportsChat)

  return (
    <div className="grid min-w-0 gap-2.5 rounded-md border border-border/60 bg-muted/20 p-2.5">
      {canToggleSurface ? (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t('agentPicker.openAs', 'Open as')}
          </span>
          <div className="inline-flex rounded-md border border-border/70 bg-background p-0.5">
            {(['chat', 'terminal'] as const).map((surface) => (
              <button
                key={surface}
                type="button"
                disabled={disabled}
                onClick={() => onChange({ ...value, surface })}
                className={cn(
                  'rounded-sm px-2 py-0.5 text-xs font-medium transition-colors',
                  value.surface === surface
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {surface === 'chat'
                  ? t('agentPicker.surfaceChat', 'Chat')
                  : t('agentPicker.surfaceTerminal', 'Terminal')}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {profile.supportsChat ? (
        <div className="grid min-w-0 gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {t('agentPicker.model', 'Model')}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled || loading}
              aria-label={t('agentPicker.refreshModels', 'Refresh models')}
              onClick={refresh}
            >
              <RefreshCw className={cn('size-3', loading && 'animate-spin')} />
            </Button>
          </div>
          <Select
            disabled={disabled || (loading && collapsed.rows.length === 0)}
            value={selectValue}
            onValueChange={(nextId) => {
              if (nextId === DEFAULT_MODEL_VALUE) {
                onChange({ surface: value.surface })
                return
              }
              const nextRaw = rawModels.find((m) => m.id === nextId)
              const nextEfforts = nextRaw?.efforts ?? []
              const nextEffort =
                nextEfforts.length > 0
                  ? (nextRaw?.defaultEffort ??
                    (value.effort && nextEfforts.some((e) => e.value === value.effort)
                      ? value.effort
                      : undefined))
                  : undefined
              onChange({
                surface: value.surface,
                model: nextId,
                ...(nextEffort ? { effort: nextEffort } : {})
              })
            }}
          >
            <SelectTrigger className="min-w-0 w-full" size="sm">
              <SelectValue>{!value.model ? defaultDescription : undefined}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT_MODEL_VALUE}>
                {defaultDescription
                  ? [defaultTitle, defaultDescription].join(' · ')
                  : loading && collapsed.rows.length === 0
                    ? t('agentPicker.loadingModels', 'Loading models…')
                    : defaultTitle}
              </SelectItem>
              {collapsed.rows.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.label}
                  {item.detail ? ` (${item.detail})` : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {catalog?.builtInModels ? (
            <span className="text-xs text-muted-foreground">
              {t('agentPicker.builtInModels', 'Built-in models. Refresh for this account’s list.')}
            </span>
          ) : null}
          {failed ? (
            <span role="status" className="text-xs text-muted-foreground">
              {t('agentPicker.instanceModelsFailed', 'Could not update models. Refresh to retry.')}
            </span>
          ) : null}
          {orchestratorSelected && activePreset ? (
            <AntigravityOrchestratorBar
              presets={collapsed.presets}
              activePreset={activePreset}
              disabled={disabled}
              onSelectPreset={(presetId) => onChange({ surface: value.surface, model: presetId })}
            />
          ) : efforts.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <span className="text-xs font-medium text-muted-foreground">
                {t('agentPicker.effort', 'Reasoning')}
              </span>
              <div className="inline-flex flex-wrap gap-1">
                {efforts.map((effort) => (
                  <button
                    key={effort.value}
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      onChange({
                        surface: value.surface,
                        ...(effectiveModelId ? { model: effectiveModelId } : {}),
                        effort: effort.value
                      })
                    }
                    className={cn(
                      'rounded-sm border px-2 py-0.5 text-xs font-medium transition-colors',
                      activeEffort === effort.value
                        ? 'border-foreground bg-foreground text-background'
                        : 'border-border/70 bg-background text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {effort.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
