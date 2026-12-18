import { describe, expect, it } from 'vitest'
import {
  collapseAntigravityOrchestratorRows,
  extractAntigravityOrchestratorPresets,
  parseAntigravityOrchestratorPreset
} from './antigravity-orchestrator-presets'

const SAMPLE_AGY_MODELS = [
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
  { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)' }
]

describe('antigravity-orchestrator-presets', () => {
  it('parses official ACP orchestrator preset ids and labels', () => {
    expect(parseAntigravityOrchestratorPreset(SAMPLE_AGY_MODELS[0]!)).toBeNull()
    expect(parseAntigravityOrchestratorPreset(SAMPLE_AGY_MODELS[2]!)).toEqual({
      id: 'gemini-pro-orchestrator-neon',
      label: 'Orchestrator (Neon)',
      presetLabel: 'Neon'
    })
    expect(parseAntigravityOrchestratorPreset(SAMPLE_AGY_MODELS[3]!)).toEqual({
      id: 'gemini-pro-orchestrator',
      label: 'Orchestrator (Carbon)',
      presetLabel: 'Carbon'
    })
  })

  it('merges multiple AGY orchestrator presets into one row while preserving active preset id and search keywords', () => {
    const collapsed = collapseAntigravityOrchestratorRows(
      'antigravity',
      SAMPLE_AGY_MODELS,
      'gemini-pro-orchestrator'
    )
    expect(collapsed.rows.map((row) => [row.id, row.label, row.detail])).toEqual([
      ['gemini-4-neon', 'Gemini 4 Neon', undefined],
      ['gemini-4-carbon', 'Gemini 4 Carbon', undefined],
      ['gemini-pro-orchestrator', 'Orchestrator', 'Carbon']
    ])
    expect(collapsed.activePreset?.id).toBe('gemini-pro-orchestrator')
    expect(collapsed.presets.map((p) => p.presetLabel)).toEqual(['Neon', 'Carbon', 'Argon'])
    expect(collapsed.rows[2]?.keywords).toContain('Argon')
    expect(collapsed.rows[2]?.keywords).toContain('Orchestrator (Neon)')
  })

  it('leaves non-AGY agents and single-preset lists untouched', () => {
    expect(extractAntigravityOrchestratorPresets('claude', SAMPLE_AGY_MODELS)).toBeNull()
    expect(
      extractAntigravityOrchestratorPresets('antigravity', SAMPLE_AGY_MODELS.slice(0, 3))
    ).toBeNull()
  })
})
