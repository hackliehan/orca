import { translate } from '@/i18n/i18n'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'

// What a pick carries; other live rows (permission, mode) keep their own controls.
export const PICKED_IDS = new Set(['model', 'effort', 'fastMode', 'serviceTier'])

export const descriptorValue = (row: SessionOptionDescriptor): string | undefined =>
  row.kind.type === 'boolean'
    ? String(row.kind.currentValue)
    : (row.fallbackModel ?? row.kind.currentValue)

function syntheticLiveOptionRow(
  id: string,
  transport: SessionOptionDescriptor['transport']
): SessionOptionDescriptor | null {
  if (id === 'effort') {
    return {
      id: 'effort',
      label: translate('profiles.effort', 'Effort'),
      category: 'thought_level',
      kind: { type: 'select', choices: [] },
      valueSource: 'unknown',
      transport,
      settable: true
    }
  }
  if (id === 'serviceTier') {
    return {
      id: 'serviceTier',
      label: translate('profiles.speed', 'Speed'),
      category: 'mode',
      kind: { type: 'select', choices: [] },
      valueSource: 'unknown',
      transport,
      settable: true
    }
  }
  if (id === 'fastMode') {
    return {
      id: 'fastMode',
      label: translate('profiles.fastMode', 'Fast mode'),
      category: 'mode',
      kind: { type: 'boolean', currentValue: false },
      valueSource: 'unknown',
      transport,
      settable: true
    }
  }
  return null
}

/** A pick of the running agent applied live, model first so its levels apply to it. When switching
 *  models, options offered by the target model (such as effort after Orchestrator) are preserved
 *  even if the previous model had no row for them. */
export function liveHarnessPick(
  picked: Record<string, string> | undefined,
  live: readonly SessionOptionDescriptor[]
): [SessionOptionDescriptor, SessionOptionValue][] {
  const modelRow = live.find((candidate) => candidate.id === 'model')
  const modelChanged = Boolean(
    picked?.model &&
    modelRow?.settable &&
    !modelRow.action &&
    (modelRow.valueSource === 'unknown' ||
      modelRow.valueSource === 'default' ||
      descriptorValue(modelRow) !== picked.model)
  )
  return Object.entries(picked ?? {})
    .filter(([id]) => PICKED_IDS.has(id))
    .sort(([a], [b]) => Number(b === 'model') - Number(a === 'model'))
    .flatMap(([id, value]) => {
      const existing = live.find((candidate) => candidate.id === id)
      const row =
        existing ??
        (modelChanged && modelRow?.settable && !modelRow.action
          ? syntheticLiveOptionRow(id, modelRow.transport)
          : null)
      if (!row?.settable || row.action) {
        return []
      }
      const sameValue =
        row.valueSource !== 'unknown' &&
        row.valueSource !== 'default' &&
        descriptorValue(row) === value
      if (sameValue && !(modelChanged && id === 'effort')) {
        return []
      }
      return [[row, row.kind.type === 'boolean' ? value === 'true' : value]]
    })
}
