export type AntigravityOrchestratorPreset = {
  id: string
  label: string
  presetLabel: string
}

const ORCHESTRATOR_LABEL_RE = /^Orchestrator\s*\(([^()]+)\)$/i

function fallbackPresetLabel(id: string, label: string): string {
  const fromLabel = /\(([^()]+)\)$/.exec(label)?.[1]?.trim()
  if (fromLabel) {
    return fromLabel
  }
  if (id === 'gemini-pro-orchestrator') {
    return 'Carbon'
  }
  if (id.startsWith('gemini-pro-orchestrator-')) {
    const suffix = id.slice('gemini-pro-orchestrator-'.length)
    return suffix ? suffix[0]!.toUpperCase() + suffix.slice(1) : label
  }
  return label
}

export function parseAntigravityOrchestratorPreset(model: {
  id: string
  label: string
}): AntigravityOrchestratorPreset | null {
  const isOrchestratorId =
    model.id === 'gemini-pro-orchestrator' || model.id.startsWith('gemini-pro-orchestrator-')
  const labelMatch = ORCHESTRATOR_LABEL_RE.exec(model.label.trim())
  if (!isOrchestratorId && !labelMatch) {
    return null
  }
  return {
    id: model.id,
    label: model.label,
    presetLabel: labelMatch?.[1]?.trim() || fallbackPresetLabel(model.id, model.label)
  }
}

export function extractAntigravityOrchestratorPresets(
  agent: string,
  models: readonly { id: string; label: string }[]
): {
  presets: AntigravityOrchestratorPreset[]
  presetIds: ReadonlySet<string>
} | null {
  if (agent !== 'antigravity') {
    return null
  }
  const presets: AntigravityOrchestratorPreset[] = []
  const presetIds = new Set<string>()
  for (const model of models) {
    const parsed = parseAntigravityOrchestratorPreset(model)
    if (parsed && !presetIds.has(parsed.id)) {
      presets.push(parsed)
      presetIds.add(parsed.id)
    }
  }
  return presets.length >= 2 ? { presets, presetIds } : null
}

export function collapseAntigravityOrchestratorRows<
  T extends { id: string; label: string; description?: string }
>(
  agent: string,
  rows: readonly T[],
  currentModel: string | undefined
): {
  rows: (T & { detail?: string; keywords?: readonly string[] })[]
  presets: AntigravityOrchestratorPreset[]
  activePreset: AntigravityOrchestratorPreset | null
} {
  const extracted = extractAntigravityOrchestratorPresets(agent, rows)
  if (!extracted) {
    return { rows: [...rows], presets: [], activePreset: null }
  }
  const { presets, presetIds } = extracted
  const activePreset = presets.find((preset) => preset.id === currentModel) ?? null
  const representative = activePreset ?? presets[0]!
  const keywords = [
    'Orchestrator',
    ...presets.flatMap((preset) => [preset.label, preset.presetLabel, preset.id])
  ]
  const collapsed: (T & { detail?: string; keywords?: readonly string[] })[] = []
  let inserted = false
  for (const row of rows) {
    if (!presetIds.has(row.id)) {
      collapsed.push(row)
      continue
    }
    if (inserted) {
      continue
    }
    inserted = true
    collapsed.push({
      ...row,
      id: representative.id,
      label: 'Orchestrator',
      ...(activePreset ? { detail: activePreset.presetLabel } : {}),
      keywords
    })
  }
  return { rows: collapsed, presets, activePreset }
}
