import { independentAgentModelCatalog } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { AgentModelCatalogServiceDeps } from './agent-model-catalog-service-contract'
import type { AgentModelCatalogReadRecords } from './agent-model-catalog-running-account'
import type { AgentModelCatalogReadParams } from './agent-model-catalog-service-contract'
import type { AgentModelCatalogResolvedProbe } from './agent-model-catalog-discovery'
import {
  agentModelCatalogScopeFingerprint,
  recordCatalogKey
} from './agent-model-catalog-fingerprint'
import { newChatCatalogKey } from './agent-model-catalog-prewarm'
import { catalogFolder, sessionWorkspacePath } from './agent-model-catalog-workspace'

export async function resolveAgentModelCatalogAccount(
  deps: AgentModelCatalogServiceDeps,
  launch: AgentModelCatalogLaunch,
  current: () => boolean
) {
  const { agent, records } = launch
  const { record, scoped } = records
  const workspacePath =
    launch.inSessionWorkspace ||
    (record &&
      launch.workspacePath === undefined &&
      !launch.legacy &&
      (independentAgentModelCatalog(agent) || deps.agentReadsProjectModelConfig?.(agent) === true))
      ? record
        ? await sessionWorkspacePath(deps, record)
        : null
      : launch.workspacePath
  if (!current()) {
    return null
  }
  const folder = await catalogFolder(deps, agent, workspacePath, scoped)
  if (!current()) {
    return null
  }
  const account = scoped
    ? recordCatalogKey(scoped, folder)
    : await newChatCatalogKey(deps, agent, folder)
  if (!current() || !account) {
    return null
  }
  const base =
    !scoped && launch.profileBinding
      ? agentModelCatalogScopeFingerprint(
          account.fingerprint,
          launch.profileBinding.profileId,
          launch.profileBinding.bindingRevision
        )
      : account.fingerprint
  return {
    record,
    scoped,
    workspacePath,
    folder,
    base,
    probeHome: account.accountHome
  }
}

// A display read can reuse a matching list after its verification TTL. Launch checks still
// require fresh evidence, and a relist or a changed invocation always takes the probe path.
export function canUseInstanceModels(
  deps: AgentModelCatalogServiceDeps,
  launch: AgentModelCatalogLaunch,
  fingerprint: string,
  resolved?: AgentModelCatalogResolvedProbe
): boolean {
  // A bundled menu is display-only. Explicit relists and verified reads bypass this check.
  if (launch.profileBinding && resolved?.local?.builtIn && resolved.local.models?.length) {
    return true
  }
  const record = launch.records.scoped
  if (
    !(launch.profileBinding || record?.agentProfile || record?.codexProfile) ||
    !resolved ||
    deps.store.failure(fingerprint)?.unavailable
  ) {
    return false
  }
  const entry = deps.store.observation(fingerprint)
  if (!entry) {
    return !!launch.profileBinding && !!resolved.local?.models?.length
  }
  return (
    !entry.unavailable &&
    entry.models.length > 0 &&
    entry.discovered?.complete !== false &&
    (entry.inputStamp === resolved.inputStamp ||
      (!entry.inputStamp && !!resolved.local?.models?.length))
  )
}

/** What a refresh resolves, captured when it starts; no reader's session, deadline or callback. */
export type AgentModelCatalogLaunch = {
  agent: string
  records: AgentModelCatalogReadRecords
  workspacePath?: string | null
  inSessionWorkspace?: true
  legacy?: boolean
  profileBinding?: AgentModelCatalogReadParams['profileBinding']
  verifiedOnly?: boolean
  passive: boolean
  bindingKey: string
  identity: string
}
