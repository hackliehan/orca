import type { ResolvedWrapperEnvironment } from '../../../agent-launch/named-agent-profile-wrapper-env'
import { readLocalCatalogFile } from '../../../native-chat/agent-model-catalog/read-local-catalog-file'
import { isAbsolute, join } from 'node:path'
import { readCodexTopLevelString } from '../../configuration/toml/config-toml-top-level-string'
import { z } from 'zod'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'

const cacheRow = z.lazy(() =>
  z.object({
    slug: z.string().trim().min(1),
    display_name: z.string().optional(),
    visibility: z.literal('list'),
    default_reasoning_level: z.string().optional(),
    supported_reasoning_levels: z.array(z.object({ effort: z.string().min(1) })).default([])
  })
)

export function codexCatalogHome(
  wrapper: Pick<ResolvedWrapperEnvironment, 'codexHome' | 'isHarnessProxyWrapper' | 'isolated'>,
  home: string | undefined
) {
  if (wrapper.codexHome) {
    return wrapper.codexHome
  }
  return wrapper.isHarnessProxyWrapper && !wrapper.isolated && home && isAbsolute(home)
    ? join(home, '.codex')
    : null
}

// CLI files are picker hints only. They never authorize a launch or certify account membership.
export async function codexLocalModels(home: string | null, readList: boolean) {
  if (!home || !isAbsolute(home)) {
    return
  }
  const config = await readLocalCatalogFile(join(home, 'config.toml'), 1024 * 1024).catch(
    () => undefined
  )
  const setting = (key: string) => config && readCodexTopLevelString(config.text, key)?.trim()
  const model = setting('model')
  const effort = setting('model_reasoning_effort')
  const customCatalog = setting('model_catalog_json') || setting('model_provider')
  const cache =
    readList &&
    !customCatalog &&
    (await readLocalCatalogFile(join(home, 'models_cache.json'), 8 * 1024 * 1024).catch(
      () => undefined
    ))
  const models: AgentSessionModelOption[] = []
  if (cache) {
    let raw: unknown
    try {
      raw = JSON.parse(cache.text)
    } catch {
      return { model, effort, models, fetchedAt: 0 }
    }
    const rows = z.object({ models: z.array(z.unknown()) }).safeParse(raw)
    const seen = new Set<string>()
    for (const row of rows.data?.models ?? []) {
      const item = cacheRow.safeParse(row).data
      if (!item || seen.has(item.slug)) {
        continue
      }
      seen.add(item.slug)
      models.push({
        id: item.slug,
        label: item.display_name || item.slug,
        isDefault: item.slug === model,
        defaultEffort: item.slug === model && effort ? effort : item.default_reasoning_level,
        efforts: item.supported_reasoning_levels.map(({ effort: value }) => ({
          value,
          label: value.charAt(0).toUpperCase() + value.slice(1)
        }))
      })
    }
  }
  return { model, effort, models, fetchedAt: cache ? Math.floor(cache.at) : 0 }
}
