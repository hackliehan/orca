import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { AgentStartupSettings } from '../../shared/agent-launch/startup/agent-startup-plan-inputs'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { TerminalCreateOptions } from '../runtime/terminal/launch/terminal-create-options'
import { prepareInstance } from './named-agent-profile-store'
import { formatWrapperCommand } from './named-codex-terminal'

export async function instanceTerminalSettings(
  opts: TerminalCreateOptions,
  agent: TuiAgent,
  settings: ReturnType<RuntimeStore['getSettings']>
): Promise<{ wrapper: string | undefined; settings: AgentStartupSettings }> {
  const plan = opts.profileBinding ? await prepareInstance(opts.profileBinding, agent) : undefined
  const wrapper = plan ? formatWrapperCommand(plan.chat.command) : undefined
  const prefs = plan?.preferences
  return {
    wrapper,
    settings: wrapper
      ? {
          agentCmdOverrides: { [agent]: wrapper },
          agentDefaultEnv: { [agent]: prefs?.env ?? {} },
          agentDefaultArgs: { [agent]: prefs?.args ?? '' },
          agentLaunchChoices: {
            [agent]: {
              ...(prefs?.model ? { model: prefs.model } : {}),
              options: prefs?.effort ? { effort: prefs.effort } : {}
            }
          },
          agentPermissionDefault:
            prefs?.permission === 'default'
              ? (settings.agentPermissionDefault ?? 'own')
              : (prefs?.permission ?? 'own'),
          agentPermissionOverrides: {}
        }
      : settings
  }
}
