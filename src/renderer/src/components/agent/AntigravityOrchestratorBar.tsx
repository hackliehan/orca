import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { AntigravityOrchestratorPreset } from '../../../../shared/agent-session/options/catalog-providers/antigravity-orchestrator-presets'

export function AntigravityOrchestratorBar({
  presets,
  activePreset,
  disabled,
  onSelectPreset
}: {
  presets: readonly AntigravityOrchestratorPreset[]
  activePreset: AntigravityOrchestratorPreset
  disabled?: boolean
  onSelectPreset: (modelId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div data-antigravity-orchestrator-bar="" className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="shrink-0 text-xs text-muted-foreground">
          {t('agentPicker.orchestratorPlanner', 'Planner')}
        </span>
        <div
          role="group"
          aria-label={t('agentPicker.orchestratorPlanner', 'Planner')}
          className="flex min-w-0 flex-wrap items-center justify-end gap-1"
        >
          {presets.map((preset) => {
            const active = preset.id === activePreset.id
            return (
              <Button
                key={preset.id}
                type="button"
                variant={active ? 'secondary' : 'ghost'}
                size="xs"
                disabled={disabled}
                aria-pressed={active}
                data-current={active ? 'true' : undefined}
                data-orchestrator-preset={preset.id}
                onClick={() => {
                  if (!active) {
                    onSelectPreset(preset.id)
                  }
                }}
              >
                {preset.presetLabel}
              </Button>
            )
          })}
        </div>
      </div>
      <p className="text-2xs leading-snug text-muted-foreground">
        {t(
          'agentPicker.orchestratorAcpPresetNote',
          'ACP uses server presets; custom Executor & effort require agy CLI.'
        )}
      </p>
    </div>
  )
}
