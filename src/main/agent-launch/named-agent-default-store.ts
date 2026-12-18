import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { writeFileAtomicallyIfUnchanged } from '../filesystem/atomic-file-publication'

const DEFAULT_PROFILE_FILE = 'named-agent-default.json'

const defaultSchema = z
  .object({
    defaultProfileId: z.string().uuid().nullable()
  })
  .strict()

function readDefaultFile(directory: string): {
  raw: string | null
  defaultProfileId: string | null
} {
  const filePath = join(directory, DEFAULT_PROFILE_FILE)
  let raw: string | null
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error('agent_profile_read_failed')
    }
    return { raw: null, defaultProfileId: null }
  }
  try {
    const parsed = defaultSchema.parse(JSON.parse(raw))
    return { raw, defaultProfileId: parsed.defaultProfileId }
  } catch {
    throw new Error('agent_profile_invalid_catalog')
  }
}

export function readDefaultProfileId(directory: string): string | null {
  return readDefaultFile(directory).defaultProfileId
}

export function writeDefaultProfileId(directory: string, defaultProfileId: string | null): void {
  const { raw } = readDefaultFile(directory)
  const filePath = join(directory, DEFAULT_PROFILE_FILE)
  let written: boolean
  try {
    written = writeFileAtomicallyIfUnchanged(filePath, raw, JSON.stringify({ defaultProfileId }), {
      mode: 0o600
    })
  } catch {
    throw new Error('agent_profile_write_failed')
  }
  if (!written) {
    throw new Error('agent_profile_write_conflict')
  }
}
