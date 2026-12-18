import type { AgentProfileBinding } from '../../shared/agent-launch/contracts/named-agent-profile'
import { quoteStartupArg } from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import { preflightLocalProfile } from './named-agent-profile-store'

export const CODEX_WRAPPER_ENV_TO_DELETE = [
  'GROK_AUTH_PATH',
  'GROK_HOME',
  'XAI_API_KEY',
  'CURSOR_CONFIG_DIR',
  'CURSOR_API_KEY',
  'GEMINI_HOME',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'AGY_BIN',
  'CURSOR_AGENT_BIN',
  'GROK_BIN',
  'CODEX_HOME',
  'ORCA_CODEX_HOME',
  'HARNESS_REAL_HOME',
  'HARNESS_USE_LOCAL_7890',
  'LOCAL_HARNESS_PROXY',
  'LOCAL_US_PROXY',
  'HARNESS_PANEL_PASS',
  'PANEL_URL',
  'TLS_HOST',
  'TLS_PORT',
  'PROXY_HOST',
  'PROXY_PORT',
  'PROXY_USER',
  'PROXY_PASS',
  'MULTI_SCHEME',
  'PROBE_URL',
  'DIRECT_UPDATE',
  'CODEX_BIN',
  'ISOLATED',
  'PROFILE_NAME',
  'CODEX_US_PORT',
  'CODEX_JOSE_PORT',
  'CODEX_US_SCHEME',
  'CODEX_JOSE_SCHEME',
  'GLOBAL_AGENT_HTTP_PROXY',
  'GLOBAL_AGENT_HTTPS_PROXY',
  'GLOBAL_AGENT_NO_PROXY',
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_ORG_ID',
  'OPENAI_PROJECT_ID',
  'CODEX_ACCESS_TOKEN',
  'CODEX_AUTH_TOKEN',
  ...['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'].flatMap((key) => [
    key,
    key.toLowerCase()
  ])
]

export function formatWrapperCommand(command: string): string {
  const program = quoteStartupArg(command, 'posix')
  const unset = CODEX_WRAPPER_ENV_TO_DELETE.map((key) => `-u ${key}`).join(' ')
  return `/usr/bin/env ${unset} ${program}`
}

// Login shells may reintroduce account and proxy variables after the PTY environment was filtered.
export async function codexWrapperCommand(binding: AgentProfileBinding, expected?: string) {
  const { chat } = await preflightLocalProfile(binding, expected)
  return formatWrapperCommand(chat.command)
}
