import { join } from 'node:path'
import { z } from 'zod'
import {
  readAgentConfigText,
  createAgentConfig,
  writeAgentConfigIfUnchanged
} from '../mcp-servers/agent-configs/agent-config-file-write'

const DEFAULT_PROFILE_FILE = 'named-agent-default.json'

const defaultSchema = z.lazy(() =>
  z
    .object({
      defaultProfileId: z.string().uuid().nullable()
    })
    .strict()
)

async function readDefaultFile(directory: string): Promise<{
  raw: string | null
  defaultProfileId: string | null
}> {
  const filePath = join(directory, DEFAULT_PROFILE_FILE)
  let raw: string | null
  try {
    raw = await readAgentConfigText(filePath)
  } catch {
    throw new Error('agent_profile_read_failed')
  }
  if (raw === null) {
    return { raw, defaultProfileId: null }
  }
  try {
    const parsed = defaultSchema.parse(JSON.parse(raw))
    return { raw, defaultProfileId: parsed.defaultProfileId }
  } catch {
    throw new Error('agent_profile_invalid_catalog')
  }
}

export async function readDefaultProfileId(directory: string) {
  return (await readDefaultFile(directory)).defaultProfileId
}

export async function writeDefaultProfileId(directory: string, defaultProfileId: string | null) {
  const { raw } = await readDefaultFile(directory)
  const filePath = join(directory, DEFAULT_PROFILE_FILE)
  let written: boolean
  try {
    const data = JSON.stringify({ defaultProfileId })
    written =
      raw === null
        ? await createAgentConfig(filePath, data)
        : await writeAgentConfigIfUnchanged(filePath, data, raw)
  } catch {
    throw new Error('agent_profile_write_failed')
  }
  if (!written) {
    throw new Error('agent_profile_write_conflict')
  }
}
