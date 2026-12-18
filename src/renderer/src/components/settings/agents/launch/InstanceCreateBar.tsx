import { AgentLaunchChoiceEditor } from '@/components/agent/launch-settings/AgentLaunchChoiceEditor'
import { AgentOpensAsControl } from '@/components/agent/launch-settings/AgentChatChoiceControls'
import { AgentDefaultEnvInput } from '@/components/agent/launch-settings/AgentLaunchDefaultsEditor'
import type { AgentPermissionChoiceRow } from '@/components/agent/launch-settings/agent-permission-choice-row'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { localDesktop } from '@/components/agent/use-named-codex-profiles'
import { wrapperPrefixForAgent } from '../../../../../../shared/agent-launch/contracts/named-agent-profile'
import type { AgentChoicePatch } from '../../../../../../shared/agent-launch/choices/agent-launch-choices'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { InstancePreferences } from '../../../../../../shared/rpc-contract/agent-launch/agent-launch-settings-params'

export function applyChoicePatch(
  prefs: InstancePreferences,
  patch: AgentChoicePatch | undefined,
  userArgs: string
): InstancePreferences {
  const permission = patch?.permissionMode
  return {
    ...prefs,
    model: patch?.model === undefined ? prefs.model : (patch.model ?? undefined),
    effort:
      patch?.options && 'effort' in patch.options
        ? (patch.options.effort ?? undefined)
        : prefs.effort,
    permission: permission ?? prefs.permission,
    args: userArgs.trim() || undefined
  }
}

export type WrapperCandidate = {
  name: string
  status: 'registered' | 'conflict' | 'unavailable' | 'available'
  executablePath?: string
}

export function instancePermission(
  base: AgentPermissionChoiceRow | undefined,
  permission: InstancePreferences['permission'],
  onSelect: AgentPermissionChoiceRow['onSelect']
): AgentPermissionChoiceRow | undefined {
  if (!base) {
    return undefined
  }
  return {
    ...base,
    source: permission === 'default' || permission === undefined ? 'all' : 'agent',
    choice: permission === 'default' || permission === undefined ? base.defaultChoice : permission,
    argsSetPermission: false,
    onSelect
  }
}

export function instanceChoices(prefs: InstancePreferences) {
  return {
    ...(prefs.model ? { model: prefs.model } : {}),
    ...(prefs.effort ? { options: { effort: prefs.effort } } : {})
  }
}

