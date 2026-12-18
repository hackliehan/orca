import { grokLocalModels } from '../../grok/grok-local-models'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  codexCatalogHome,
  codexLocalModels
} from '../../codex/structured/catalog/codex-local-models'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import { AgentModelCatalogStore, type AgentModelCatalogProbe } from './agent-model-catalog-store'

async function tempHome() {
  const dir = await mkdtemp(join(tmpdir(), 'orca-named-catalog-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

it('only shared harness wrappers inherit the system Codex directory', () => {
  const shared = { codexHome: null, isHarnessProxyWrapper: true, isolated: false }
  expect(codexCatalogHome(shared, tmpdir())).toBe(join(tmpdir(), '.codex'))
  expect(codexCatalogHome({ ...shared, isolated: true }, tmpdir())).toBeNull()
  expect(codexCatalogHome({ ...shared, isHarnessProxyWrapper: false }, tmpdir())).toBeNull()
  expect(codexCatalogHome({ ...shared, codexHome: '/pinned' }, '/user')).toBe('/pinned')
})

it('keeps CLI defaults and visible models local to their own home', async () => {
  const dir = await tempHome()
  await writeFile(join(dir, 'config.toml'), 'model = "local"\nmodel_reasoning_effort = "low"\n')
  await writeFile(
    join(dir, 'models_cache.json'),
    JSON.stringify({
      models: [
        { slug: 'local', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }] },
        { slug: 'hidden', visibility: 'hide' }
      ]
    })
  )
  expect(await codexLocalModels(dir, true)).toMatchObject({
    model: 'local',
    effort: 'low',
    models: [{ id: 'local', isDefault: true, defaultEffort: 'low' }]
  })
  expect((await codexLocalModels(await tempHome(), true))?.models).toEqual([])
  await writeFile(join(dir, 'models_cache.json'), '{')
  expect(await codexLocalModels(dir, true)).toMatchObject({ model: 'local', models: [] })
})

it('reuses named lists after restart, isolates bindings and refreshes on demand or stamp change', async () => {
  const dir = await tempHome()
  let version = 'v1'
  let calls = 0
  let fail = false
  let local = false
  const row = (id: string) => ({ id, label: id, isDefault: true, efforts: [] })
  const probe: AgentModelCatalogProbe = Object.assign(
    async (): Promise<never> => {
      throw new Error('host default')
    },
    {
      resolveInstance: async () => ({
        identity: 'wrapper',
        inputStamp: version,
        local: local ? { model: 'local', models: [row('local')] } : undefined,
        run: async () => {
          calls++
          if (fail) {
            throw new Error('offline')
          }
          return { origin: 'probe' as const, models: [row(`remote-${calls}`)], complete: true }
        }
      })
    }
  )
  const start = async () => {
    const store = new AgentModelCatalogStore({ persistenceTtlMs: 0 })
    const db = createAgentModelCatalogFilePersistence(dir)
    await store.attachPersistence(db)
    const service = createAgentModelCatalogService({
      store,
      getConversation: () => undefined,
      getRecord: () => undefined,
      drivesRecord: () => true,
      resolveAccountHome: async () => ({ variable: 'TEST', path: dir }),
      probes: { antigravity: probe }
    })
    onTestFinished(async () => {
      await service.stop()
      await db.close()
    })
    return { service, store }
  }
  const params = {
    agent: 'antigravity',
    waitForListing: true,
    profileBinding: { executionHostId: 'local' as const, profileId: 'a', bindingRevision: '1' }
  }
  const first = await start()
  await first.service.read(params)
  await first.store.flushPersistence()
  expect(calls).toBe(1)
  const { service } = await start()
  expect(await service.read(params)).toMatchObject({ models: [{ id: 'remote-1' }] })
  expect(calls).toBe(1)
  local = true
  const other = { ...params, profileBinding: { ...params.profileBinding, profileId: 'b' } }
  expect(await service.read(other)).toMatchObject({ models: [{ id: 'local' }] })
  expect(calls).toBe(1)
  expect(await service.read({ ...other, relist: true })).toMatchObject({
    models: [{ id: 'remote-2' }]
  })
  version = 'v2'
  expect(await service.read(params)).toMatchObject({ models: [{ id: 'remote-3' }] })
  fail = true
  expect(await service.read({ ...params, relist: true })).toMatchObject({
    listingFailed: true,
    models: [{ id: 'remote-3' }]
  })
})

it('supplements partial Grok ACP menus from the matching CLI home without changing the default', async () => {
  const dir = await tempHome()
  const env = { GROK_HOME: dir, GROK_AUTH_PATH: join(dir, 'auth.json') }
  await writeFile(
    join(dir, 'config.toml'),
    '[models]\ndefault = "grok-4.6"\ndefault_reasoning_effort = "high"\n'
  )
  const info = {
    id: 'grok-4.7',
    name: 'Grok 4.7',
    hidden: false,
    supports_reasoning_effort: true,
    reasoning_efforts: ['high', 'xhigh']
  }
  await writeFile(
    join(dir, 'models_cache.json'),
    JSON.stringify({
      auth_method: 'session',
      origin: 'https://cli-chat-proxy.grok.com/v1/models',
      models: {
        'grok-4.7': { info, api_key: 'secret' },
        private: { info: { ...info, id: 'private', hidden: true } }
      }
    })
  )
  expect(
    await grokLocalModels({ ...env, GROK_AUTH_PATH: join(dir, 'auth-other.json') })
  ).toBeUndefined()
  const local = await grokLocalModels(env)
  expect(JSON.stringify(local)).not.toContain('secret')
  const probe: AgentModelCatalogProbe = Object.assign(
    async (): Promise<never> => {
      throw new Error('host')
    },
    {
      resolveInstance: async () => ({
        identity: 'grok',
        inputStamp: 'v1',
        local,
        run: async () => ({
          origin: 'probe' as const,
          models: [{ id: 'grok-4.6', label: 'Grok 4.6', isDefault: true, efforts: [] }]
        })
      })
    }
  )
  const service = createAgentModelCatalogService({
    store: new AgentModelCatalogStore(),
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => ({ variable: 'GROK_HOME', path: dir }),
    probes: { grok: probe }
  })
  onTestFinished(() => service.stop())
  const params = {
    agent: 'grok',
    waitForListing: true,
    profileBinding: { executionHostId: 'local' as const, profileId: 'g', bindingRevision: '1' }
  }
  await service.read({ ...params, relist: true })
  expect(await service.read(params)).toMatchObject({
    instanceDefault: { model: 'grok-4.6', effort: 'high' },
    models: [
      { id: 'grok-4.7', efforts: [{ value: 'high' }, { value: 'xhigh' }] },
      { id: 'grok-4.6' }
    ]
  })
  expect(await service.read({ ...params, verifiedOnly: true })).toMatchObject({
    models: [{ id: 'grok-4.6' }]
  })
})
