import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { normalizeProxyUrl, withDefaultHttpProxyScheme } from '../../shared/network/network-proxy'

const MAX_WRAPPER_SCRIPT_BYTES = 64 * 1024
const MAX_ENV_FILE_BYTES = 16 * 1024

const EXPLICIT_PROXY_ENV_KEYS = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY'].flatMap((key) => [
  key,
  key.toLowerCase()
])

const HARNESS_DEFAULT_KEYS = new Set([
  'PROFILE_NAME',
  'PANEL_URL',
  'ISOLATED',
  'TLS_HOST',
  'TLS_PORT',
  'PROXY_HOST',
  'PROXY_PORT',
  'PROXY_USER',
  'PROXY_PASS',
  'MULTI_SCHEME'
])

const EXPORT_PATH_KEYS = new Set([
  'GROK_AUTH_PATH',
  'GROK_HOME',
  'CURSOR_CONFIG_DIR',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME'
])

export type ResolvedWrapperEnvironment = {
  isWrapperScript: boolean
  isHarnessProxyWrapper?: boolean
  profileName: string | null
  isolated: boolean
  proxyUrl: string | null
  grokAuthPath: string | null
  cursorProfileHome: string | null
  cursorConfigDir: string | null
  agyProfileHome: string | null
  codexHome: string | null
  claudeConfigDir: string | null
}

function unquote(value: string): string {
  const trimmed = value.trim()
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

/** Extract `default` from `"${VAR:-default}"`, returning literal values unchanged. */
function unwrapShellDefault(raw: string): string {
  let value = unquote(raw)
  for (let i = 0; i < 4; i += 1) {
    const match = /^\$\{[A-Za-z_][A-Za-z0-9_]*:-([^}]*)\}$/.exec(value)
    if (!match) {
      break
    }
    value = match[1] ?? ''
  }
  return value
}

function expandKnownVars(raw: string, home: string, profileName: string | null): string {
  let next = unquote(raw)
    .replace(/\$\{REAL_HOME\}|\$REAL_HOME\b/g, home)
    .replace(/\$\{HOME\}|\$HOME\b/g, home)
    .replace(/^~\//, `${home}/`)
  if (profileName) {
    next = next.replace(/\$\{PROFILE_NAME\}|\$PROFILE_NAME\b/g, profileName)
  }
  return next
}

async function readSmallUtf8File(filePath: string, maxBytes: number): Promise<string | null> {
  try {
    const buffer = await readFile(filePath)
    if (buffer.length > maxBytes || buffer.subarray(0, 512).includes(0)) {
      return null
    }
    return buffer.toString('utf8')
  } catch {
    return null
  }
}

function parseKeyValueFile(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const eq = trimmed.indexOf('=')
    if (eq <= 0) {
      continue
    }
    const key = trimmed.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue
    }
    out[key] = unquote(trimmed.slice(eq + 1))
  }
  return out
}

function parseScriptMetadata(text: string, home: string) {
  const vars: Record<string, string> = {}
  const paths: { key: string; rhs: string; isolatedOnly: boolean }[] = []
  let isolatedOnly = false
  let cfgRaw: string | null = null

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    // Generated harnesses only export the per-profile auth path inside this guard.
    if (/^if\s+\[\s+"\$ISOLATED"\s+=\s+"1"\s+\];\s*then$/.test(line)) {
      isolatedOnly = true
      continue
    }
    if (line === 'fi') {
      isolatedOnly = false
      continue
    }
    const cfgMatch = /^CFG=(.+)$/.exec(line)
    if (cfgMatch) {
      cfgRaw = cfgMatch[1]!
      continue
    }
    const assignMatch = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.+)$/.exec(line)
    if (!assignMatch) {
      continue
    }
    const key = assignMatch[1]!
    const rhs = assignMatch[2]!
    if (HARNESS_DEFAULT_KEYS.has(key)) {
      vars[key] = unwrapShellDefault(rhs)
    } else if (EXPORT_PATH_KEYS.has(key)) {
      paths.push({ key, rhs, isolatedOnly })
    } else if (key === 'LOCAL_PROXY') {
      vars.LOCAL_PROXY = 'http://127.0.0.1:7890'
    }
  }

  const profileName = vars.PROFILE_NAME || null
  const cfgPath = cfgRaw ? expandKnownVars(cfgRaw, home, profileName) : null
  return {
    vars,
    paths,
    cfgPath: cfgPath && !cfgPath.includes('$') ? cfgPath : null
  }
}

