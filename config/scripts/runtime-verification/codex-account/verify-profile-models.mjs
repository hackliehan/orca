import assert from 'node:assert/strict'
import { readJsonLines, waitForCondition } from './verify-profile-desktop-stubs.mjs'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

async function sendPrompt(page, text) {
  const editor = page.locator('[data-native-chat-prompt-editor=true][contenteditable=true]:visible')
  await editor.click({ timeout: 6000 })
  await page.keyboard.insertText(text)
  await editor.press('Enter')
}

export async function verifyModels(page, rpc, openProfile, bin) {
  const grokHome = join(bin, '..', '..', '.grok')
  mkdirSync(grokHome, { recursive: true })
  writeFileSync(
    join(grokHome, 'config.toml'),
    '[models]\ndefault = "grok-4.6"\ndefault_reasoning_effort = "high"\n'
  )
  const grokIds = ['grok-4.7', 'grok-4.7-build-fast', 'grok-4.6']
  writeFileSync(
    join(grokHome, 'models_cache.json'),
    JSON.stringify({
      auth_method: 'session',
      origin: 'https://cli-chat-proxy.grok.com/v1/models',
      models: Object.fromEntries(
        grokIds.map((id) => [
          id,
          {
            info: {
              id,
              name: id,
              hidden: false,
              supports_reasoning_effort: true,
              reasoning_efforts: ['high', 'xhigh']
            }
          }
        ])
      )
    })
  )
  const grok = join(bin, 'grok-local')
  writeFileSync(
    grok,
    '#!/bin/sh\n# harness-use-proxy\nTARGET=/usr/bin/false\nexec "$TARGET" "$@"\n',
    { mode: 0o700 }
  )
  await rpc('settings.mutateAgentProfiles', {
    type: 'save',
    name: 'grok-local',
    agent: 'grok',
    command: grok,
    preferences: { opensAs: 'chat' }
  })
  const grokProfile = (await rpc('settings.getAgentProfiles')).profiles.find(
    (p) => p.name === 'grok-local'
  )
  const grokMenu = await rpc('agentSession.modelCatalog', {
    agent: 'grok',
    profileBinding: grokProfile.binding,
    waitForListing: true
  })
  assert.deepEqual(
    grokMenu.models.map((m) => m.id),
    grokIds
  )
  assert.deepEqual(grokMenu.instanceDefault, { model: 'grok-4.6', effort: 'high' })
  console.log('PASS Grok offline 4.7, Fast and 4.6 High default')
  // 1. Named AGY with 3 Orchestrator presets + 2 leveled models
  const agyName = 'agy-models'
  const agyTrace = join(bin, 'agy-trace.jsonl')
  writeFileSync(
    join(bin, agyName),
    `#!${process.execPath}
const fs=require('fs')
const families={'gemini-4-neon':'Gemini 4 Neon','gemini-4-carbon':'Gemini 4 Carbon','gemini-pro-orchestrator-neon':'Orchestrator (Neon)','gemini-pro-orchestrator':'Orchestrator (Carbon)','gemini-pro-orchestrator-argon':'Orchestrator (Argon)'}
const levels={low:'Low',high:'High'}
const availableModels=Object.entries(families).flatMap(([id,label])=>id.includes('orchestrator')?[{modelId:id,name:label}]:Object.entries(levels).map(([k,v])=>({modelId:id+'-'+k,name:label+' ('+v+')'})))
if(process.argv.includes('--version')){console.log('1.5.32');process.exit()}
if(process.argv.includes('models')){for(const row of availableModels)console.log(row.modelId+'\\t'+row.name);process.exit()}
const state={model:'gemini-4-neon',thought_level:'low'}
function option(id,values){return {id,category:id,name:id,type:'select',currentValue:state[id],options:Object.entries(values).map(([value,name])=>({value,name}))}}
require('node:readline').createInterface({input:process.stdin}).on('line',raw=>{
 const {id,method,params}=JSON.parse(raw)
 if(id===undefined)return
 if(method==='session/set_config_option')state[params.configId]=params.value
 fs.appendFileSync(${JSON.stringify(agyTrace)},JSON.stringify({method,prompt:params?.prompt,...state})+'\\n')
 const configOptions=[option('model',families),...(state.model.includes('orchestrator')?[]:[option('thought_level',levels)])]
 const result=method==='initialize'?{protocolVersion:1,agentCapabilities:{loadSession:true}}:method==='session/prompt'?{stopReason:'end_turn'}:method==='session/set_config_option'?{configOptions}:{sessionId:'offline-agy-1',models:{currentModelId:'gemini-4-neon-low',availableModels},configOptions}
 console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
})
`,
    { mode: 0o700 }
  )
  await rpc('settings.mutateAgentProfiles', {
    type: 'save',
    name: agyName,
    agent: 'antigravity',
    command: join(bin, agyName),
    preferences: { opensAs: 'chat' }
  })
  const agyProfile = (await rpc('settings.getAgentProfiles')).profiles.find(
    (p) => p.name === agyName
  )
  // A harness wrapper must not start ACP merely to populate a cold handoff picker.
  const wrapper = join(bin, 'agy-offline')
  const marker = join(bin, 'agy-offline-started')
  writeFileSync(
    wrapper,
    `#!/bin/sh
# harness-use-proxy
TARGET="${join(bin, agyName)}"
touch "${marker}"
exec "$TARGET" "$@"
`,
    { mode: 0o700 }
  )
  await rpc('settings.mutateAgentProfiles', {
    type: 'save',
    name: 'agy-offline',
    agent: 'antigravity',
    command: wrapper,
    preferences: { opensAs: 'chat' }
  })
  const offline = (await rpc('settings.getAgentProfiles')).profiles.find(
    (p) => p.name === 'agy-offline'
  )
  const list = (extra = {}) =>
    rpc('agentSession.modelCatalog', {
      agent: 'antigravity',
      profileBinding: offline.binding,
      ...extra
    })
  const started = Date.now()
  const cold = await list({ waitForListing: true })
  assert.equal(cold.builtInModels, true)
  assert.deepEqual(
    cold.models.find((m) => m.id === 'gemini-4-neon').efforts.map((e) => e.value),
    ['low', 'medium', 'high', 'xhigh']
  )
  assert.deepEqual(
    cold.models.find((m) => m.id === 'claude-sonnet-5-5').efforts.map((e) => e.value),
    ['low', 'medium', 'high']
  )
  assert.equal(existsSync(marker), false)
  console.log('PASS cold AGY picker without CLI', Date.now() - started, 'ms')
  const refreshed = await list({ relist: true, waitForListing: true })
  assert.equal(existsSync(marker), true)
  assert.equal(refreshed.builtInModels, undefined)
  assert.deepEqual((await list()).models, refreshed.models)
  console.log('PASS AGY manual refresh and cache reuse')
  const {
    outcome: { sessionId: agySessionId }
  } = await openProfile(agyProfile, 'chat', '')
  await page.locator('[role=option][data-worktree-id]').first().click({ timeout: 7000 })
  await page
    .getByTestId('sortable-tab')
    .filter({ hasText: agyName })
    .first()
    .click({ timeout: 8000 })

  const pill = page.locator('button:visible:has([data-composer-label] [data-agent-icon])').last()
  await pill.click({ timeout: 5000 })
  // Three Orchestrator presets collapse into a single Orchestrator row
  const orchRow = page.getByRole('option', { name: /^Orchestrator/ }).last()
  await orchRow.waitFor({ timeout: 6000 })
  assert.equal(await page.getByRole('option', { name: /^Orchestrator/ }).count(), 1)
  await orchRow.click({ timeout: 5000 })
  const orchBar = page.locator('[data-antigravity-orchestrator-bar]')
  await orchBar.waitFor({ timeout: 5000 })
  for (const preset of ['Neon', 'Carbon', 'Argon']) {
    await orchBar.getByRole('button', { name: preset, exact: true }).waitFor({ timeout: 4000 })
  }
  await page.screenshot({
    path: join(process.cwd(), 'node_modules/.cache/agy-orchestrator-picker.png')
  })
  await orchBar.getByRole('button', { name: 'Carbon', exact: true }).click({ timeout: 5000 })
  await pill.getByText('Orchestrator (Carbon)').waitFor({ timeout: 5000 })
  console.log('PASS AGY Orchestrator merged row & preset bar verified')

  // Switch FROM Orchestrator (no effort!) -> Gemini 4 Carbon + High
  await page.getByRole('option', { name: 'Gemini 4 Carbon' }).last().click({ timeout: 6000 })
  await pill.getByText('Gemini 4 Carbon').waitFor({ timeout: 5000 })
  await delay(300)
  const slider = page.getByRole('slider').last()
  await slider.press('End', { timeout: 3000 })
  await delay(400)
  await page.keyboard.press('Escape')
  const savedAgyOpts = (await rpc('agentSession.options', { sessionId: agySessionId })).current
  assert.equal(savedAgyOpts.model, 'gemini-4-carbon')
  assert.equal(savedAgyOpts.effort, 'high')
  await sendPrompt(page, 'model-verification-1')
  await waitForCondition(() =>
    readJsonLines(agyTrace).some(
      (row) =>
        row.method === 'session/prompt' &&
        JSON.stringify(row.prompt).includes('model-verification-1')
    )
  )
  const turn1 = readJsonLines(agyTrace).find(
    (row) =>
      row.method === 'session/prompt' && JSON.stringify(row.prompt).includes('model-verification-1')
  )
  assert.equal(turn1.model, 'gemini-4-carbon')
  assert.equal(turn1.thought_level, 'high')
  console.log('PASS named AGY picker and first prompt', turn1)

  // Live mid-session switch: Carbon High -> Orchestrator (Carbon) -> Neon Low
  await pill.click({ timeout: 5000 })
  await page
    .getByRole('option', { name: /^Orchestrator/ })
    .last()
    .click({ timeout: 5000 })
  await orchBar.waitFor({ timeout: 5000 })
  await orchBar.getByRole('button', { name: 'Carbon', exact: true }).click({ timeout: 5000 })
  await pill.getByText('Orchestrator (Carbon)').waitFor({ timeout: 5000 })
  await page.keyboard.press('Escape')
  await sendPrompt(page, 'model-verification-2')
  await waitForCondition(() =>
    readJsonLines(agyTrace).some(
      (row) =>
        row.method === 'session/prompt' &&
        JSON.stringify(row.prompt).includes('model-verification-2')
    )
  )
  const turn2 = readJsonLines(agyTrace).find(
    (row) =>
      row.method === 'session/prompt' && JSON.stringify(row.prompt).includes('model-verification-2')
  )
  assert.equal(turn2.model, 'gemini-pro-orchestrator')
  console.log('PASS live AGY switch to Orchestrator (Carbon)', turn2)

  await pill.click({ timeout: 5000 })
  await page.getByRole('option', { name: 'Gemini 4 Neon' }).last().click({ timeout: 5000 })
  await pill.getByText('Gemini 4 Neon').waitFor({ timeout: 5000 })
  await delay(300)
  await page.getByRole('slider').last().press('Home', { timeout: 3000 })
  await delay(400)
  await page.keyboard.press('Escape')
  await sendPrompt(page, 'model-verification-3')
  await waitForCondition(() =>
    readJsonLines(agyTrace).some(
      (row) =>
        row.method === 'session/prompt' &&
        JSON.stringify(row.prompt).includes('model-verification-3')
    )
  )
  const turn3 = readJsonLines(agyTrace).find(
    (row) =>
      row.method === 'session/prompt' && JSON.stringify(row.prompt).includes('model-verification-3')
  )
  assert.equal(turn3.model, 'gemini-4-neon')
  assert.equal(turn3.thought_level, 'low')
  console.log('PASS live AGY switch from Orchestrator back to Gemini 4 Neon Low', turn3)

  // 2. Second same-type AGY profile with completely disjoint model catalog (no cross-leak)
  const agyOtherName = 'agy-other'
  writeFileSync(
    join(bin, agyOtherName),
    `#!${process.execPath}
const families={'gemini-4-hydrogen':'Gemini 4 Hydrogen'}
const levels={high:'High'}
const availableModels=[{modelId:'gemini-4-hydrogen-high',name:'Gemini 4 Hydrogen (High)'}]
if(process.argv.includes('--version')){console.log('1.5.32');process.exit()}
if(process.argv.includes('models')){for(const row of availableModels)console.log(row.modelId+'\\t'+row.name);process.exit()}
const state={model:'gemini-4-hydrogen',thought_level:'high'}
function option(id,values){return {id,category:id,name:id,type:'select',currentValue:state[id],options:Object.entries(values).map(([value,name])=>({value,name}))}}
require('node:readline').createInterface({input:process.stdin}).on('line',raw=>{
 const {id,method,params}=JSON.parse(raw)
 if(id===undefined)return
 if(method==='session/set_config_option')state[params.configId]=params.value
 const configOptions=[option('model',families),option('thought_level',levels)]
 const result=method==='initialize'?{protocolVersion:1,agentCapabilities:{loadSession:true}}:method==='session/prompt'?{stopReason:'end_turn'}:method==='session/set_config_option'?{configOptions}:{sessionId:'offline-agy-2',models:{currentModelId:'gemini-4-hydrogen-high',availableModels},configOptions}
 console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
})
`,
    { mode: 0o700 }
  )
  await rpc('settings.mutateAgentProfiles', {
    type: 'save',
    name: agyOtherName,
    agent: 'antigravity',
    command: join(bin, agyOtherName),
    preferences: { opensAs: 'chat' }
  })
  const agyOtherProfile = (await rpc('settings.getAgentProfiles')).profiles.find(
    (p) => p.name === agyOtherName
  )
  await openProfile(agyOtherProfile, 'chat', '')
  await page
    .getByTestId('sortable-tab')
    .filter({ hasText: agyOtherName })
    .first()
    .click({ timeout: 8000 })
  const otherPill = page
    .locator('button:visible:has([data-composer-label] [data-agent-icon])')
    .last()
  await otherPill.click({ timeout: 5000 })
  await page.getByRole('option', { name: 'Gemini 4 Hydrogen' }).last().waitFor({ timeout: 6000 })
  assert.equal(await page.getByRole('option', { name: 'Gemini 4 Carbon' }).count(), 0)
  await page.keyboard.press('Escape')
  console.log('PASS two AGY profiles keep disjoint catalogs with zero cross-profile leakage')

  // 3. Named Pi profile model catalog & switching
  const piName = 'pi-models'
  const piTrace = join(bin, 'pi-models.jsonl')
  const piSessions = join(bin, 'pi-sessions')
  mkdirSync(piSessions, { recursive: true })
  writeFileSync(
    join(bin, piName),
    `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const args = process.argv.slice(2)
if (args.includes('--version') || args.includes('-v')) { console.log('1.8.0'); process.exit(0) }
const idx = args.indexOf('--session')
const sessionFile = idx !== -1 && args[idx + 1] ? args[idx + 1] : path.join(${JSON.stringify(piSessions)}, 'pi-' + process.pid + '.jsonl')
if (!args.includes('--no-session') && !fs.existsSync(sessionFile)) {
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true })
  fs.writeFileSync(sessionFile, JSON.stringify({ type: 'session', version: 3, id: 'pi-' + process.pid, cwd: process.cwd() }) + '\\n')
}
const models = [
  { provider: 'openai', id: 'gpt-pi-alpha', name: 'Pi Alpha', reasoning: true },
  { provider: 'openai', id: 'gpt-pi-beta', name: 'Pi Beta', reasoning: true }
]
let current = models[0]
let thinkingLevel = 'low'
const write = (f) => process.stdout.write(JSON.stringify(f) + '\\n')
const reply = (req, data) => write({ ...(req.id ? { id: req.id } : {}), type: 'response', command: req.type, success: true, data })
fs.appendFileSync(${JSON.stringify(piTrace)}, JSON.stringify({ event: 'spawn', args }) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let req; try { req = JSON.parse(line) } catch { return }
  fs.appendFileSync(${JSON.stringify(piTrace)}, JSON.stringify({ event: 'req', type: req.type, model: req.modelId, level: req.level }) + '\\n')
  if (req.type === 'get_state') return reply(req, { sessionFile, model: current, thinkingLevel, isStreaming: false, isCompacting: false, pendingMessageCount: 0 })
  if (req.type === 'get_available_models') return reply(req, { models })
  if (req.type === 'get_commands') return reply(req, { commands: [] })
  if (req.type === 'get_entries') return reply(req, { entries: [] })
  if (req.type === 'get_session_stats') return reply(req, { tokens: { input: 10, output: 20, total: 30 } })
  if (req.type === 'set_model') {
    current = models.find((m) => m.provider === req.provider && m.id === req.modelId) ?? current
    fs.appendFileSync(${JSON.stringify(piTrace)}, JSON.stringify({ event: 'set_model', model: current.provider + '/' + current.id }) + '\\n')
    return reply(req, current)
  }
  if (req.type === 'set_thinking_level') {
    thinkingLevel = req.level
    fs.appendFileSync(${JSON.stringify(piTrace)}, JSON.stringify({ event: 'set_thinking_level', level: thinkingLevel }) + '\\n')
    return reply(req, { thinkingLevel })
  }
  if (req.type === 'prompt') {
    fs.appendFileSync(${JSON.stringify(piTrace)}, JSON.stringify({ event: 'prompt', model: current.provider + '/' + current.id, thinkingLevel, message: req.message }) + '\\n')
    reply(req, {})
    write({ type: 'agent_start' })
    write({ type: 'agent_end' })
    write({ type: 'agent_settled' })
    return
  }
  reply(req, {})
})
`,
    { mode: 0o700 }
  )
  await rpc('settings.mutateAgentProfiles', {
    type: 'save',
    name: piName,
    agent: 'pi',
    command: join(bin, piName),
    preferences: { opensAs: 'chat' }
  })
  const piProfile = (await rpc('settings.getAgentProfiles')).profiles.find((p) => p.name === piName)
  await openProfile(piProfile, 'chat', '')
  await page
    .getByTestId('sortable-tab')
    .filter({ hasText: piName })
    .first()
    .click({ timeout: 8000 })
  const piPill = page.locator('button:visible:has([data-composer-label] [data-agent-icon])').last()
  await piPill.click({ timeout: 5000 })
  await page.getByRole('option', { name: 'Pi Beta' }).last().click({ timeout: 8000 })
  await piPill.getByText('Pi Beta').waitFor({ timeout: 5000 })
  await page.keyboard.press('Escape')
  await sendPrompt(page, 'pi-model-check')
  try {
    await waitForCondition(() =>
      readJsonLines(piTrace).some(
        (row) => row.event === 'prompt' && row.message === 'pi-model-check'
      )
    )
  } catch (err) {
    console.error('PI_TRACE_ON_FAIL:', readJsonLines(piTrace))
    throw err
  }
  const piTurn = readJsonLines(piTrace).find(
    (row) => row.event === 'prompt' && row.message === 'pi-model-check'
  )
  assert.equal(piTurn.model, 'openai/gpt-pi-beta')
  console.log('PASS named Pi probe, picker switch, and prompt delivery', piTurn)

  // 4. Named Codex profile model catalog (with checkCodexProfile!) & switching
  const codexName = 'codex-models'
  const codexTrace = join(bin, 'codex-models.jsonl')
  const codexHome = join(bin, 'codex-models-home')
  mkdirSync(codexHome, { recursive: true })
  writeFileSync(
    join(bin, codexName),
    `#!${process.execPath}
const fs = require('node:fs')
const readline = require('node:readline')
if (process.argv.includes('--version')) { console.log('codex-cli 0.150.0'); process.exit(0) }
const models = [
  { id: 'gpt-5.2-codex', model: 'gpt-5.2-codex', displayName: 'GPT-5.2 Codex', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Low' }, { reasoningEffort: 'medium', description: 'Medium' }, { reasoningEffort: 'high', description: 'High' }] },
  { id: 'gpt-5.3-codex', model: 'gpt-5.3-codex', displayName: 'GPT-5.3 Codex', isDefault: false, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Low' }, { reasoningEffort: 'high', description: 'High' }] }
]
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const p = JSON.parse(line)
  if (p.id == null) return
  let result = {}
  if (p.method === 'initialize') result = { codexHome: ${JSON.stringify(codexHome)}, userAgent: 'codex/0.150.0' }
  else if (p.method === 'account/read') result = { account: { type: 'chatgpt', email: 'models@example.invalid' } }
  else if (p.method === 'model/list') result = { data: models }
  else if (p.method === 'config/read') result = { config: { model: 'gpt-5.2-codex', model_reasoning_effort: 'medium' } }
  else if (p.method === 'thread/start' || p.method === 'thread/resume') {
    fs.appendFileSync(${JSON.stringify(codexTrace)}, JSON.stringify({ method: p.method, model: p.params?.model ?? null }) + '\\n')
    result = { thread: { id: 'codex-thread-1', turns: [] }, model: p.params?.model ?? 'gpt-5.2-codex', serviceTier: null }
  } else if (p.method === 'turn/start') {
    fs.appendFileSync(${JSON.stringify(codexTrace)}, JSON.stringify({ method: p.method, model: p.params?.model ?? null, effort: p.params?.effort ?? null }) + '\\n')
    result = { turn: { id: 't1', status: 'inProgress', items: [] } }
  }
  console.log(JSON.stringify({ id: p.id, result }))
  if (p.method === 'turn/start') {
    console.log(JSON.stringify({ method: 'turn/completed', params: { threadId: 'codex-thread-1', turn: { id: 't1', status: 'completed', items: [] } } }))
  }
})
`,
    { mode: 0o700 }
  )
  await rpc('settings.mutateAgentProfiles', {
    type: 'create',
    name: codexName,
    executablePath: join(bin, codexName)
  })
  const codexProfile = (await rpc('settings.getAgentProfiles')).profiles.find(
    (p) => p.name === codexName
  )
  await openProfile(codexProfile, 'chat', '')
  await page
    .getByTestId('sortable-tab')
    .filter({ hasText: codexName })
    .first()
    .click({ timeout: 8000 })
  const codexPill = page
    .locator('button:visible:has([data-composer-label] [data-agent-icon])')
    .last()
  await codexPill.click({ timeout: 5000 })
  await page.getByRole('option', { name: 'GPT-5.3 Codex' }).last().click({ timeout: 8000 })
  await codexPill.getByText('GPT-5.3 Codex').waitFor({ timeout: 5000 })
  await delay(300)
  await page.getByRole('slider').last().press('End', { timeout: 3000 })
  await delay(400)
  await page.keyboard.press('Escape')
  await sendPrompt(page, 'codex-model-check')
  await waitForCondition(() => readJsonLines(codexTrace).some((row) => row.method === 'turn/start'))
  const codexTurn = readJsonLines(codexTrace).find((row) => row.method === 'turn/start')
  assert.equal(codexTurn.model, 'gpt-5.3-codex')
  assert.equal(codexTurn.effort, 'high')
  console.log('PASS named Codex probe, picker switch, and turn delivery', codexTurn)

  // 5. Named Claude profile model catalog & switching
  const claudeName = 'claude-models'
  const claudeTrace = join(bin, 'claude-models.jsonl')
  writeFileSync(
    join(bin, claudeName),
    `#!${process.execPath}
const fs = require('node:fs')
const readline = require('node:readline')
const argv = process.argv.slice(2)
if (argv.includes('--version') || argv.includes('-v')) { console.log('2.1.280 (Claude Code)'); process.exit(0) }
const argVal = (n) => { const j = argv.find((a) => a.startsWith(n + '=')); if (j) return j.slice(n.length + 1); const i = argv.indexOf(n); return i !== -1 ? argv[i + 1] : undefined }
const sessionId = argVal('--session-id') ?? argVal('--resume') ?? 'claude-sess-1'
const models = [
  { value: 'claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6', description: '', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
  { value: 'claude-opus-4-6', displayName: 'Claude Opus 4.6', description: '', supportsEffort: true, supportedEffortLevels: ['low', 'high'] }
]
const write = (f) => process.stdout.write(JSON.stringify(f) + '\\n')
let currentModel = argVal('--model') ?? 'claude-sonnet-4-6'
let initSent = false
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line) } catch { return }
  if (msg.type === 'control_request') {
    const sub = msg.request?.subtype
    if (sub === 'initialize') {
      write({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { commands: [], models, account: { email: 'claude@example.invalid' }, output_style: 'default', available_output_styles: ['default'] } } })
      if (!initSent) {
        initSent = true
        write({ type: 'system', subtype: 'init', session_id: sessionId, uuid: 'u-init', model: currentModel, cwd: process.cwd(), tools: [], mcp_servers: [], permissionMode: 'default', slash_commands: [], apiKeySource: 'none', output_style: 'default' })
      }
    } else if (sub === 'get_settings') {
      write({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { applied: { model: 'claude-sonnet-4-6' }, effective: { model: 'claude-sonnet-4-6' } } } })
    } else if (sub === 'list_models' || sub === 'supported_models') {
      write({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models } } })
    } else if (sub === 'set_model') {
      currentModel = msg.request.model
      fs.appendFileSync(${JSON.stringify(claudeTrace)}, JSON.stringify({ event: 'set_model', model: currentModel }) + '\\n')
      write({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
    } else {
      write({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
    }
  } else if (msg.type === 'user') {
    fs.appendFileSync(${JSON.stringify(claudeTrace)}, JSON.stringify({ event: 'user', model: currentModel, args: argv }) + '\\n')
    write({ type: 'result', subtype: 'success', uuid: 'u-res', session_id: sessionId, result: 'ok', is_error: false, terminal_reason: 'completed' })
  }
})
`,
    { mode: 0o700 }
  )
  await rpc('settings.mutateAgentProfiles', {
    type: 'save',
    name: claudeName,
    agent: 'claude',
    command: join(bin, claudeName),
    preferences: { opensAs: 'chat' }
  })
  const claudeProfile = (await rpc('settings.getAgentProfiles')).profiles.find(
    (p) => p.name === claudeName
  )
  await openProfile(claudeProfile, 'chat', '')
  await page
    .getByTestId('sortable-tab')
    .filter({ hasText: claudeName })
    .first()
    .click({ timeout: 8000 })
  const claudePill = page
    .locator('button:visible:has([data-composer-label] [data-agent-icon])')
    .last()
  await claudePill.click({ timeout: 5000 })
  await page
    .getByRole('option', { name: /Opus 4\.6/ })
    .last()
    .click({ timeout: 8000 })
  await claudePill.getByText(/Opus 4\.6/).waitFor({ timeout: 5000 })
  await page.keyboard.press('Escape')
  await sendPrompt(page, 'claude-model-check')
  await waitForCondition(() => readJsonLines(claudeTrace).some((row) => row.event === 'user'))
  const claudeTurn = readJsonLines(claudeTrace).find((row) => row.event === 'user')
  assert(
    claudeTurn.model === 'claude-opus-4-6' || claudeTurn.args.includes('claude-opus-4-6'),
    JSON.stringify(claudeTurn)
  )
  console.log('PASS named Claude probe, picker switch, and prompt delivery', claudeTurn)
}
