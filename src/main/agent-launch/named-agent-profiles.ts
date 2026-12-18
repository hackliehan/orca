import { InstancePreferences } from '../../shared/rpc-contract/agent-launch/agent-launch-settings-params'
import { isTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-config'
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import {
  sameAgentProfileBinding,
  type AgentProfileBinding
} from '../../shared/agent-launch/contracts/named-agent-profile'
import { resolveAgentStartupPlanInputs } from '../../shared/agent-launch/startup/agent-startup-plan-inputs'
import { buildAgentStartupPlan } from '../../shared/agent-launch/startup/tui-agent-startup'
import { quoteStartupArg } from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import { lazyZodSchema, unwrapLazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { hasControlByte } from '../../shared/shell/launch/startup-command-submission'
import { resolveStructuredAgentCommandAsync } from '../native-chat/agent-launch/structured-agent-command-resolution'

export const catalogSchema = lazyZodSchema(() => {
  const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
  const base = z.object({
    profileId: id,
    generation: z.string().uuid().optional(),
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine((name) => !hasControlByte(name)),
    baseAgent: z.custom<TuiAgent>((v) => typeof v === 'string' && isTuiAgent(v)),
    enabled: z.boolean()
  })
  const storedPreferences = unwrapLazyZodSchema(InstancePreferences)
    .extend({ proxy: z.unknown().optional() })
    .transform(({ proxy: _proxy, ...rest }) => rest)
  return z
    .array(
      z.discriminatedUnion('mode', [
        base
          .extend({
            mode: z.literal('wrapper'),
            executablePath: z
              .string()
              .min(1)
              .max(4096)
              .refine((p) => isAbsolute(p) && !hasControlByte(p)),
            preferences: storedPreferences.optional(),
            sealedPassword: z.string().max(65536).optional(),
            sha256: z.string().regex(/^[a-f0-9]{64}$/)
          })
          .strict(),
        base.extend({ mode: z.literal('managed'), accountRef: id, proxyRef: id }).strict()
      ])
    )
    .max(256)
})

export type NamedAgentProfileRow = z.infer<typeof catalogSchema>[number]

export async function wrapperDigest(path: string): Promise<string> {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size > 1024 * 1024 * 1024) {
      throw new Error('invalid wrapper')
    }
    await access(path, constants.X_OK)
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(path)) {
      digest.update(chunk)
    }
    return digest.digest('hex')
  } catch {
    throw new Error('agent_profile_wrapper_unavailable')
  }
}

/** Only the authorized host supplies the catalog. Selection never accepts a command from the caller. */
export function namedAgentProfiles(executionHostId: ExecutionHostId, input: unknown) {
  const parsed = catalogSchema.safeParse(input)
  if (!parsed.success) {
    throw new Error('agent_profile_invalid_catalog')
  }
  const names = new Set<string>()
  const ids = new Set<string>()
  const entries = parsed.data.map((profile) => {
    const { profileId, name, enabled: _enabled, ...config } = profile
    const label = `${profile.baseAgent}/${name.toLowerCase()}`
    if (names.has(label) || ids.has(profileId)) {
      throw new Error('agent_profile_duplicate')
    }
    names.add(label)
    ids.add(profileId)
    const identity =
      config.mode === 'wrapper'
        ? {
            ...(config.generation ? { generation: config.generation } : {}),
            baseAgent: config.baseAgent,
            mode: config.mode,
            executablePath: config.executablePath,
            sha256: config.sha256,
            ...(config.preferences?.env ? { env: config.preferences.env } : {}),
            ...(config.preferences?.args ? { args: config.preferences.args } : {})
          }
        : config
    const bindingRevision = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
    const binding = Object.freeze({ executionHostId, profileId, bindingRevision })
    return { profile, binding }
  })
  return {
    list: entries.map(({ profile: { name, baseAgent, enabled, mode }, binding }) => ({
      name,
      baseAgent,
      enabled,
      mode,
      binding
    })),
    async preflight(
      agent: TuiAgent,
      selection: AgentProfileBinding,
      previous?: AgentProfileBinding
    ) {
      const entry = entries.find(({ profile }) => profile.profileId === selection.profileId)
      if (!entry || entry.profile.baseAgent !== agent || !entry.profile.enabled) {
        throw new Error('agent_profile_unavailable')
      }
      const { profile, binding } = entry
      if (
        !sameAgentProfileBinding(binding, selection) ||
        (previous && !sameAgentProfileBinding(binding, previous))
      ) {
        throw new Error('agent_profile_binding_mismatch')
      }
      if (profile.mode === 'managed') {
        throw new Error('agent_profile_route_unverified')
      }
      if (process.platform !== 'darwin' || executionHostId !== 'local') {
        throw new Error('agent_profile_host_or_provider_unsupported')
      }
      if ((await wrapperDigest(profile.executablePath)) !== profile.sha256) {
        throw new Error('agent_profile_wrapper_changed')
      }
      const settings = {
        agentCmdOverrides: { [agent]: quoteStartupArg(profile.executablePath, 'posix') },
        agentPermissionDefault: 'own' as const
      }
      const chat =
        agent === 'codex'
          ? await resolveStructuredAgentCommandAsync(agent, settings)
          : { command: profile.executablePath, prefixArgs: [] }
      if (chat.command !== profile.executablePath || chat.prefixArgs.length > 0) {
        throw new Error('agent_profile_command_mismatch')
      }
      const terminal = buildAgentStartupPlan({
        ...resolveAgentStartupPlanInputs({
          agent,
          settings,
          platform: process.platform,
          shell: 'posix',
          isRemote: false
        }),
        prompt: '',
        allowEmptyPromptLaunch: true
      })
      if (!terminal) {
        throw new Error('agent_profile_terminal_unavailable')
      }
      return { binding, terminal, chat, preferences: profile.preferences, agent }
    }
  }
}