export function InstanceCreateDialog({
  supportsChat,
  label,
  basePermission,
  failure,
  agent,
  defaultCmd,
  busy,
  initial,
  onCreate,
  onCancel
}: {
  supportsChat?: boolean
  label: string
  basePermission?: AgentPermissionChoiceRow
  failure: string
  agent: TuiAgent
  defaultCmd: string
  busy: boolean
  initial?: { command?: string; preferences?: InstancePreferences }
  onCreate: (input: { name: string; command: string; preferences: InstancePreferences }) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const nameId = useId()
  const cmdId = useId()
  const [prefs, setPrefs] = useState<InstancePreferences>(
    () =>
      initial?.preferences ?? {
        opensAs: supportsChat ? 'chat' : 'terminal',
        permission: 'default'
      }
  )
  const [envValid, setEnvValid] = useState(true)
  const [name, setName] = useState('')
  const [command, setCommand] = useState(initial?.command ?? defaultCmd)
  const [candidates, setCandidates] = useState<WrapperCandidate[]>([])

  useEffect(() => {
    let active = true
    const prefix = wrapperPrefixForAgent(agent)
    void callRuntimeRpc<WrapperCandidate[]>(localDesktop, 'settings.previewAgentProfiles')
      .then((found) => {
        if (active) {
          setCandidates(found.filter((c) => c.name.startsWith(`${prefix}-`)))
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [agent])

  const trimmedName = name.trim()
  const trimmedCommand = command.trim()

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          onCancel()
        }
      }}
    >
      <DialogContent size="form" scrollable busy={busy} showCloseButton className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center">
            <AgentIcon agent={agent} size={18} />
            {t('profiles.create', 'New agent')} · {label}
          </DialogTitle>
          <DialogDescription>
            {t(
              'profiles.trust',
              'Only save trusted commands. Launching runs the executable with your permissions.'
            )}
          </DialogDescription>
        </DialogHeader>
        <fieldset data-instance-create-form disabled={busy} className="grid min-w-0 gap-4">
          {candidates.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-2xs text-muted-foreground">
                {t('profiles.discoveredWrappers', 'Local scripts:')}
              </span>
              {candidates.map((c) => (
                <Button
                  key={c.name}
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!c.executablePath}
                  className="h-6"
                  onClick={() => {
                    if (!c.executablePath) {
                      return
                    }
                    setName(c.name)
                    setCommand(c.executablePath)
                  }}
                >
                  {c.name}
                  {c.status === 'registered'
                    ? ` (${t('profiles.registeredStatus', 'added')})`
                    : c.status === 'conflict'
                      ? ` (${t('profiles.conflictStatus', 'name taken')})`
                      : c.status === 'unavailable'
                        ? ` (${t('profiles.unavailableStatus', 'unavailable')})`
                        : ''}
                </Button>
              ))}
            </div>
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor={nameId} className="text-xs text-muted-foreground">
                {t('profiles.name', 'Instance name')}
              </label>
              <Input
                id={nameId}
                required
                maxLength={100}
                value={name}
                placeholder={t('profiles.wrapperExample', '{{prefix}}-us', {
                  prefix: wrapperPrefixForAgent(agent)
                })}
                onChange={(event) => setName(event.target.value)}
                className="h-7"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor={cmdId} className="text-xs text-muted-foreground">
                {t('profiles.command', 'Command or absolute path')}
              </label>
              <Input
                id={cmdId}
                required
                value={command}
                onChange={(event) => setCommand(event.target.value)}
                spellCheck={false}
                variant="code"
                className="h-7"
              />
            </div>
          </div>
          <div className="space-y-3 border-t border-border pt-3">
            {supportsChat && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  {t('settings.agents.defaultOpensAs', 'Open {{value0}} as', {
                    value0: trimmedName || label
                  })}
                </span>
                <AgentOpensAsControl
                  label={trimmedName || label}
                  opensAs={{
                    value: prefs.opensAs === 'chat' ? 'chat' : 'cli',
                    cliMissing: false,
                    onChange: (next) =>
                      setPrefs((prev) => ({
                        ...prev,
                        opensAs: next === 'chat' ? 'chat' : 'terminal'
                      }))
                  }}
                />
              </div>
            )}
            <AgentLaunchChoiceEditor
              catalogTarget={null}
              agent={agent}
              label={trimmedName || label}
              choices={instanceChoices(prefs)}
              userArgs={prefs.args ?? ''}
              permission={instancePermission(basePermission, prefs.permission, (permission) =>
                setPrefs((prev) => ({ ...prev, permission }))
              )}
              save={async (patch, args) => setPrefs((prev) => applyChoicePatch(prev, patch, args))}
            />
            <AgentDefaultEnvInput
              defaultEnv={{}}
              envOverride={prefs.env ?? {}}
              onValidityChange={setEnvValid}
              onSaveEnv={(env) =>
                setPrefs((prev) => ({ ...prev, env: Object.keys(env).length ? env : undefined }))
              }
            />
          </div>
          {failure && (
            <div role="alert" className="text-xs text-destructive">
              {failure}
            </div>
          )}
          <DialogFooter>
            <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
              {t('profiles.cancel', 'Cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!trimmedName || !trimmedCommand || !envValid || busy}
              onClick={() =>
                onCreate({ name: trimmedName, command: trimmedCommand, preferences: prefs })
              }
            >
              {t('profiles.add', 'Add')}
            </Button>
          </DialogFooter>
        </fieldset>
      </DialogContent>
    </Dialog>
  )
}
