/** Capability-gated surface routing; callers must inspect outcome.kind and receipt for fallback reasons.
 * Keep worktree.create's PTY/handle contract for older clients.
 * operationId adds durable at-most-once execution and recorded replay; unknown outcomes refuse, while stranded-surface recovery remains separate. */
import { runAgentLaunch } from './run-agent-launch'
import { agentLaunchFeatureRequirement } from '../../startup/agent-launch-feature-requirement'
import { AgentLaunchTabClosedError } from '../../../../../shared/agent-launch/contracts/agent-launch-tab-closed'
import { computeAgentLaunchFingerprint } from '../../../../../shared/agent-launch/contracts/agent-launch-operation'
import type { AgentLaunchResult } from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { agentSessionOperationKey } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import { trackTerminalSpawnDispatch } from '../../../../agent-launch/agent-launch-not-started'
import type { RpcContext } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import {
  namedLaunchContext,
  pluginAgentLaunchPolicy,
  type HostLaunchContext
} from './agent-launch-host-context'
import { admitAgentLaunchOperation, agentLaunchOperationCallerKey } from './agent-launch-replay'
import {
  AgentLaunchExecutionError,
  agentLaunchRefusalError,
  agentLaunchReplayAnswer,
  agentLaunchTabClosedAnswer,
  settleLaunchWhoseTabWasClosed,
  settleQuietly,
  withEarlyTab
} from './agent-launch-execution-outcome'
import {
  AgentLaunch,
  AgentLaunchNamedProfile,
  AgentLaunchReplay,
  type AgentLaunchParams
} from '../../../../../shared/rpc-contract/agent-launch/agent-launch-params'
import { prepareAgentHandoffCard } from './agent-launch-handoff-card'
import {
  agentLaunchFailureCode,
  launchFailureWithoutEffectsCode
} from './agent-launch-failure-code'
import { callerRendersLaunchedChat } from './agent-launch-caller-selection'
import {
  assertAgentLaunchTargetAuthorized,
  supportsAgentLaunch
} from './agent-launch-target-authorization'
import { resolveUnlaunchedIntent } from './agent-launch-intent-resolution'
import {
  publishEarlyTab,
  publishAgentLaunchTabEarly,
  type AgentLaunchView
} from './agent-launch-tab-publication'
import { legacyAgentLaunchCreateDedupeOptions } from '../../../workspaces/creation/worktree-create-idempotency'
import { activeAgentLaunchesFor } from './agent-launch-active'

/** Legacy unnamed launches retain the bounded create dedupe cache; named operations use durable admission. */
function runLegacyAgentLaunch(
  params: AgentLaunchParams,
  context: HostLaunchContext
): Promise<AgentLaunchResult> {
  // No early tab, as before: only a replay-safe launch shows its tab before its agent exists.
  const execute = async () =>
    runAgentLaunch(
      await resolveUnlaunchedIntent(params, context.runtime, null, {
        callerRendersStructured: callerRendersLaunchedChat(context, params.agent)
      }),
      context,
      {
        early: null,
        presentation: params.presentation
      }
    )
  if (params.target.kind === 'create-worktree' && params.target.create.clientMutationId) {
    const createTarget = params.target
    return context.runtime.dedupeWorktreeCreate(
      legacyAgentLaunchCreateDedupeOptions(
        { ...params, target: createTarget },
        context.pairedDeviceId
      ),
      execute
    )
  }
  return execute()
}

async function executeReplaySafeAgentLaunch(
  params: AgentLaunchParams & { operationId: string },
  context: HostLaunchContext,
  fingerprint: string
): Promise<AgentLaunchResult> {
  // Bound launches cannot publish a tab before admission and wrapper validation.
  const early = context.profileBinding ? null : await publishEarlyTab(params, context)
  let admission: Awaited<ReturnType<typeof admitAgentLaunchOperation>>
  try {
    admission = await admitAgentLaunchOperation(context, params, fingerprint, Date.now())
  } catch (error) {
    early?.finish()
    throw error
  }
  if (admission.decision !== 'execute') {
    // No effect runs on refusal; remove only this request's empty tab, never a pane that survived for replay.
    early?.finish(
      admission.decision === 'refuse' &&
        admission.refusal.code !== 'agent_session_operation_unknown'
        ? admission.refusal.code
        : undefined
    )
    if (admission.decision === 'refuse') {
      throw agentLaunchRefusalError(admission.refusal)
    }
    return admission.result
  }
  early?.executing()
  return withEarlyTab(early, () =>
    executeAdmittedAgentLaunch(params, context, admission, {
      early,
      presentation: params.presentation
    })
  )
}

async function executeAdmittedAgentLaunch(
  params: AgentLaunchParams & { operationId: string },
  context: HostLaunchContext,
  admission: Extract<
    Awaited<ReturnType<typeof admitAgentLaunchOperation>>,
    { decision: 'execute' }
  >,
  view: AgentLaunchView
): Promise<AgentLaunchResult> {
  let resolved: Awaited<ReturnType<typeof resolveUnlaunchedIntent>>
  try {
    resolved = await resolveUnlaunchedIntent(params, context.runtime, view.early, {
      profileBinding: context.profileBinding,
      callerRendersStructured: callerRendersLaunchedChat(context, params.agent)
    })
  } catch (error) {
    await settleQuietly(admission.fail(agentLaunchFailureCode(error), error))
    throw error
  }
  if (
    context.profileBinding &&
    params.surface === 'terminal' &&
    params.placement &&
    resolved.intent.target.kind === 'existing'
  ) {
    const target = resolved.intent.target
    const early = await publishAgentLaunchTabEarly(
      { ...params, target: { kind: 'existing', worktree: `id:${target.worktree}` } },
      context
    ).catch(() => null)
    if (early) {
      early.executing()
      return withEarlyTab(early, () =>
        runAdmittedLaunch(
          params,
          context,
          admission,
          { ...view, early },
          { ...resolved, intent: { ...resolved.intent, paneKey: early.paneKey } }
        )
      )
    }
  }
  return runAdmittedLaunch(params, context, admission, view, resolved)
}

