import type { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type { runProcess } from '@orca/process-host'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { AgentProfileBinding } from '../../shared/agent-launch/contracts/named-agent-profile'
import type { NetworkProxySettings } from '../../shared/network/network-proxy'
import type { InstancePreferences } from '../../shared/rpc-contract/agent-launch/agent-launch-settings-params'
import type { spawnCodexAppServerConnection } from '../codex/app-server/codex-app-server-connection'
import type { initializeCodexAppServerConnection } from '../codex/app-server/codex-app-server-handshake'
import { resolveHiddenProbeCwdAsync } from '../lib/hidden-probe-cwd'
import type { fetchClaudeOAuthUsage } from '../rate-limits/providers/claude/claude-oauth-usage-request'
import type {
  CursorAuthReadResult,
  readCursorCliIdentity
} from '../rate-limits/providers/cursor/cursor-auth'
import type { fetchCursorRateLimits } from '../rate-limits/providers/cursor/cursor-fetcher'
import type { readGrokAuthSessionAsync } from '../rate-limits/providers/grok/grok-auth'
import type { fetchGrokRateLimits } from '../rate-limits/providers/grok/grok-fetcher'
import type { resolveProfileWrapperEnv } from './named-agent-profile-wrapper-env'
import { profileEnvironment } from './named-codex-chat'

const WRAPPER_CONNECT_ERROR_RE =
  /已中止，避免本机 IP 直连|连不上代理|连不上本机代理|代理 .* 不通|本机代理 .* 不通|白名单|407\b|proxy authentication|ECONNREFUSED|Could not resolve proxy/i

export type ProfileDetailItem = {
  profileId?: string
  name: string
  baseAgent: TuiAgent
  enabled: boolean
  binding: AgentProfileBinding
  command?: string
  preferences?: InstancePreferences
}

export type ProfileAccountProbeDeps = {
  now?: () => number
  cacheDirectory?: string
  retryDelayMs?: number
  resolveWrapperEnv?: typeof resolveProfileWrapperEnv
  runCommand?: typeof runProcess
  spawnCodex?: typeof spawnCodexAppServerConnection
  initCodex?: typeof initializeCodexAppServerConnection
  readGrokAuth?: typeof readGrokAuthSessionAsync
  fetchGrok?: typeof fetchGrokRateLimits
  readCursorIdentity?: typeof readCursorCliIdentity
  readCursorAuth?: (cliAuthPath: string, cliConfigPath: string) => Promise<CursorAuthReadResult>
  fetchCursor?: typeof fetchCursorRateLimits
  fetchClaude?: typeof fetchClaudeOAuthUsage
  readTextFile?: (path: string) => Promise<string>
  statFile?: typeof stat
  resolveCwd?: () => Promise<string>
  resolveAntigravityProgram?: (command: string, env: NodeJS.ProcessEnv) => Promise<string | null>
}

export function isWrapperConnectFailure(output: string): boolean {
  return WRAPPER_CONNECT_ERROR_RE.test(output)
}

export function connectFailureError(command: string, fallbackMessage: string): string {
  return isWrapperConnectFailure(fallbackMessage)
    ? `agent_profile_connect_failed:${basename(command)}`
    : fallbackMessage
}

export function proxySettingsFromUrl(proxyUrl: string | null): NetworkProxySettings | undefined {
  return proxyUrl ? { httpProxyUrl: proxyUrl } : undefined
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

export function buildProbeEnv(
  prefEnv: Readonly<Record<string, string>> | undefined
): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      merged[key] = value
    }
  }
  if (prefEnv) {
    Object.assign(merged, prefEnv)
  }
  return profileEnvironment(merged)
}

export async function resolveCwdSafe(deps: ProfileAccountProbeDeps): Promise<string> {
  try {
    return await (deps.resolveCwd ?? resolveHiddenProbeCwdAsync)()
  } catch {
    return process.cwd()
  }
}