function normalizeProxyCandidate(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  // Chromium NetworkProxySettings accepts socks5://, whereas curl wrapper scripts spell it socks5h://.
  const rewritten = trimmed.replace(/^socks5h:\/\//i, 'socks5://')
  const normalized = normalizeProxyUrl(withDefaultHttpProxyScheme(rewritten))
  return normalized.ok && normalized.value ? normalized.value : null
}

function normalizeScheme(
  raw: string | undefined,
  multiScheme: boolean
): 'https' | 'http' | 'socks5' {
  switch ((raw ?? '').trim().toLowerCase()) {
    case 'http':
    case '2':
      return 'http'
    case 'socks5':
    case 'socks5h':
    case 'socks':
    case '3':
      return multiScheme ? 'socks5' : 'http'
    case 'https':
    case '1':
    case '':
      return multiScheme ? 'https' : 'http'
    default:
      return multiScheme ? 'https' : 'http'
  }
}

function resolveProxyUrl(
  command: string,
  vars: Record<string, string>,
  prefEnv: Readonly<Record<string, string>>
): string | null {
  for (const key of EXPLICIT_PROXY_ENV_KEYS) {
    const val = prefEnv[key]?.trim()
    if (val) {
      const normalized = normalizeProxyCandidate(val)
      if (normalized) {
        return normalized
      }
    }
  }

  const prefix = basename(command)
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_')
  const forcedPort = prefEnv[`${prefix}_PORT`]?.trim()
  const forcedScheme = prefEnv[`${prefix}_SCHEME`]?.trim()
  const localProxy =
    prefEnv.LOCAL_HARNESS_PROXY?.trim() ||
    prefEnv.LOCAL_US_PROXY?.trim() ||
    vars.LOCAL_PROXY ||
    'http://127.0.0.1:7890'
  if (prefEnv.HARNESS_USE_LOCAL_7890 === '1' || forcedPort?.toLowerCase() === 'local') {
    return normalizeProxyCandidate(localProxy)
  }

  const multiScheme = vars.MULTI_SCHEME === '1'
  const scheme = normalizeScheme(forcedScheme, multiScheme)
  const host = (scheme === 'https' ? vars.TLS_HOST : vars.PROXY_HOST)?.trim()
  const port = (forcedPort || (scheme === 'https' ? vars.TLS_PORT : vars.PROXY_PORT))?.trim()
  if (!host || !port || !/^\d{1,5}$/.test(port)) {
    return null
  }
  const portNum = Number(port)
  if (portNum < 1 || portNum > 65535) {
    return null
  }
  const user = vars.PROXY_USER ?? ''
  const pass = vars.PROXY_PASS ?? ''
  const auth = user && pass ? `${encodeURIComponent(user)}:${encodeURIComponent(pass)}@` : ''
  return normalizeProxyCandidate(`${scheme}://${auth}${host}:${portNum}`)
}

/** Static, read-only inspection of a configured wrapper command and optional `.env` file. Never executes wrappers. */
export async function resolveProfileWrapperEnv(
  command: string,
  prefEnv: Readonly<Record<string, string>> = {},
  home = homedir()
): Promise<ResolvedWrapperEnvironment> {
  const scriptText = await readSmallUtf8File(command, MAX_WRAPPER_SCRIPT_BYTES)
  const isWrapperScript = Boolean(scriptText && scriptText.startsWith('#!'))
  const isHarnessProxyWrapper = Boolean(
    isWrapperScript &&
    scriptText &&
    /harness-use-proxy|PROBE_URL=|TLS_HOST=/.test(scriptText) &&
    /exec\s+"\$TARGET"/.test(scriptText)
  )
  const parsed = isWrapperScript && scriptText ? parseScriptMetadata(scriptText, home) : null

  const envFileVars =
    parsed?.cfgPath !== null && parsed?.cfgPath !== undefined
      ? parseKeyValueFile((await readSmallUtf8File(parsed.cfgPath, MAX_ENV_FILE_BYTES)) ?? '')
      : {}

  const vars: Record<string, string> = {
    ...parsed?.vars,
    ...envFileVars,
    ...prefEnv
  }
  const isolated = vars.ISOLATED === '1' || vars.ISOLATED === 'true'
  const profileName = vars.PROFILE_NAME || null
  // Expand paths after loading the harness config so PROFILE_NAME matches the CLI.
  const exported: Record<string, string> = {}
  for (const { key, rhs, isolatedOnly } of parsed?.paths ?? []) {
    if (isolatedOnly && !isolated) {
      continue
    }
    const expanded = expandKnownVars(rhs, home, profileName)
    if (!expanded.includes('$')) {
      exported[key] = expanded
    }
  }

  const grokAuthPath =
    prefEnv.GROK_AUTH_PATH?.trim() ||
    (prefEnv.GROK_HOME?.trim() ? join(prefEnv.GROK_HOME.trim(), 'auth.json') : null) ||
    exported.GROK_AUTH_PATH ||
    (exported.GROK_HOME ? join(exported.GROK_HOME, 'auth.json') : null) ||
    (isolated && profileName
      ? join(home, '.grok', `auth-${profileName}.json`)
      : join(home, '.grok', 'auth.json'))

  const profileHome = (prefix: string) =>
    prefEnv.HOME?.trim() ||
    (isolated && profileName
      ? join(home, '.local/share/harness-proxy/homes', `${prefix}-${profileName}`)
      : null)
  const macCursor =
    process.platform === 'darwin' &&
    isolated &&
    scriptText?.includes('harness-proxy/homes/cursor-${PROFILE_NAME}')
  const cursorProfileHome = profileHome(macCursor ? 'cursor' : 'cursor-agent')
  const cursorConfigDir =
    prefEnv.CURSOR_CONFIG_DIR?.trim() ||
    (!macCursor && exported.CURSOR_CONFIG_DIR) ||
    join(cursorProfileHome ?? home, '.cursor')
  const agyProfileHome = profileHome('agy')

  const codexHome =
    prefEnv.CODEX_HOME?.trim() ||
    exported.CODEX_HOME ||
    (isolated && profileName ? join(home, `.codex-${profileName}`) : null)

  const claudeConfigDir = prefEnv.CLAUDE_CONFIG_DIR?.trim() || exported.CLAUDE_CONFIG_DIR || null

  return {
    isWrapperScript,
    isHarnessProxyWrapper,
    profileName,
    isolated,
    proxyUrl: resolveProxyUrl(command, vars, prefEnv),
    grokAuthPath,
    cursorProfileHome,
    cursorConfigDir,
    agyProfileHome,
    codexHome,
    claudeConfigDir
  }
}
