import { basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { runProcess } from '@orca/process-host'
import type { AgentProfileAccountSnapshot } from '../../shared/agent-launch/contracts/named-agent-profile-account'
import { spawnCodexAppServerConnection } from '../codex/app-server/codex-app-server-connection'
import { initializeCodexAppServerConnection } from '../codex/app-server/codex-app-server-handshake'
import {
  ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
  ANTIGRAVITY_USAGE_TIMEOUT_MS,
  antigravityUsageArgsForVersion
} from '../rate-limits/providers/antigravity/antigravity-usage-command'
import {
  ANTIGRAVITY_NO_QUOTA_REASON,
  ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON,
  buildMissingAntigravityReadingResult,
  stderrShowsInteractiveSignIn
} from '../rate-limits/providers/antigravity/antigravity-usage-error'
import { buildAntigravityHostProbeEnv } from '../rate-limits/providers/antigravity/antigravity-usage-host-program'
import {
  parseAntigravityUsageStdout,
  projectAntigravityUsageLimits,
  stdoutShowsModelTurn
} from '../rate-limits/providers/antigravity/antigravity-usage-response'
import {
  mapCodexRpcRateLimits,
  type RpcRateLimitsResponse
} from '../rate-limits/providers/codex/codex-rpc-rate-limit-mapper'
import {
  buildProbeEnv,
  isRecord,
  isWrapperConnectFailure,
  readOptionalString,
  resolveCwdSafe,
  type ProfileAccountProbeDeps,
  type ProfileDetailItem
} from './named-agent-profile-account-shared'
import {
  clearAgyVersionCache,
  resolveAgyVersionForCommand
} from './named-agent-profile-agy-version'
import type { ResolvedWrapperEnvironment } from './named-agent-profile-wrapper-env'
import { profileConnectError } from './named-codex-chat'
import { CODEX_WRAPPER_ENV_TO_DELETE } from './named-codex-terminal'

// Proxy wrappers run a curl health probe (up to 10s) before `agy usage` talks to Google via a remote proxy (20-35s).
const ANTIGRAVITY_WRAPPER_USAGE_TIMEOUT_MS = 55_000
const WRAPPER_CONNECT_RETRY_DELAY_MS = 1_500
const CODEX_INIT_TIMEOUT_MS = 15_000
const CODEX_RPC_TIMEOUT_MS = 12_000

export { clearAgyVersionCache }

export async function probeCodexProfileAccount(
  item: ProfileDetailItem,
  command: string,
  resolvedEnv: ResolvedWrapperEnvironment,
  deps: ProfileAccountProbeDeps,
  now: () => number
): Promise<Pick<AgentProfileAccountSnapshot, 'account' | 'rateLimits'>> {
  const cwd = await resolveCwdSafe(deps)
  let connection: Awaited<ReturnType<typeof spawnCodexAppServerConnection>> | null = null
  try {
    connection = await (deps.spawnCodex ?? spawnCodexAppServerConnection)({
      command,
      args: ['app-server'],
      cwd,
      env: buildProbeEnv(item.preferences?.env),
      envToDelete: CODEX_WRAPPER_ENV_TO_DELETE
    }).catch((error) => {
      throw profileConnectError(command, error)
    })

    const init = await (deps.initCodex ?? initializeCodexAppServerConnection)(
      connection,
      CODEX_INIT_TIMEOUT_MS
    ).catch((error) => {
      throw profileConnectError(command, error)
    })
    const accountHome =
      isRecord(init) && typeof init.codexHome === 'string' ? init.codexHome : resolvedEnv.codexHome

    const accReply = await connection
      .request('account/read', { refreshToken: false }, { timeoutMs: CODEX_RPC_TIMEOUT_MS })
      .catch((error) => {
        throw profileConnectError(command, error)
      })
    const rawAccount = isRecord(accReply) && isRecord(accReply.account) ? accReply.account : null
    if (!rawAccount) {
      return { account: { status: 'signed-out', accountHome }, rateLimits: null }
    }

    const accountType = readOptionalString(rawAccount.type)
    const email = readOptionalString(rawAccount.email)
    const workspaceLabel = readOptionalString(rawAccount.workspaceName)
    const planFromAccount = readOptionalString(rawAccount.planType)

    if (accountType !== 'chatgpt') {
      return {
        account: {
          status: 'ok',
          email,
          workspaceLabel,
          plan: planFromAccount ?? accountType,
          accountHome
        },
        rateLimits: null
      }
    }

    const rateReply = await connection
      .request('account/rateLimits/read', {}, { timeoutMs: CODEX_RPC_TIMEOUT_MS })
      .catch(() => null)
    const rateLimits = rateReply ? mapCodexRpcRateLimits(rateReply as RpcRateLimitsResponse) : null
    return {
      account: {
        status: 'ok',
        email,
        workspaceLabel,
        plan: planFromAccount ?? rateLimits?.planType ?? null,
        accountHome
      },
      rateLimits: rateLimits ? { ...rateLimits, updatedAt: now() } : null
    }
  } catch (error) {
    const wrapped = profileConnectError(command, error)
    return {
      account: { status: 'error', accountHome: resolvedEnv.codexHome, error: wrapped.message },
      rateLimits: null
    }
  } finally {
    if (connection) {
      await connection.close().catch(() => {})
    }
  }
}

export async function probeAntigravityProfileAccount(
  item: ProfileDetailItem,
  command: string,
  resolvedEnv: ResolvedWrapperEnvironment,
  deps: ProfileAccountProbeDeps,
  now: () => number
): Promise<Pick<AgentProfileAccountSnapshot, 'account' | 'rateLimits'>> {
  const cwd = await resolveCwdSafe(deps)
  const env = buildAntigravityHostProbeEnv(buildProbeEnv(item.preferences?.env), process.platform)
  try {
    const versionCheck = await resolveAgyVersionForCommand(command, env, cwd, resolvedEnv, deps)
    if (!versionCheck.ok) {
      return {
        account: {
          status: 'error',
          accountHome: resolvedEnv.agyProfileHome,
          error: versionCheck.error
        },
        rateLimits: null
      }
    }

    const args = antigravityUsageArgsForVersion(versionCheck.version)
    const timeoutMs = resolvedEnv.isWrapperScript
      ? ANTIGRAVITY_WRAPPER_USAGE_TIMEOUT_MS
      : ANTIGRAVITY_USAGE_TIMEOUT_MS
    const runUsage = () =>
      (deps.runCommand ?? runProcess)({
        program: command,
        args,
        cwd,
        env,
        timeoutMs,
        maxOutputBytes: ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
        terminationBarrier: true
      })

    let result = await runUsage()
    // Remote proxy wrappers run a short curl connect probe (~6s) that can transiently drop; retry once.
    if (
      resolvedEnv.isWrapperScript &&
      !result.timedOut &&
      result.code !== 0 &&
      parseAntigravityUsageStdout(result.stdout) === null &&
      isWrapperConnectFailure(`${result.stdout}\n${result.stderr}`)
    ) {
      const retryDelayMs = deps.retryDelayMs ?? WRAPPER_CONNECT_RETRY_DELAY_MS
      if (retryDelayMs > 0) {
        await delay(retryDelayMs)
      }
      result = await runUsage()
    }

    const reading = parseAntigravityUsageStdout(result.stdout)
    if (reading) {
      const limits =
        reading.buckets.length === 0
          ? {
              provider: 'antigravity' as const,
              session: null,
              weekly: null,
              updatedAt: now(),
              error: ANTIGRAVITY_NO_QUOTA_REASON,
              status: 'unavailable' as const
            }
          : projectAntigravityUsageLimits(reading, now())
      return {
        account: { status: 'ok', accountHome: resolvedEnv.agyProfileHome },
        rateLimits: limits
      }
    }

    if (stdoutShowsModelTurn(result.stdout)) {
      return {
        account: {
          status: 'error',
          accountHome: resolvedEnv.agyProfileHome,
          error: ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON
        },
        rateLimits: null
      }
    }

    if ((result.timedOut || result.code !== 0) && stderrShowsInteractiveSignIn(result.stderr)) {
      return {
        account: { status: 'signed-out', accountHome: resolvedEnv.agyProfileHome },
        rateLimits: null
      }
    }

    const combinedOutput = `${result.stdout}\n${result.stderr}`
    if (isWrapperConnectFailure(combinedOutput) || result.timedOut) {
      return {
        account: {
          status: 'error',
          accountHome: resolvedEnv.agyProfileHome,
          error: `agent_profile_connect_failed:${basename(command)}`
        },
        rateLimits: null
      }
    }

    const missing = buildMissingAntigravityReadingResult(result, now())
    return {
      account: {
        status:
          missing.usageMetadata?.failureKind === 'missing-credentials' ? 'signed-out' : 'error',
        accountHome: resolvedEnv.agyProfileHome,
        error: missing.usageMetadata?.failureKind === 'missing-credentials' ? null : missing.error
      },
      rateLimits: missing.status === 'unavailable' ? missing : null
    }
  } catch (error) {
    const wrapped = profileConnectError(command, error)
    return {
      account: { status: 'error', accountHome: resolvedEnv.agyProfileHome, error: wrapped.message },
      rateLimits: null
    }
  }
}
