import { expect, it } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { harness, HOME, record } from './agent-model-catalog-account-list-test-support'
import { resolveAgentModelCatalogReadRecords } from './agent-model-catalog-running-account'
import { AgentModelCatalogUnavailableError } from './agent-model-catalog-unavailable'

it.each(['claude', 'codex'] as const)(
  '%s: live reads omit a held notSignedIn while at-rest reads and non-auth unavailability still report it',
  async (agent) => {
    const saved = record('a', agent)
    const view = agentSessionConversationView(saved)
    let liveHome: typeof HOME | undefined = HOME
    const scopeDeps = {
      getConversation: (id: string) => (id === 'a' ? view : undefined),
      getRecord: (id: string) => (id === 'a' ? saved : undefined),
      drivesRecord: () => true,
      liveAccountHome: () => liveHome,
      launchAccountHome: async () => HOME
    }

    let error = new AgentModelCatalogUnavailableError({ reason: 'notSignedIn', account: 'managed' })
    const { read, service } = harness(agent, {
      getConversation: scopeDeps.getConversation,
      getRecord: scopeDeps.getRecord,
      probes: {
        [agent]: async () => {
          throw error
        }
      }
    })

    // Live read on a running agent whose account folder probes signed out reports no notSignedIn.
    const liveRecords = await resolveAgentModelCatalogReadRecords(scopeDeps, {
      agent,
      sessionId: 'a'
    })
    expect(liveRecords?.live).toBe(true)
    const liveAnswer = await read('a', { records: liveRecords, waitForListing: true })
    expect(liveAnswer.unavailable).toBeUndefined()

    // Once the agent is at rest, the same held notSignedIn is reported for the launch account.
    liveHome = undefined
    const atRestRecords = await resolveAgentModelCatalogReadRecords(scopeDeps, {
      agent,
      sessionId: 'a'
    })
    expect(atRestRecords?.live).toBe(false)
    const atRestAnswer = await read('a', { records: atRestRecords, waitForListing: true })
    expect(atRestAnswer.unavailable).toEqual({ reason: 'notSignedIn', account: 'managed' })

    // Non-auth unavailability (cliMissing) still reports even on a live read.
    liveHome = HOME
    error = new AgentModelCatalogUnavailableError({ reason: 'cliMissing' })
    const liveMissingRecords = await resolveAgentModelCatalogReadRecords(scopeDeps, {
      agent,
      sessionId: 'a'
    })
    const liveMissingAnswer = await service.read({
      agent,
      sessionId: 'a',
      records: liveMissingRecords,
      relist: true,
      waitForListing: true
    })
    expect(liveMissingAnswer.unavailable).toEqual({ reason: 'cliMissing' })
  }
)

it('keeps wrapper chats out of the default Codex catalog at rest and while live', async () => {
  const saved = record('a')
  const profile = {
    ...saved,
    codexProfile: {
      binding: {
        executionHostId: 'local' as const,
        profileId: '6f1c2a54-0d4e-4c55-9a7e-2b8f0c1d3e4a',
        bindingRevision: 'a'.repeat(64)
      },
      accountDigest: 'b'.repeat(64)
    }
  }
  // Unwritable wrapper chats never read the default catalog.
  for (const live of [undefined, HOME]) {
    const result = await resolveAgentModelCatalogReadRecords(
      {
        getConversation: () => agentSessionConversationView(profile),
        getRecord: () => undefined,
        drivesRecord: () => true,
        liveAccountHome: () => live
      },
      { agent: 'codex', sessionId: 'a' }
    )
    expect(result).toBeNull()
  }
  // Writable wrapper chats never invoke the default Codex probe when resolveInstance is absent.
  let defaultProbeCalled = false
  const { read } = harness('codex', {
    getConversation: () => agentSessionConversationView(profile),
    getRecord: () => profile,
    probes: {
      codex: async () => {
        defaultProbeCalled = true
        return {
          origin: 'probe',
          models: [{ id: 'default-cli-model', label: 'Default CLI', isDefault: true, efforts: [] }]
        }
      }
    }
  })
  const answer = await read('a', { waitForListing: true })
  expect(defaultProbeCalled).toBe(false)
  expect(answer.origin).toBe('unknown')
  expect(answer.profileScoped).toBe(true)
})
