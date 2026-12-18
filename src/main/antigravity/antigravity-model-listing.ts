import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  ANTIGRAVITY_ACP_DIALECT,
  antigravityModelChoices
} from '../acp/acp-dialects/antigravity-dialect'
import { acpModelMenuModels } from '../acp/options/acp-model-menu'

/** `agy models` prints "<id>\t<name>" per model and level; the menu is the one a chat builds. */
export function parseAgyModelListing(stdout: string): AgentSessionModelOption[] {
  const availableModels = stdout.split(/\r?\n/).flatMap((line) => {
    const [modelId, name, ...extra] = line.split('\t').map((field) => field.trim())
    return modelId && name && extra.length === 0 ? [{ modelId, name }] : []
  })
  const options = antigravityModelChoices(availableModels).map(({ id, label }) => ({
    value: id,
    name: label
  }))
  return acpModelMenuModels({
    dialect: ANTIGRAVITY_ACP_DIALECT,
    modelOption: { type: 'select', id: 'model', name: 'Model', currentValue: '', options },
    effortOption: null,
    state: { availableModels, currentModelId: '' },
    currentModel: undefined
  })
}

/** Display seed for personal Google profiles without a saved listing. Never used for verification. */
export function agyOfflineModels(): AgentSessionModelOption[] {
  return parseAgyModelListing(
    [
      ...['Neon', 'Carbon', 'Hydrogen'].flatMap((name) =>
        ['Low', 'Medium', 'High', ...(name === 'Carbon' ? [] : ['XHigh'])].map(
          (level) =>
            `gemini-4-${name.toLowerCase()}-${level.toLowerCase()}\tGemini 4 ${name} (${level})`
        )
      ),
      'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
      'gemini-pro-orchestrator\tOrchestrator (Carbon)',
      'gemini-pro-orchestrator-argon\tOrchestrator (Argon)',
      ...['Opus', 'Sonnet'].flatMap((name) =>
        ['Low', 'Medium', 'High'].map(
          (level) =>
            `claude-${name.toLowerCase()}-5-5-${level.toLowerCase()}\tClaude ${name} 5.5 (${level})`
        )
      )
    ].join('\n')
  )
}
