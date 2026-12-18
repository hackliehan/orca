import { useEffect, useRef, useState, type RefObject } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { DialogFooter } from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { profileFailure, type CodexProfile } from '../agent/use-named-codex-profiles'
import {
  buildInstanceLaunchSessionOptions,
  InstanceLaunchOptionsFields,
  resolveInstanceDefaultSurface,
  type InstanceLaunchOptionPick
} from '../agent/InstanceLaunchOptionsFields'
import { ContinuationContextSelect } from './ContinuationContextSelect'
import {
  buildHandoffText,
  chooseInitialProfile,
  submitProfileHandoff
} from './profile-handoff-delivery'
import { formatAgentTypeLabel } from '../../../../shared/agent-status/presentation/agent-type-label'
import { sameAgentProfileBinding } from '../../../../shared/agent-launch/contracts/named-agent-profile'
import {
  hasFullAgentSessionContext,
  type AgentSessionContinuationContextMode,
  type AgentSessionContinuationRequest
} from '../../../../shared/agent-session/conversation-context/agent-session-continuation'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'

export function ProfileHandoff({
  request,
  profiles,
  defaultProfileId,
  loading,
  disabled,
  triggerRef,
  onStarted,
  signal
}: {
  request: AgentSessionContinuationRequest
  profiles: CodexProfile[] | undefined
  defaultProfileId?: string | null
  loading?: boolean
  disabled: boolean
  triggerRef?: RefObject<HTMLDivElement | null>
  onStarted: () => void
  signal: () => AbortSignal | undefined
}) {
  const t = useTranslate()
  const hasFullContext = hasFullAgentSessionContext(request.source)
  const canStripMetadata = buildHandoffText(request, 'focused', false).trim().length > 0
  const [picked, setPicked] = useState<CodexProfile | undefined>(() =>
    chooseInitialProfile(
      profiles,
      defaultProfileId,
      request.source.sourceAgent,
      request.avoidSourceAgent
    )
  )
  const [contextMode, setContextMode] = useState<AgentSessionContinuationContextMode>('focused')
  const [includeMetadata, setIncludeMetadata] = useState(true)
  const [launchPick, setLaunchPick] = useState<InstanceLaunchOptionPick>(() => ({
    surface: picked ? resolveInstanceDefaultSurface(picked) : 'chat'
  }))
  const [text, setText] = useState(() => buildHandoffText(request, 'focused', true))
  const [edited, setEdited] = useState(false)
  const [busy, setBusy] = useState(false)
  const [showBusySpinner, setShowBusySpinner] = useState(false)
  const [error, setError] = useState('')
  const attempt = useRef<{ text: string; revision: string; operationId: string } | null>(null)

  const current =
    profiles?.find((row) => picked && sameAgentProfileBinding(row.binding, picked.binding)) ??
    (!picked
      ? chooseInitialProfile(
          profiles,
          defaultProfileId,
          request.source.sourceAgent,
          request.avoidSourceAgent
        )
      : undefined)
  const effectiveSurface = current
    ? current.supportsChat
      ? launchPick.surface
      : 'terminal'
    : 'chat'

  useEffect(() => {
    if (!busy) {
      setShowBusySpinner(false)
      return
    }
    const timer = window.setTimeout(() => setShowBusySpinner(true), 200)
    return () => window.clearTimeout(timer)
  }, [busy])

  const syncGeneratedText = (
    nextMode: AgentSessionContinuationContextMode,
    nextIncludeMetadata: boolean,
    force = false
  ) => {
    if (force || !edited) {
      setText(buildHandoffText(request, nextMode, nextIncludeMetadata))
      if (force) {
        setEdited(false)
      }
    }
  }

  const ready =
    !disabled && !loading && !busy && Boolean(current?.enabled) && text.trim().length > 0

  async function send() {
    const abort = signal()
    if (!ready || !current || !abort || abort.aborted) {
      return
    }
    const sessionOptions = buildInstanceLaunchSessionOptions(launchPick)
    const revision = JSON.stringify([current.binding, effectiveSurface, sessionOptions])
    if (attempt.current?.text !== text || attempt.current.revision !== revision) {
      attempt.current = {
        text,
        revision,
        operationId: createStructuredAgentSessionOperationId(createNonSecureContextUuid)
      }
    }
    setBusy(true)
    setError('')
    try {
      const outcome = await submitProfileHandoff({
        request,
        profile: current,
        surface: effectiveSurface,
        sessionOptions,
        text,
        operationId: attempt.current.operationId,
        abort
      })
      if (outcome === 'confirmed') {
        onStarted()
      } else if (outcome === 'unconfirmed') {
        setError(
          t(
            'profiles.unconfirmed',
            'Delivery unconfirmed. Check the new chat before sending again.'
          )
        )
      }
    } catch (cause) {
      if (!abort.aborted) {
        setError(profileFailure(cause))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="grid min-w-0 gap-1.5 outline-none" ref={triggerRef} tabIndex={-1}>
        <label className="text-[13px] font-medium">
          {t('components.agentSessionContinuation.agent', 'Agent')}
        </label>
        <Select
          disabled={busy || disabled || Boolean(loading)}
          value={current?.binding.profileId ?? ''}
          onValueChange={(id) => {
            const next = profiles?.find((row) => row.binding.profileId === id)
            setPicked(next)
            setLaunchPick({ surface: next ? resolveInstanceDefaultSurface(next) : 'chat' })
            setError('')
          }}
        >
          <SelectTrigger
            aria-label={t('profiles.destination', 'Local agent instance')}
            className="min-w-0 w-full"
            size="sm"
          >
            <SelectValue placeholder={t('profiles.choose', 'Choose a local agent instance')} />
          </SelectTrigger>
          <SelectContent>
            {profiles?.map((row) => (
              <SelectItem
                key={row.binding.profileId}
                value={row.binding.profileId}
                disabled={!row.enabled}
              >
                {formatAgentTypeLabel(row.baseAgent)} / {row.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!loading && (!profiles || profiles.length === 0) ? (
          <p className="text-xs text-muted-foreground">
            {request.avoidSourceAgent
              ? t(
                  'profiles.noOtherEligibleInstances',
                  'No other enabled agent instances are configured. Add another instance in Settings → Agents.'
                )
              : t(
                  'profiles.noEligibleInstances',
                  'No enabled agent instances are configured. Add an instance in Settings → Agents.'
                )}
          </p>
        ) : null}
        {picked && !current?.enabled ? (
          <DialogError>{t('profiles.invalid', 'Instance unavailable')}</DialogError>
        ) : null}
      </div>

      {current?.enabled ? (
        <InstanceLaunchOptionsFields
          profile={current}
          worktreeId={request.worktreeId}
          value={{ ...launchPick, surface: effectiveSurface }}
          disabled={busy || disabled}
          onChange={setLaunchPick}
        />
      ) : null}

      <ContinuationContextSelect
        controlsDisabled={busy || disabled || !includeMetadata}
        contextMode={includeMetadata ? contextMode : 'focused'}
        hasFullContext={hasFullContext && includeMetadata}
        onChange={(mode) => {
          setContextMode(mode)
          syncGeneratedText(mode, includeMetadata)
        }}
      />

      {hasFullContext || request.source.sourceWorkingDirectory || request.source.sourceLabel ? (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Checkbox
            checked={includeMetadata}
            disabled={busy || disabled || (includeMetadata && !canStripMetadata)}
            onCheckedChange={(checked) => {
              const next = checked === true
              setIncludeMetadata(next)
              syncGeneratedText(next ? contextMode : 'focused', next)
            }}
          />
          <span>
            {t(
              'profiles.includeTranscriptMetadata',
              'Include transcript path and working directory'
            )}
          </span>
        </label>
      ) : null}

      <div className="grid gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-muted-foreground">
            {t(
              'profiles.review',
              'Review the text sent to the new chat. Remove private details before sending.'
            )}
          </label>
          {edited ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => syncGeneratedText(contextMode, includeMetadata, true)}
              className="text-xs text-muted-foreground underline hover:text-foreground"
            >
              {t('profiles.resetReviewText', 'Reset')}
            </button>
          ) : null}
        </div>
        <Textarea
          className="h-40 resize-none font-mono text-xs"
          value={text}
          disabled={busy}
          onChange={(event) => {
            setEdited(true)
            setText(event.target.value)
          }}
        />
      </div>

      {error ? <DialogError>{error}</DialogError> : null}
      <DialogFooter>
        <DialogCancel>{t('components.native-chat.question.cancel', 'Cancel')}</DialogCancel>
        <Button size="sm" disabled={!ready} onClick={() => void send()}>
          {showBusySpinner ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {busy
            ? t('profiles.sending', 'Sending…')
            : effectiveSurface === 'terminal'
              ? t('profiles.sendToAgent', 'Send to new agent')
              : t('profiles.send', 'Send to new chat')}
        </Button>
      </DialogFooter>
    </>
  )
}
