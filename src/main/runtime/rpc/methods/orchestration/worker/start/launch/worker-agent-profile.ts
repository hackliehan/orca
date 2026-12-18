import { isTuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  localProfileDirectory,
  namedAgentProfileStore,
  preflightLocalProfile
} from '../../../../../../../agent-launch/named-agent-profile-store'
import {
  decideAgentLaunchMode,
  resolveAgentLaunchModeOnHost
} from '../../../../../../../agent-launch/agent-launch-mode'
import { WORKER_START_VOCABULARY } from '../../../structured-workers/orchestration-worker-start-mode'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'

function unavailable(): never {
  throw new OrchestrationError(
    'agent_unconfigured',
    'Select an enabled local agent instance by its unique name or profile:<id>.'
  )
}

export async function resolveWorkerProfile(selector: string | undefined, owner: boolean) {
  if (!selector || isTuiAgent(selector)) {
    return
  }
  const explicit = selector.startsWith('profile:')
  if (!owner || process.platform !== 'darwin') {
    if (explicit) {
      unavailable()
    }
    return
  }
  const key = explicit ? selector.slice(8) : selector
  const items = (await namedAgentProfileStore(await localProfileDirectory()).read()).list
  const matches = items.filter(
    (row) => row.name === key || (explicit && row.binding.profileId === key)
  )
  if (!matches.length && !explicit) {
    return
  }
  const row = matches[0]
  if (matches.length !== 1 || !row?.enabled) {
    unavailable()
  }
  const plan = await preflightLocalProfile(row.binding, row.baseAgent)
  return {
    binding: row.binding,
    agent: row.baseAgent,
    chat: plan.preferences ? plan.preferences.opensAs === 'chat' : row.baseAgent === 'codex'
  }
}

export async function profileWorkerMode(
  runtime: OrcaRuntimeService,
  profile: NonNullable<Awaited<ReturnType<typeof resolveWorkerProfile>>>,
  place: { repoSelector: string } | { worktreeId: string },
  repo: string,
  requestedSurface?: 'chat' | 'terminal'
) {
  const { executionContext } = await runtime.detectProjectLaunchContext(repo, profile.agent)
  if (
    executionContext.kind !== 'host' ||
    executionContext.projectRuntime.status !== 'resolved' ||
    executionContext.projectRuntime.runtime.kind === 'wsl'
  ) {
    unavailable()
  }
  const surface = requestedSurface ?? (profile.chat ? 'chat' : 'terminal')
  const mode = decideAgentLaunchMode({
    placement: { agent: profile.agent },
    settings: {},
    surface,
    vocabulary: WORKER_START_VOCABULARY
  })
  return resolveAgentLaunchModeOnHost(
    runtime,
    mode,
    place,
    profile.agent,
    WORKER_START_VOCABULARY,
    { phase: 'before-effects', namedAgentWrapper: surface === 'chat' }
  )
}
