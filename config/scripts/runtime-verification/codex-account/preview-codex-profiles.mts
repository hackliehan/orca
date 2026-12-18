import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  namedAgentProfiles,
  wrapperDigest
} from '../../../../src/main/agent-launch/named-agent-profiles'

// Read-only preview: the optional file contains host-owned definitions, never a launch request.
const file = process.argv[2]
const definitions: unknown = file
  ? JSON.parse(await readFile(file, 'utf8'))
  : await Promise.all(
      ['us', 'jose'].map(async (suffix) => {
        const profileId = `codex-${suffix}`
        const executablePath = join(homedir(), '.local', 'bin', profileId)
        return {
          profileId,
          name: profileId,
          baseAgent: 'codex',
          enabled: true,
          mode: 'wrapper',
          executablePath,
          sha256: await wrapperDigest(executablePath)
        }
      })
    )
const catalog = namedAgentProfiles('local', definitions)
for (const { name, baseAgent, binding } of catalog.list) {
  try {
    const plan = await catalog.preflight(baseAgent, binding)
    console.log(
      JSON.stringify({
        name,
        binding,
        terminal: plan.terminal.launchCommand,
        chatProgram: plan.chat.command
      })
    )
  } catch (error) {
    process.exitCode = 1
    const reason =
      error instanceof Error && /^agent_profile_\w+$/.test(error.message)
        ? error.message
        : 'agent_profile_preflight_failed'
    console.error(JSON.stringify({ name, reason }))
  }
}
