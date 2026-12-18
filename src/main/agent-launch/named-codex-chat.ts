import { createHash } from 'node:crypto'
import { basename, isAbsolute } from 'node:path'
import { z } from 'zod'
import type {
  AgentProfileBinding,
  CodexProfileIdentity
} from '../../shared/agent-launch/contracts/named-agent-profile'
import type { CodexAppServerConnection } from '../codex/app-server/codex-app-server-connection-types'
import { spawnCodexAppServerConnection } from '../codex/app-server/codex-app-server-connection'
import { initializeCodexAppServerConnection } from '../codex/app-server/codex-app-server-handshake'
import { reserveProfileConnection } from './named-codex-connection-registry'
import {
  localProfileDirectory,
  preflightLocalProfile,
  prepareInstance
} from './named-agent-profile-store'
import { CODEX_WRAPPER_ENV_TO_DELETE } from './named-codex-terminal'

export function profileConnectError(command: string, error: unknown): Error {
  if (error instanceof Error && /\bagent_profile_[a-z_]+\b/.test(error.message)) {
    return error
  }
  return new Error(`agent_profile_connect_failed:${basename(command)}`, { cause: error })
}

type Reader = Pick<CodexAppServerConnection, 'request'>
const timeoutMs = 20000

export function profileEnvironment(env: Record<string, string>) {
  const clean = { ...env }
  for (const name of CODEX_WRAPPER_ENV_TO_DELETE) {
    delete clean[name]
  }
  return clean
}

function homeFromHandshake(init: unknown) {
  const result = z.object({ codexHome: z.string().refine(isAbsolute) }).safeParse(init)
  if (!result.success) {
    throw new Error('agent_profile_home_unknown')
  }
  return result.data.codexHome
}

async function accountDigest(connection: Reader, binding: AgentProfileBinding) {
  const reply = await connection.request('account/read', { refreshToken: false }, { timeoutMs })
  const parsed = z
    .object({
      account: z.discriminatedUnion('type', [
        z.object({
          type: z.literal('chatgpt'),
          email: z.string().trim().min(1),
          workspaceName: z.string().nullish()
        }),
        z.object({
          type: z.literal('apiKey')
        })
      ])
    })
    .safeParse(reply)
  if (!parsed.success) {
    throw new Error('agent_profile_account_unknown')
  }
  const key =
    parsed.data.account.type === 'chatgpt'
      ? [
          binding.profileId,
          parsed.data.account.email.toLowerCase(),
          parsed.data.account.workspaceName
        ]
      : [binding.profileId, 'apiKey']
  return createHash('sha256').update(JSON.stringify(key)).digest('hex')
}

// Only a launch may run the script. A new chat pins the CLI's own answer before founding.
export async function identifyCodexProfile(
  binding: AgentProfileBinding,
  cwd: string,
  env: Record<string, string>
) {
  const lease = reserveProfileConnection(await localProfileDirectory(), { binding })
  try {
    const { chat, preferences } = await prepareInstance(binding, 'codex')
    lease.check()
    const connection = await spawnCodexAppServerConnection({
      command: chat.command,
      args: ['app-server'],
      cwd,
      env: profileEnvironment({ ...env, ...preferences?.env }),
      envToDelete: CODEX_WRAPPER_ENV_TO_DELETE
    }).catch((error) => {
      throw profileConnectError(chat.command, error)
    })
    lease.attach(connection)
    let result
    let closed
    try {
      const init = await initializeCodexAppServerConnection(connection, timeoutMs).catch(
        (error) => {
          throw profileConnectError(chat.command, error)
        }
      )
      const path = homeFromHandshake(init)
      lease.check()
      const digest = await accountDigest(connection, binding).catch((error) => {
        throw profileConnectError(chat.command, error)
      })
      await preflightLocalProfile(binding)
      lease.check()
      result = {
        accountHome: { variable: 'CODEX_HOME', path },
        codexProfile: { binding, accountDigest: digest }
      }
    } finally {
      closed = await lease.close()
    }
    lease.checkActive()
    if (!closed) {
      throw new Error('agent_profile_probe_exit_unproven')
    }
    return result
  } finally {
    lease.release()
  }
}

export async function checkCodexProfile(
  connection: Reader,
  profile: CodexProfileIdentity,
  opened?: { init: unknown; home: string | null }
) {
  await preflightLocalProfile(profile.binding)
  if (opened && homeFromHandshake(opened.init) !== opened.home) {
    throw new Error('agent_profile_home_mismatch')
  }
  if ((await accountDigest(connection, profile.binding)) !== profile.accountDigest) {
    throw new Error('agent_profile_account_mismatch')
  }
  await preflightLocalProfile(profile.binding)
}
