import {
  newChatPermissionMode,
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { supportedStructuredSeedOptions } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentProfileBinding } from '../../shared/agent-launch/contracts/named-agent-profile'
import {
  tokenizeStartupCommand,
  quoteStartupArg
} from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { resolveProfileWrapperEnv } from './named-agent-profile-wrapper-env'
import { localProfileDirectory, preflightLocalProfile } from './named-agent-profile-store'
import { CODEX_WRAPPER_ENV_TO_DELETE } from './named-codex-terminal'

const instanceEnvToDelete = [
  ...CODEX_WRAPPER_ENV_TO_DELETE,
  'CLAUDE_CONFIG_DIR',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'PI_CODING_AGENT_DIR'
]

export async function instanceChatOptions(
  binding: AgentProfileBinding,
  agent: string,
  fallback?: string
) {
  const { preferences: prefs } = await preflightLocalProfile(binding, agent)
  const mode = newChatPermissionMode(
    agent,
    (prefs?.permission === 'default' ? fallback : prefs?.permission) ?? 'own'
  )
  const options = {
    ...(prefs?.model ? { model: prefs.model } : {}),
    ...(prefs?.effort ? { effort: prefs.effort } : {})
  }
  return {
    ...(agent === 'codex' ? options : supportedStructuredSeedOptions(agent, options)),
    ...(mode ? { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: mode } : {})
  }
}

export async function resolveInstanceChat(binding: AgentProfileBinding, agent: string) {
  const { chat, preferences } = await preflightLocalProfile(binding, agent)
  const parsed = tokenizeStartupCommand(preferences?.args ?? '', 'posix')
  if (!parsed.ok) {
    throw new Error('agent_profile_invalid_args')
  }
  const env: Record<string, string> = { ...preferences?.env }
  const wrapper = await resolveProfileWrapperEnv(chat.command, env)
  if (agent === 'antigravity' && wrapper.agyProfileHome) {
    env.HOME = wrapper.agyProfileHome
  }
  if (agent === 'cursor') {
    if (wrapper.cursorProfileHome) {
      env.HOME = wrapper.cursorProfileHome
    }
    if (wrapper.cursorConfigDir) {
      env.CURSOR_CONFIG_DIR = wrapper.cursorConfigDir
    }
  }
  // The wrapper locates its own configuration before switching to the account home.
  if (env.HOME && wrapper.isolated) {
    env.HARNESS_REAL_HOME = homedir()
  }
  if (agent === 'grok' && wrapper.grokAuthPath) {
    env.GROK_AUTH_PATH = wrapper.grokAuthPath
  }
  if (agent === 'claude') {
    env.CLAUDE_CONFIG_DIR = wrapper.claudeConfigDir ?? join(homedir(), '.claude')
  }
  const spec = acpLaunchSpecFor(agent)
  const accountHome =
    agent === 'claude'
      ? { variable: 'CLAUDE_CONFIG_DIR', path: env.CLAUDE_CONFIG_DIR }
      : await (spec?.hostBackend?.spec ?? spec)?.account.resolve({
          launchEnv: env,
          stateDirectory: await localProfileDirectory(),
          launchArgs: () => parsed.tokens
        })
  return {
    isHarnessProxyWrapper: wrapper.isHarnessProxyWrapper,
    command: chat.command,
    args: parsed.tokens,
    env,
    accountHome,
    envToDelete: instanceEnvToDelete.filter((key) => !(key in env)),
    settings: { agentCmdOverrides: { [agent]: quoteStartupArg(chat.command, 'posix') } },
    async environment(base: Promise<Record<string, string>>) {
      const clean = { ...(await base) }
      for (const key of instanceEnvToDelete) {
        delete clean[key]
      }
      return { ...clean, ...env }
    }
  }
}
