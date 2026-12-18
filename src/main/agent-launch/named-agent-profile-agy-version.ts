import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  hasReachedAppVersion,
  parseCliVersion
} from '../../shared/app-lifecycle/identity/app-version'
import {
  ANTIGRAVITY_MIN_USAGE_VERSION,
  ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
  ANTIGRAVITY_VERSION_ARGS
} from '../rate-limits/providers/antigravity/antigravity-usage-command'
import { resolveAntigravityHostProgram } from '../rate-limits/providers/antigravity/antigravity-usage-host-program'
import {
  isWrapperConnectFailure,
  type ProfileAccountProbeDeps
} from './named-agent-profile-account-shared'
import type { ResolvedWrapperEnvironment } from './named-agent-profile-wrapper-env'

const MAX_VERSION_CACHE_ENTRIES = 32
const WRAPPER_VERSION_TIMEOUT_MS = 15_000
const DIRECT_VERSION_TIMEOUT_MS = 5_000

const agyVersionCache = new Map<string, string>()

export function clearAgyVersionCache(): void {
  agyVersionCache.clear()
}

async function resolveUnderlyingAgyBinary(
  command: string,
  env: NodeJS.ProcessEnv,
  resolvedEnv: ResolvedWrapperEnvironment,
  deps: ProfileAccountProbeDeps
): Promise<string | null> {
  if (!resolvedEnv.isHarnessProxyWrapper) {
    return null
  }
  const explicitBin = env.AGY_BIN?.trim()
  if (explicitBin && explicitBin !== command) {
    const info = await (deps.statFile ?? stat)(explicitBin).catch(() => null)
    if (info) {
      return explicitBin
    }
  }
  const resolved = await (
    deps.resolveAntigravityProgram ??
    ((cmd, probeEnv) =>
      resolveAntigravityHostProgram(cmd, { platform: process.platform, env: probeEnv }))
  )('agy', env).catch(() => null)
  return resolved && resolved !== command ? resolved : null
}

async function probeVersionBinary(
  program: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  timeoutMs: number,
  deps: ProfileAccountProbeDeps
): Promise<{ ok: true; version: string } | { ok: false; error: string }> {
  const info = await (deps.statFile ?? stat)(program).catch(() => null)
  const cacheKey = info ? `${program}\0${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}` : null
  const cached = cacheKey ? agyVersionCache.get(cacheKey) : undefined
  if (cached) {
    return { ok: true, version: cached }
  }

  const versionRun = await (deps.runCommand ?? runProcess)({
    program,
    args: ANTIGRAVITY_VERSION_ARGS,
    cwd,
    env,
    timeoutMs,
    maxOutputBytes: ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
    terminationBarrier: true
  })

  if (versionRun.code !== 0 || versionRun.timedOut || versionRun.signal) {
    const combined = `${versionRun.stdout}\n${versionRun.stderr}`
    if (isWrapperConnectFailure(combined) || versionRun.timedOut) {
      return { ok: false, error: `agent_profile_connect_failed:${basename(program)}` }
    }
    return {
      ok: false,
      error: `Antigravity CLI version check failed${versionRun.code !== null ? ` (exit ${versionRun.code})` : ''}`
    }
  }

  const version = parseCliVersion(versionRun.stdout.trim() ? versionRun.stdout : versionRun.stderr)
  if (!version || !hasReachedAppVersion(version, ANTIGRAVITY_MIN_USAGE_VERSION)) {
    return {
      ok: false,
      error: version
        ? `Antigravity usage needs agy ${ANTIGRAVITY_MIN_USAGE_VERSION} or newer (found ${version}).`
        : 'Antigravity CLI version could not be read.'
    }
  }

  if (cacheKey) {
    if (agyVersionCache.size >= MAX_VERSION_CACHE_ENTRIES) {
      const oldest = agyVersionCache.keys().next().value
      if (oldest !== undefined) {
        agyVersionCache.delete(oldest)
      }
    }
    agyVersionCache.set(cacheKey, version)
  }
  return { ok: true, version }
}

export async function resolveAgyVersionForCommand(
  command: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  resolvedEnv: ResolvedWrapperEnvironment,
  deps: ProfileAccountProbeDeps
): Promise<{ ok: true; version: string } | { ok: false; error: string }> {
  // Harness proxy wrappers exec the shared host `agy` binary; checking its version directly
  // avoids an extra remote-proxy curl health probe and keychain unlock before `usage`.
  const directBin = await resolveUnderlyingAgyBinary(command, env, resolvedEnv, deps)
  if (directBin) {
    const directResult = await probeVersionBinary(
      directBin,
      env,
      cwd,
      DIRECT_VERSION_TIMEOUT_MS,
      deps
    )
    if (directResult.ok) {
      return directResult
    }
  }
  return probeVersionBinary(command, env, cwd, WRAPPER_VERSION_TIMEOUT_MS, deps)
}
