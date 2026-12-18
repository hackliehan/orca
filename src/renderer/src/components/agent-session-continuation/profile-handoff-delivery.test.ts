import { describe, expect, it } from 'vitest'
import { buildHandoffText, chooseInitialProfile } from './profile-handoff-delivery'
import type { AgentSessionContinuationRequest } from '../../../../shared/agent-session/conversation-context/agent-session-continuation'
import type { CodexProfile } from '../agent/use-named-codex-profiles'

function makeProfile(
  id: string,
  baseAgent: CodexProfile['baseAgent'],
  enabled = true
): CodexProfile {
  return {
    baseAgent,
    name: id,
    command: `/usr/local/bin/${id}`,
    enabled,
    supportsChat: true,
    binding: { executionHostId: 'local', profileId: id, bindingRevision: '1' }
  }
}

function makeRequest(
  source: Partial<AgentSessionContinuationRequest['source']>
): AgentSessionContinuationRequest {
  return {
    worktreeId: 'wt-1',
    workspacePath: '/repo',
    launchSource: 'terminal_context_menu',
    source: {
      sourceAgent: 'codex',
      capturedText: '',
      transcriptPath: '/tmp/session.jsonl',
      sourceWorkingDirectory: '/repo/sub',
      sourceLabel: 'pane-1',
      ...source
    }
  }
}

describe('profile-handoff-delivery', () => {
  it('preserves transcriptPath for terminal handoffs with empty capturedText', () => {
    const request = makeRequest({ capturedText: '', transcriptPath: '/tmp/session.jsonl' })
    const focused = buildHandoffText(request, 'focused', true)
    const full = buildHandoffText(request, 'full', true)
    expect(focused).toContain('/tmp/session.jsonl')
    expect(focused).toContain('/repo/sub')
    expect(full).toContain('Read the complete original session transcript from this path')
    expect(buildHandoffText(request, 'focused', false)).toBe('')
  })

  it('strips transcriptPath and source metadata when includeMetadata is false', () => {
    const request = makeRequest({
      sourceKind: 'chat',
      capturedText: 'User: fix bug\nAssistant: done',
      transcriptPath: '/tmp/chat.md',
      sourceWorkingDirectory: '/secret/work',
      sourceLabel: 'tab-9'
    })
    const stripped = buildHandoffText(request, 'full', false)
    expect(stripped).toContain('User: fix bug')
    expect(stripped).not.toContain('/tmp/chat.md')
    expect(stripped).not.toContain('/secret/work')
    expect(stripped).not.toContain('tab-9')
  })

  it('chooses defaultProfileId first, else same agent or first enabled', () => {
    const profiles = [
      makeProfile('claude-a', 'claude'),
      makeProfile('codex-us', 'codex'),
      makeProfile('agy-jose', 'antigravity')
    ]
    expect(chooseInitialProfile(profiles, 'agy-jose', 'codex', false)?.name).toBe('agy-jose')
    expect(chooseInitialProfile(profiles, null, 'codex', false)?.name).toBe('codex-us')
    expect(chooseInitialProfile(profiles, null, 'codex', true)?.name).toBe('claude-a')
  })
})
