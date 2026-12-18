import { join, resolve } from 'node:path'
import { parse } from 'smol-toml'
import { z } from 'zod'
import { resolveGrokHomeDir } from '../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { grokModelEfforts } from '../acp/acp-dialects/grok-model-catalog'
import { readLocalCatalogFile } from '../native-chat/agent-model-catalog/read-local-catalog-file'

const defaults = z.lazy(() =>
  z.object({
    models: z.object({
      default: z.string().optional(),
      default_reasoning_effort: z.string().optional()
    })
  })
)
const cache = z.lazy(() =>
  z.object({
    auth_method: z.literal('session'),
    origin: z.literal('https://cli-chat-proxy.grok.com/v1/models'),
    models: z.record(z.string(), z.unknown())
  })
)
const row = z.lazy(() =>
  z.object({
    info: z.object({
      id: z.string().trim().min(1),
      name: z.string().trim().min(1),
      hidden: z.literal(false),
      supports_reasoning_effort: z.boolean().optional(),
      reasoning_effort: z.string().nullish(),
      reasoning_efforts: z.array(z.unknown()).nullish()
    })
  })
)

export async function grokLocalModels(env: Record<string, string>) {
  const home = resolveGrokHomeDir(env)
  // Separate auth files can share one CLI cache. Never project that cache onto another login.
  if (
    !env.GROK_AUTH_PATH ||
    resolve(env.GROK_AUTH_PATH) !== join(home, 'auth.json') ||
    env.XAI_API_KEY ||
    env.GROK_API_KEY
  ) {
    return
  }
  const [settings, listing] = await Promise.all([
    readLocalCatalogFile(join(home, 'config.toml'), 1024 * 1024)
      .then((file) => file && defaults.parse(parse(file.text)).models)
      .catch(() => undefined),
    readLocalCatalogFile(join(home, 'models_cache.json'), 8 * 1024 * 1024)
      .then((file) => file && { rows: cache.parse(JSON.parse(file.text)).models, at: file.at })
      .catch(() => undefined)
  ])
  const model = settings?.default
  const models = Object.entries(listing?.rows ?? {}).flatMap(([key, raw]) => {
    const parsed = row.safeParse(raw)
    if (!parsed.success || parsed.data.info.id !== key) {
      return []
    }
    const { info } = parsed.data
    return [
      {
        id: info.id,
        label: info.name,
        isDefault: model === info.id,
        ...grokModelEfforts({
          _meta: {
            supportsReasoningEffort: info.supports_reasoning_effort,
            reasoningEffort: info.reasoning_effort ?? undefined,
            reasoningEfforts: info.reasoning_efforts ?? undefined
          }
        })
      }
    ]
  })
  return { model, effort: settings?.default_reasoning_effort, models, fetchedAt: listing?.at }
}
