import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { AgentProfileAccountSnapshot } from '../../shared/agent-launch/contracts/named-agent-profile-account'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { parseClaudeOAuthCredentialsJson } from '../rate-limits/providers/claude/claude-oauth-credentials'
import { fetchClaudeOAuthUsage } from '../rate-limits/providers/claude/claude-oauth-usage-request'
import {
  readCursorCliIdentity,
  type CursorAuthReadResult
} from '../rate-limits/providers/cursor/cursor-auth'
import { fetchCursorRateLimits } from '../rate-limits/providers/cursor/cursor-fetcher'
import { parseCursorSessionToken } from '../rate-limits/providers/cursor/cursor-session-token'
import { readGrokAuthSessionAsync } from '../rate-limits/providers/grok/grok-auth'
import { fetchGrokRateLimits } from '../rate-limits/providers/grok/grok-fetcher'
import { parseGrokCliUsageStdout } from '../rate-limits/providers/grok/grok-usage-result'
import {
  buildProbeEnv,
  connectFailureError,
  isRecord,
  isWrapperConnectFailure,
  proxySettingsFromUrl,
  resolveCwdSafe,
  type ProfileAccountProbeDeps,
  type ProfileDetailItem
} from './named-agent-profile-account-shared'
import type { ResolvedWrapperEnvironment } from './named-agent-profile-wrapper-env'

const GROK_CLI_TIMEOUT_MS = 15_000

async function readCursorCliFileSession(
  cliAuthPath: string,
  cliConfigPath: string
): Promise<CursorAuthReadResult> {
  try {
    const parsed: unknown = JSON.parse(await readFile(cliAuthPath, 'utf8'))
    const rawToken =
      isRecord(parsed) && typeof parsed.accessToken === 'string' ? parsed.accessToken : null
    if (!rawToken) {
      return { status: 'missing' }
    }
    const token = parseCursorSessionToken(rawToken)
    if (!token) {
      return { status: 'missing' }
    }
    const identity = await readCursorCliIdentity(cliConfigPath)
    return { status: 'ok', session: { ...identity, token, source: 'cli' } }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { status: 'missing' }
    }
    return {
      status: 'error',
      error:
        error instanceof SyntaxError
          ? 'Cursor CLI auth file is invalid'
          : 'Unable to read the Cursor CLI auth file'
    }
  }
}

async function runGrokWrapperUsage(
  command: string,
  prefEnv: Readonly<Record<string, string>> | undefined,
  session: Parameters<typeof parseGrokCliUsageStdout>[1],
  deps: ProfileAccountProbeDeps
): Promise<{ limits: ProviderRateLimits | null; error?: string; unsupported?: boolean }> {
  const cwd = await resolveCwdSafe(deps)
  const proc = await (deps.runCommand ?? runProcess)({
    program: command,
    args: ['usage', '--json'],
    cwd,
    env: buildProbeEnv(prefEnv),
    timeoutMs: GROK_CLI_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024,
    terminationBarrier: true
  })
  const combined = `${proc.stdout}\n${proc.stderr}`
  if (isWrapperConnectFailure(combined) || proc.timedOut) {
    return { limits: null, error: `agent_profile_connect_failed:${basename(command)}` }
  }
  const limits = parseGrokCliUsageStdout(proc.stdout, session)
  if (limits) {
    return { limits }
  }
  if (/run \/usage inside grok|unknown (?:command|subcommand)|unrecognized/i.test(combined)) {
    return { limits: null, unsupported: true }
  }
  return { limits: null, error: proc.stderr.trim() || 'Grok usage request failed' }
}

export async function probeGrokProfileAccount(
  item: ProfileDetailItem,
  command: string,
  resolvedEnv: ResolvedWrapperEnvironment,
  deps: ProfileAccountProbeDeps,
  now: () => number
): Promise<Pick<AgentProfileAccountSnapshot, 'account' | 'rateLimits'>> {
  const authPath = resolvedEnv.grokAuthPath ?? undefined
  const authRead = await (deps.readGrokAuth ?? readGrokAuthSessionAsync)(authPath)
  if (authRead.status === 'missing') {
    return {
      account: { status: 'signed-out', accountHome: resolvedEnv.grokAuthPath },
      rateLimits: null
    }
  }
  if (authRead.status === 'error') {
    return {
      account: { status: 'error', accountHome: resolvedEnv.grokAuthPath, error: authRead.error },
      rateLimits: null
    }
  }

  const session = authRead.session
  const workspaceLabel = session.teamId ? `Team ${session.teamId}` : null
  if (authRead.cursorIssued) {
    const cli = await runGrokWrapperUsage(command, item.preferences?.env, session, deps)
    return {
      account: {
        status: cli.error ? 'error' : 'ok',
        email: session.email,
        workspaceLabel,
        plan: cli.limits?.planType ?? null,
        accountHome: resolvedEnv.grokAuthPath,
        ...(cli.error ? { error: cli.error } : {})
      },
      rateLimits:
        cli.limits ??
        (cli.unsupported
          ? {
              provider: 'grok',
              session: null,
              weekly: null,
              updatedAt: now(),
              error: 'Grok Build 2.0 usage requires /usage inside grok',
              status: 'unavailable',
              usageMetadata: { source: 'cli', unsupportedUsage: true }
            }
          : null)
    }
  }

  const limits = await (deps.fetchGrok ?? fetchGrokRateLimits)({
    authReadResult: authRead,
    authPath,
    networkProxySettings: proxySettingsFromUrl(resolvedEnv.proxyUrl),
    disableCliRefresh: true
  })
  const errorMessage = limits.error ? connectFailureError(command, limits.error) : null
  return {
    account: {
      status: limits.status === 'error' ? 'error' : 'ok',
      email: session.email,
      workspaceLabel,
      plan: limits.planType ?? null,
      accountHome: resolvedEnv.grokAuthPath,
      ...(limits.status === 'error' && errorMessage ? { error: errorMessage } : {})
    },
    rateLimits: limits
  }
}

