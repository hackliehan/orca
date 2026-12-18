import { useRef, useState } from 'react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { ExternalLink, Plus } from 'lucide-react'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  getCachedLocalProfilesCatalog,
  publishProfilesChanged,
  ensureLocalProfilesCatalog,
  localDesktop,
  profileFailure,
  type CodexProfile
} from '@/components/agent/use-named-codex-profiles'
import { AgentLaunchChoiceEditor } from '@/components/agent/launch-settings/AgentLaunchChoiceEditor'
import type { InstancePreferences } from '../../../../../../shared/rpc-contract/agent-launch/agent-launch-settings-params'
import { AgentCatalogRow, type AgentCatalogRowViewProps } from './AgentCatalogRow'
import {
  applyChoicePatch,
  InstanceCreateDialog,
  instancePermission,
  instanceChoices
} from './InstanceCreateBar'

export function NamedCodexSettings({
  row,
  profiles
}: {
  row: AgentCatalogRowViewProps
  profiles: CodexProfile[]
}): React.JSX.Element {
  const t = useTranslate()
  const [createDraft, setCreateDraft] = useState<{
    command?: string
    preferences?: InstancePreferences
  } | null>(null)
  const [expandedById, setExpandedById] = useState<Record<string, boolean>>({})
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [removeTarget, setRemoveTarget] = useState<CodexProfile>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const profilesRef = useRef(profiles)
  profilesRef.current = profiles
  const queueRef = useRef(Promise.resolve())

  function run(action: () => Promise<void>): Promise<void> {
    const task = queueRef.current.then(async () => {
      setBusy(true)
      setFailure('')
      try {
        await action()
      } catch (error) {
        setFailure(profileFailure(error))
        throw error
      } finally {
        setBusy(false)
      }
    })
    queueRef.current = task.catch(() => {})
    return task
  }

  function mutate(input: Record<string, unknown>, onSuccess?: () => void): Promise<void> {
    return run(async () => {
      await callRuntimeRpc(localDesktop, 'settings.mutateAgentProfiles', input)
      publishProfilesChanged()
      onSuccess?.()
    })
  }

  function basePreferences(profile: CodexProfile): InstancePreferences {
    return {
      opensAs: profile.supportsChat ? (profile.preferences?.opensAs ?? 'chat') : 'terminal',
      permission: 'default',
      ...profile.preferences
    }
  }

  function saveProfile(
    profile: CodexProfile,
    patch: (
      latest: CodexProfile,
      prefs: InstancePreferences
    ) => { command?: string; preferences?: InstancePreferences } = () => ({})
  ): Promise<void> {
    return run(async () => {
      const latest =
        profilesRef.current.find((item) => item.binding.profileId === profile.binding.profileId) ??
        profile
      const prefs = basePreferences(latest)
      const next = patch(latest, prefs)
      await callRuntimeRpc(localDesktop, 'settings.mutateAgentProfiles', {
        type: 'save',
        binding: latest.binding,
        agent: latest.baseAgent,
        name: latest.name,
        command: next.command ?? latest.command,
        preferences: next.preferences ?? prefs
      })
      publishProfilesChanged()
      profilesRef.current = (await ensureLocalProfilesCatalog()).profiles
    })
  }

  function commitRename(profile: CodexProfile): void {
    const trimmed = renameDraft.trim()
    setRenamingId(null)
    if (!trimmed || trimmed === profile.name) {
      return
    }
    void mutate({ type: 'rename', binding: profile.binding, name: trimmed })
  }

  const openCreate = (initial?: { command?: string; preferences?: InstancePreferences }): void => {
    setFailure('')
    setRemoveTarget(undefined)
    setCreateDraft(initial ?? {})
  }

  const addLabel = t('profiles.create', 'New agent')

  return (
    <div data-instance-category={row.agentId}>
      <div className="flex items-center gap-2 py-2">
        <AgentIcon agent={row.agentId} size={16} />
        <h3 className="flex-1 text-sm font-medium">{row.label}</h3>
        {row.cliUpdate}
        {row.homepageUrl ? (
          <a
            href={row.homepageUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={openAppHttpLinkFromAnchor}
            aria-label={t('auto.components.settings.AgentsPane.fe4d630c94', 'Docs')}
            title={t('auto.components.settings.AgentsPane.fe4d630c94', 'Docs')}
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ExternalLink className="size-3.5" />
          </a>
        ) : null}
        <span className="text-xs tabular-nums text-muted-foreground">{profiles.length}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={busy}
          aria-label={addLabel}
          title={addLabel}
          onClick={() => openCreate()}
        >
          <Plus className="size-3.5" />
        </Button>
      </div>
      {(createDraft !== null || profiles.length > 0 || failure) && (
        <div className="ml-4 border-l border-border/50 pl-3">
          {failure && !createDraft && (
            <div role="alert" className="py-1.5 text-xs text-destructive">
              {failure}
            </div>
          )}
          {createDraft !== null && (
            <InstanceCreateDialog
              supportsChat={getCachedLocalProfilesCatalog().chatAgents?.includes(row.agentId)}
              label={row.label}
              basePermission={row.permissionChoice}
              failure={failure}
              agent={row.agentId}
              defaultCmd={row.defaultCmd}
              busy={busy}
              initial={createDraft}
              onCancel={() => {
                setCreateDraft(null)
                setFailure('')
              }}
              onCreate={({ name, command, preferences }) =>
                void mutate(
                  {
                    type: 'save',
                    agent: row.agentId,
                    name,
                    command,
                    preferences
                  },
                  () => setCreateDraft(null)
                ).catch(() => {})
              }
            />
          )}
          {profiles.map((p) => {
            const prefs = basePreferences(p)
            const permission = instancePermission(
              row.permissionChoice,
              prefs.permission,
              (choice) => {
                void saveProfile(p, (_latest, current) => ({
                  preferences: { ...current, permission: choice }
                }))
              }
            )
            const renaming = renamingId === p.binding.profileId
            return (
              <div
                key={p.binding.profileId}
                data-settings-row
                className="border-t border-border/40"
              >
                <AgentCatalogRow
                  agentId={p.baseAgent}
                  label={p.name}
                  homepageUrl={row.homepageUrl}
                  sessionSourceHome={row.sessionSourceHome}
                  defaultCmd={p.command}
                  defaultArgs=""
                  defaultEnv={{}}
                  isDetected={true}
                  isEnabled={p.enabled}
                  cmdOverride={undefined}
                  argsOverride={prefs.args ?? ''}
                  envOverride={prefs.env ?? {}}
                  permissionChoice={permission}
                  opensAs={
                    p.supportsChat
                      ? {
                          value: prefs.opensAs === 'terminal' ? 'cli' : 'chat',
                          cliMissing: false,
                          onChange: (next) =>
                            void saveProfile(p, (_latest, current) => ({
                              preferences: {
                                ...current,
                                opensAs: next === 'chat' ? 'chat' : 'terminal'
                              }
                            }))
                        }
                      : undefined
                  }
                  reserveOpensAsSlot={row.reserveOpensAsSlot}
                  launchChoiceEditor={(permissionControlRef) => (
                    <AgentLaunchChoiceEditor
                      permissionControlRef={permissionControlRef}
                      showArguments={true}
                      catalogTarget={p.supportsChat ? localDesktop : null}
                      profileBinding={p.binding}
                      agent={p.baseAgent}
                      label={p.name}
                      choices={instanceChoices(prefs)}
                      userArgs={prefs.args ?? ''}
                      permission={permission}
                      save={(patch, userArgs) =>
                        saveProfile(p, (_latest, current) => ({
                          preferences: applyChoicePatch(current, patch, userArgs)
                        }))
                      }
                    />
                  )}
                  onSetEnabled={(enabled) =>
                    void mutate({ type: 'enable', binding: p.binding, enabled })
                  }
                  onSaveOverride={async (value) => {
                    if (value.trim()) {
                      await saveProfile(p, () => ({ command: value.trim() }))
                    }
                  }}
                  onSaveArgs={(value) =>
                    saveProfile(p, (_latest, current) => ({
                      preferences: { ...current, args: value.trim() || undefined }
                    }))
                  }
                  onSaveEnv={(value) =>
                    saveProfile(p, (_latest, current) => ({
                      preferences: {
                        ...current,
                        env: Object.keys(value).length ? value : undefined
                      }
                    }))
                  }
                  expanded={expandedById[p.binding.profileId] ?? false}
                  onExpandedChange={(open) =>
                    setExpandedById((cur) => ({ ...cur, [p.binding.profileId]: open }))
                  }
                  headerLabel={
                    renaming ? (
                      <Input
                        autoFocus
                        aria-label={t('profiles.name', 'Instance name')}
                        value={renameDraft}
                        onChange={(event) => setRenameDraft(event.target.value)}
                        onBlur={() => commitRename(p)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            commitRename(p)
                          } else if (event.key === 'Escape') {
                            setRenamingId(null)
                          }
                        }}
                        className="h-6 max-w-48 px-1.5 text-sm"
                      />
                    ) : undefined
                  }
                  extraMenuItems={
                    <>
                      <DropdownMenuItem
                        disabled={busy}
                        onSelect={() => {
                          setRenamingId(p.binding.profileId)
                          setRenameDraft(p.name)
                        }}
                      >
                        {t('profiles.rename', 'Rename')}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={busy}
                        onSelect={() => openCreate({ command: p.command, preferences: prefs })}
                      >
                        {t('profiles.copy', 'Duplicate')}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={busy || !p.enabled}
                        onSelect={() =>
                          void run(async () => {
                            await callRuntimeRpc(
                              localDesktop,
                              'settings.verifyAgentProfile',
                              p.binding
                            )
                            toast.success(
                              t(
                                'profiles.checked',
                                'The executable matches the saved digest. Account and proxy were not tested.'
                              )
                            )
                          })
                        }
                      >
                        {t('profiles.verify', 'Check script')}
                      </DropdownMenuItem>
                      <DropdownMenuItem disabled={busy} onSelect={() => setRemoveTarget(p)}>
                        {t('profiles.remove', 'Remove')}
                      </DropdownMenuItem>
                    </>
                  }
                  statusNotice={
                    p.digestChanged || removeTarget === p ? (
                      <div className="space-y-1.5 pt-1 @sm/agent-row:pl-10">
                        {p.digestChanged && (
                          <div className="flex flex-wrap items-center gap-2 text-xs text-status-warning-text">
                            <span>
                              {t(
                                'profiles.scriptChangedRow',
                                'Script changed — re-trust to launch.'
                              )}
                            </span>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void saveProfile(p)}
                            >
                              {t('profiles.retrust', 'Re-trust')}
                            </Button>
                          </div>
                        )}
                        {removeTarget === p && (
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={busy}
                              onClick={() => setRemoveTarget(undefined)}
                            >
                              {t('profiles.cancel', 'Cancel')}
                            </Button>
                            <Button
                              type="button"
                              variant="destructive"
                              size="xs"
                              disabled={busy}
                              onClick={() =>
                                void mutate({ type: 'remove', binding: p.binding }, () =>
                                  setRemoveTarget(undefined)
                                )
                              }
                            >
                              {t('profiles.confirmRemove', 'Remove instance')}
                            </Button>
                          </div>
                        )}
                      </div>
                    ) : undefined
                  }
                />
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