async function runAdmittedLaunch(
  params: AgentLaunchParams & { operationId: string },
  context: HostLaunchContext,
  admission: Extract<
    Awaited<ReturnType<typeof admitAgentLaunchOperation>>,
    { decision: 'execute' }
  >,
  view: AgentLaunchView,
  resolved: Awaited<ReturnType<typeof resolveUnlaunchedIntent>>
): Promise<AgentLaunchResult> {
  const terminalSpawn = trackTerminalSpawnDispatch()
  const handedOff = prepareAgentHandoffCard(params, context)
  let result: AgentLaunchResult
  try {
    result = await runAgentLaunch(resolved, context, view, {
      attachOperationId: admission.attachOperationId,
      callerKey: admission.callerKey,
      terminalSpawn,
      recordSurface: (provisional) => void settleQuietly(admission.record(provisional))
    })
  } catch (error) {
    if (view.early?.closedByUser()) {
      await settleLaunchWhoseTabWasClosed(context, view.early, admission)
    }
    const failedWithoutEffects = launchFailureWithoutEffectsCode(
      error,
      resolved.intent.target.kind,
      terminalSpawn
    )
    if (failedWithoutEffects) {
      await settleQuietly(admission.fail(failedWithoutEffects, error))
    }
    throw new AgentLaunchExecutionError(error, failedWithoutEffects)
  }
  if (view.early?.closedByUser()) {
    // The user closed its tab after the spawn left: the agent stops, as any closed tab's does.
    await settleLaunchWhoseTabWasClosed(context, view.early, admission)
  }
  // Failed settlement leaves the provisional prompt unconfirmed (unknown for older callers), never not-delivered that invites duplication.
  await settleQuietly(admission.settle(result))
  return handedOff(result)
}

function runReplaySafeAgentLaunch(
  params: AgentLaunchParams & { operationId: string },
  context: HostLaunchContext
): Promise<AgentLaunchResult> {
  const callerKey = agentLaunchOperationCallerKey(context)
  const key = agentSessionOperationKey(callerKey, params.operationId)
  const { profileBinding } = context
  const fingerprint = computeAgentLaunchFingerprint({ ...params, profileBinding })
  const activeAgentLaunches = activeAgentLaunchesFor(context.runtime)
  const active = activeAgentLaunches.get(key)
  if (active) {
    if (active.fingerprint !== fingerprint) {
      return Promise.reject(new Error('agent_session_operation_conflict'))
    }
    return active.promise
  }

  let promise: Promise<AgentLaunchResult>
  promise = executeReplaySafeAgentLaunch(params, context, fingerprint).finally(() => {
    if (activeAgentLaunches.get(key)?.promise === promise) {
      activeAgentLaunches.delete(key)
    }
  })
  activeAgentLaunches.set(key, { fingerprint, promise })
  return promise
}

async function launchWithReplay(
  params: AgentLaunchParams & { operationId: string },
  context: HostLaunchContext
): Promise<AgentLaunchResult> {
  if (!supportsAgentLaunch(context)) {
    throw new Error('agent_launch_replay_unsupported')
  }
  assertAgentLaunchTargetAuthorized(params.target, context)
  try {
    return await runReplaySafeAgentLaunch(params, context)
  } catch (error) {
    throw agentLaunchReplayAnswer(error, context)
  }
}

export const AGENT_LAUNCH_METHODS = [
  defineLayoutWriteMethod({
    name: 'agent.launchNamedProfile',
    requires: ['accounts'],
    permission: 'workspace',
    share: 'not-shared',
    params: AgentLaunchNamedProfile,
    handler: async ({ profileBinding, ...params }, context): Promise<AgentLaunchResult> => {
      return launchWithReplay(params, {
        ...namedLaunchContext(context, profileBinding, params.surface),
        profilePlacement: params.placement
      })
    }
  }),
  defineLayoutWriteMethod({
    name: 'agent.launchReplay',
    requires: agentLaunchFeatureRequirement,
    permission: 'workspace',
    share: 'not-shared',
    params: AgentLaunchReplay,
    handler: launchWithReplay
  }),
  defineLayoutWriteMethod({
    name: 'agent.launch',
    requires: agentLaunchFeatureRequirement,
    permission: 'workspace',
    share: 'not-shared',
    params: AgentLaunch,
    handler: (params, context) =>
      launchAgentOnHost(params, context, pluginAgentLaunchPolicy(context))
  })
]

/** In-process schedules and RPC callers share admission, factories and prompt settlement. */
export async function launchAgentOnHost(
  { operationId, ...params }: AgentLaunchParams,
  context: RpcContext,
  policy?: HostLaunchContext['agentLaunchPolicy']
): Promise<AgentLaunchResult> {
  const host = { ...context, agentLaunchPolicy: policy }
  if (!supportsAgentLaunch(host)) {
    throw new Error('agent_launch_unsupported')
  }
  assertAgentLaunchTargetAuthorized(params.target, host)
  if (!operationId) {
    return runLegacyAgentLaunch(params, host)
  }
  return runReplaySafeAgentLaunch({ ...params, operationId }, host).catch((error: unknown) => {
    // Preserve the original error contract for callers of the optional-identity method.
    if (error instanceof AgentLaunchExecutionError) {
      throw error.cause instanceof AgentLaunchTabClosedError
        ? agentLaunchTabClosedAnswer(host)
        : error.cause
    }
    throw error
  })
}