export async function probeCursorProfileAccount(
  command: string,
  resolvedEnv: ResolvedWrapperEnvironment,
  deps: ProfileAccountProbeDeps
): Promise<Pick<AgentProfileAccountSnapshot, 'account' | 'rateLimits'>> {
  const configDir = resolvedEnv.cursorConfigDir
  const accountHome = resolvedEnv.cursorProfileHome ?? resolvedEnv.cursorConfigDir
  if (!configDir) {
    return { account: { status: 'unavailable', accountHome }, rateLimits: null }
  }
  const cliConfigPath = join(configDir, 'cli-config.json')
  const cliAuthPath = join(configDir, 'auth.json')
  const cliIdentity = await (deps.readCursorIdentity ?? readCursorCliIdentity)(cliConfigPath)
  const authRead = await (deps.readCursorAuth ?? readCursorCliFileSession)(
    cliAuthPath,
    cliConfigPath
  )

  if (authRead.status !== 'ok') {
    return {
      account: {
        status: cliIdentity.email || cliIdentity.displayName ? 'ok' : 'unavailable',
        email: cliIdentity.email,
        displayName: cliIdentity.displayName,
        accountHome
      },
      rateLimits: null
    }
  }

  const limits = await (deps.fetchCursor ?? fetchCursorRateLimits)({
    authReadResult: authRead,
    networkProxySettings: proxySettingsFromUrl(resolvedEnv.proxyUrl),
    disableAuthFallback: true
  })
  return {
    account: {
      status: limits.status === 'error' ? 'error' : 'ok',
      email: authRead.session.email ?? cliIdentity.email,
      displayName: authRead.session.displayName ?? cliIdentity.displayName,
      plan: limits.planType ?? null,
      accountHome,
      ...(limits.status === 'error' && limits.error
        ? { error: connectFailureError(command, limits.error) }
        : {})
    },
    rateLimits: limits
  }
}

export async function probeClaudeProfileAccount(
  command: string,
  resolvedEnv: ResolvedWrapperEnvironment,
  deps: ProfileAccountProbeDeps
): Promise<Pick<AgentProfileAccountSnapshot, 'account' | 'rateLimits'>> {
  const configDir = resolvedEnv.claudeConfigDir
  if (!configDir) {
    return { account: { status: 'ok', accountHome: null }, rateLimits: null }
  }
  const raw = await (deps.readTextFile ?? ((p) => readFile(p, 'utf8')))(
    join(configDir, '.credentials.json')
  ).catch(() => null)
  if (!raw) {
    return { account: { status: 'unavailable', accountHome: configDir }, rateLimits: null }
  }
  const creds = parseClaudeOAuthCredentialsJson(raw, 'credentials-file')
  if (!creds.token) {
    return {
      account: {
        status:
          creds.hasRefreshableCredentials || creds.hasSubscriptionRecord
            ? 'signed-out'
            : 'unavailable',
        plan: creds.planType ?? null,
        accountHome: configDir
      },
      rateLimits: null
    }
  }
  try {
    const limits = await (deps.fetchClaude ?? fetchClaudeOAuthUsage)(creds.token, undefined, {
      configDir,
      networkProxySettings: proxySettingsFromUrl(resolvedEnv.proxyUrl)
    })
    return {
      account: { status: 'ok', plan: creds.planType ?? null, accountHome: configDir },
      rateLimits: limits
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Claude usage request failed'
    return {
      account: {
        status: 'error',
        plan: creds.planType ?? null,
        accountHome: configDir,
        error: connectFailureError(command, message)
      },
      rateLimits: null
    }
  }
}
