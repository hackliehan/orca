import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

function codexStubBody(traceDir, id) {
  return `const fs = require('fs')
const path = require('path')
const id = ${JSON.stringify(id)}
const traceDir = ${JSON.stringify(traceDir)}
if (process.argv.includes('--version')) { console.log('codex-cli 0.150.0'); process.exit(0) }
if (!process.argv.includes('app-server')) {
  fs.appendFileSync(path.join(traceDir, id + '.pty'), process.stdin.isTTY ? 'T' : 'F')
  fs.appendFileSync(
    path.join(traceDir, id + '.pty_spawns'),
    JSON.stringify({
      argv: process.argv.slice(2),
      env: {
        CUSTOM_FLAG: process.env.CUSTOM_FLAG ?? null,
        CODEX_HOME: process.env.CODEX_HOME ?? null,
        HTTP_PROXY: process.env.HTTP_PROXY ?? null
      }
    }) + '\\n'
  )
  console.log('PROFILE_' + id)
  setInterval(() => {}, 1000)
} else {
  if (fs.existsSync(path.join(traceDir, id + '.connect-fail'))) {
    console.error('连不上代理，请先在终端运行')
    process.exit(1)
  }
  fs.appendFileSync(
    path.join(traceDir, id + '.spawns'),
    JSON.stringify({
      argv: process.argv.slice(2),
      env: {
        CUSTOM_FLAG: process.env.CUSTOM_FLAG ?? null,
        CODEX_HOME: process.env.CODEX_HOME ?? null,
        HTTP_PROXY: process.env.HTTP_PROXY ?? null
      }
    }) + '\\n'
  )
  require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const p = JSON.parse(line)
    if (p.id == null) return
    fs.appendFileSync(path.join(traceDir, id + '.log'), p.method + ' ')
    const threadId = p.params?.threadId ?? 'test-thread-' + id + '-' + process.pid
    let result = {}
    if (p.method === 'account/rateLimits/read') {
      result = {
        rateLimits: {
          limitId: 'codex',
          primary: {
            usedPercent: id === 'us' ? 17 : id === 'jose' ? 46 : 12,
            resetsAt: Math.floor(Date.now() / 1000) + 1000,
            windowDurationMins: 300
          }
        }
      }
    } else if (p.method === 'thread/start' || p.method === 'thread/resume') {
      fs.appendFileSync(path.join(traceDir, id + '.threads'), JSON.stringify(p.params ?? {}) + '\\n')
      result = { thread: { id: threadId, turns: [] }, model: p.params?.model ?? 'gpt', serviceTier: null }
    } else if (p.method === 'turn/start') {
      fs.appendFileSync(path.join(traceDir, id + '.turns'), JSON.stringify(p.params.input) + '\\n')
      fs.appendFileSync(
        path.join(traceDir, id + '.turn_params'),
        JSON.stringify({ input: p.params.input, effort: p.params.effort ?? null, model: p.params.model ?? null }) + '\\n'
      )
      result = { turn: { id: 't1', status: 'inProgress', items: [] } }
    } else if (p.method === 'initialize') {
      result = { codexHome: path.join(traceDir, id), userAgent: 'codex/1.0' }
    } else if (p.method === 'account/read') {
      result = { account: { type: 'chatgpt', email: id + '@example.invalid' } }
    }
    console.log(JSON.stringify({ id: p.id, result }))
    if (p.method === 'turn/start') {
      const turn = { id: 't1', status: 'completed', items: [] }
      console.log(JSON.stringify({ method: 'turn/completed', params: { threadId, turn } }))
    }
  })
}
`
}

export function createCodexStub(filePath, traceDir, id) {
  writeFileSync(filePath, `#!${process.execPath}\n${codexStubBody(traceDir, id)}`, { mode: 0o700 })
}

export function createGrokStub(filePath, traceDir) {
  writeFileSync(
    filePath,
    `#!${process.execPath}
const fs = require('fs')
const path = require('path')
if (process.argv.includes('--version')) { console.log('grok 1.0.0'); process.exit(0) }
fs.appendFileSync(path.join(${JSON.stringify(traceDir)}, 'grok.pty'), process.stdin.isTTY ? 'T' : 'F')
fs.appendFileSync(
  path.join(${JSON.stringify(traceDir)}, 'grok.pty_spawns'),
  JSON.stringify({
    argv: process.argv.slice(2),
    env: {
      CUSTOM_FLAG: process.env.CUSTOM_FLAG ?? null,
      GROK_HOME: process.env.GROK_HOME ?? null,
      HTTP_PROXY: process.env.HTTP_PROXY ?? null
    }
  }) + '\\n'
)
console.log('PROFILE_grok')
setInterval(() => {}, 1000)
`,
    { mode: 0o700 }
  )
}

export function readJsonLines(filePath) {
  if (!existsSync(filePath)) {
    return []
  }
  const raw = readFileSync(filePath, 'utf8').trim()
  return raw ? raw.split('\n').map((line) => JSON.parse(line)) : []
}

export function readTurns(traceDir, id) {
  return readJsonLines(join(traceDir, `${id}.turns`)).map((items) =>
    items
      .filter((item) => item.type === 'text')
      .map((item) => item.text)
      .join('')
  )
}

export async function waitForCondition(check, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) {
      return
    }
    await delay(100)
  }
  throw new Error('Timed out waiting for condition')
}

export async function verifyAccountSnapshots(rpc, profiles) {
  for (const [id, percent] of [
    ['us', 17],
    ['jose', 46]
  ]) {
    const profile = profiles.find((p) => p.name === `codex-${id}`)
    const { accounts } = await rpc('settings.listAgentProfileAccounts', {
      profileId: profile.binding.profileId,
      refresh: true
    })
    assert.equal(accounts.length, 1)
    assert.equal(accounts[0].account.email, `${id}@example.invalid`)
    assert.equal(accounts[0].rateLimits.session.usedPercent, percent)
  }
  console.log('PASS profile account RPC isolates US and Jose identity and usage')
}

export async function verifyAccountViews(page) {
  await page.locator('[data-usage-trigger]').click({ timeout: 8000 })
  const menu = page.getByRole('menu').last()
  const check = async (scope) => {
    for (const [id, percent] of [
      ['us', 17],
      ['jose', 46]
    ]) {
      await scope.getByText(`${id}@example.invalid`).first().waitFor({ timeout: 15000 })
      await scope.getByText(`${percent}%`).first().waitFor({ timeout: 5000 })
    }
  }
  await check(menu)
  assert.equal(await menu.locator('[data-usage-mode], [data-usage-placeholder]').count(), 0)
  assert.doesNotMatch(await menu.innerText(), /codex-extra/)
  await menu.getByText(/Manage Accounts|管理账号|管理账户/i).click({ timeout: 5000 })
  const header = page.locator('[aria-controls="accounts-codex-details"]').first()
  await header.waitFor({ timeout: 8000 })
  if ((await header.getAttribute('aria-expanded')) === 'false') {
    await header.click()
  }
  const details = page.locator('[id="accounts-codex-details"]')
  await check(details)
  assert.doesNotMatch(
    await details.innerText(),
    /System default|系统默认|当前使用|Currently active/i
  )
  assert.equal(await page.locator('[aria-controls="accounts-claude-details"]').count(), 0)
  const search = page.locator(
    'input[aria-label="Search all providers and accounts"], input[aria-label="搜索所有提供商和账户"]'
  )
  await search.fill('jose@example.invalid', { timeout: 5000 })
  await details
    .getByText('us@example.invalid', { exact: true })
    .waitFor({ state: 'hidden', timeout: 5000 })
  await details
    .getByText('jose@example.invalid', { exact: true })
    .first()
    .waitFor({ timeout: 5000 })
  await search.fill('')
  await check(details)
  console.log('PASS usage and account settings isolate configured profiles and search by email')
}

export async function verifyProfilePermissions(page, category, row, rpc) {
  assert.equal(await category.getByRole('switch').count(), 2)
  assert.equal(await category.getByRole('textbox', { name: /^(命令|Command)$/ }).count(), 1)
  const button = row.getByRole('button', { name: /codex-jose.*(权限|permissions)/i })
  for (const [option, expected] of [
    [/^与所有智能体相同|^Same as all agents/i, 'default'],
    [/^完全访问|^Full access/i, 'full-access'],
    [/^使用 codex-jose|^Use codex-jose/i, 'own'],
    [/^请求批准|^Ask/i, 'ask']
  ]) {
    await button.click({ timeout: 5000 })
    await page.getByRole('menuitemradio', { name: option }).click({ timeout: 5000 })
    await row
      .getByRole('button', { name: /codex-jose.*(权限|permissions)/i })
      .filter({ hasText: option })
      .waitFor({ timeout: 5000 })
    const { profiles } = await rpc('settings.getAgentProfiles')
    assert.equal(profiles.find((p) => p.name === 'codex-jose').preferences.permission, expected)
    assert.equal(profiles.find((p) => p.name === 'codex-us').preferences?.permission, undefined)
  }
  const us = category.locator('[data-settings-row]').filter({ hasText: 'codex-us' })
  const title = us.getByRole('button', { name: 'codex-us', exact: true })
  await title.click({ timeout: 5000 })
  const control = us.getByRole('button', { name: /codex-us.*(权限|permissions)/i })
  await control.click({ timeout: 5000 })
  const auto = /^替我批准|^Approve for me/i
  await page.getByRole('menuitemradio', { name: auto }).click({ timeout: 5000 })
  await control.filter({ hasText: auto }).waitFor({ timeout: 5000 })
  await title.click({ timeout: 5000 })
  await us.getByRole('button', { name: auto }).waitFor({ timeout: 5000 })
  const { profiles } = await rpc('settings.getAgentProfiles')
  assert.equal(profiles.find((p) => p.name === 'codex-us').preferences.permission, 'auto')
  assert.equal(profiles.find((p) => p.name === 'codex-jose').preferences.permission, 'ask')
  console.log('PASS category has no launch controls and Codex permissions persist independently')
}

export function verifyRestoredPermissions(profiles) {
  assert.equal(profiles.find((p) => p.name === 'codex-us').preferences.permission, 'auto')
  assert.equal(profiles.find((p) => p.name === 'codex-jose').preferences.permission, 'ask')
}

export async function verifyCreateDialog(page, form, rpc) {
  const add = form.getByRole('button', { name: /^(Add|添加)$/ })
  await form.getByRole('radio', { name: 'CLI' }).click({ timeout: 5000 })
  await form.getByRole('radio', { name: /^(Chat|聊天)$/ }).click({ timeout: 5000 })
  await form
    .getByRole('button', { name: /codex-jose.*(权限|permissions)/i })
    .click({ timeout: 5000 })
  await page.getByRole('menuitemradio', { name: /^请求批准|^Ask/i }).click({ timeout: 5000 })
  await form.getByRole('button', { name: /^(Model|模型):/ }).click({ timeout: 5000 })
  await page.getByRole('menuitemradio', { name: 'GPT-5.2 Codex' }).click({ timeout: 5000 })
  await form.getByRole('button', { name: /^(Reasoning effort|推理强度):/ }).click({ timeout: 5000 })
  await page.getByRole('menuitemradio', { name: /^(High|高)(\s|$)/ }).click({ timeout: 5000 })
  const argsInput = form.getByLabel(/^(Arguments|参数)$/)
  await argsInput.fill('--search')
  await argsInput.press('Enter')
  const envInput = form.getByLabel(/^(Environment|环境)$/)
  await envInput.fill('CUSTOM_FLAG="unfinished')
  assert(await add.isDisabled())
  await envInput.fill('CUSTOM_FLAG=yes')

  assert.equal((await rpc('settings.getAgentProfiles')).profiles.length, 1)
  await add.click({ timeout: 5000 })
  await form.waitFor({ state: 'detached', timeout: 5000 })
  const jose = (await rpc('settings.getAgentProfiles')).profiles.find(
    (p) => p.name === 'codex-jose'
  )
  assert.deepEqual(jose.preferences, {
    opensAs: 'chat',
    permission: 'ask',
    model: 'gpt-5.2-codex',
    effort: 'high',
    args: '--search',
    env: { CUSTOM_FLAG: 'yes' }
  })
  console.log('PASS complete create dialog submits launch choices and environment together')
  await page.getByRole('button', { name: /codex-jose (actions|操作)/ }).click({ timeout: 5000 })
  await page.getByRole('menuitem', { name: /^(Duplicate|复制)$/ }).click({ timeout: 5000 })
  const name = form.getByLabel(/^(Instance name|实例名称)$/)
  await name.waitFor({ timeout: 5000 })
  assert.equal(await name.inputValue(), '')
  assert.equal(await envInput.inputValue(), 'CUSTOM_FLAG=yes')
  assert.equal(await argsInput.inputValue(), '--search')
  await name.fill('codex-jose')
  await add.click({ timeout: 5000 })
  await form.getByRole('alert').waitFor({ timeout: 5000 })
  assert.equal(await envInput.inputValue(), 'CUSTOM_FLAG=yes')
  await form.getByRole('button', { name: /^(Cancel|取消)$/ }).click({ timeout: 5000 })
  await form.waitFor({ state: 'detached', timeout: 5000 })
  assert.equal((await rpc('settings.getAgentProfiles')).profiles.length, 2)
  console.log('PASS duplicate dialog preserves fields on error and cancel discards draft')
}

export async function verifyOrchestration(rpc, from, bin, home) {
  await rpc('settings.mutateAgentProfiles', {
    type: 'save',
    name: 'grok-us',
    agent: 'grok',
    command: join(bin, 'grok-us'),
    preferences: { opensAs: 'terminal', env: { CUSTOM_FLAG: 'orch-grok' } }
  })
  await rpc('settings.mutateAgentProfiles', {
    type: 'create',
    name: 'codex-jose',
    executablePath: join(bin, 'codex-jose')
  })
  const request = { names: ['orchestration'] }
  const plan = await rpc('skills.planBundledOrca', request)
  const ops = plan.skills[0].ops
  assert.equal(plan.homeDirectory, home)
  assert(ops.every((op) => op.path.startsWith(`${home}/`)))
  assert.equal(ops.length, 2)
  const { profiles } = await rpc('settings.getAgentProfiles')
  const ids = profiles.map((p) => p.binding.profileId).sort()
  assert.equal(ids.length, 3)
  assert.deepEqual(ops.flatMap((op) => op.profileIds ?? []).sort(), ids)
  await rpc('skills.executeBundledOrca', { request, planDigest: plan.planDigest })
  const ready = await rpc('skills.planBundledOrca', request)
  assert.equal(ready.skills[0].ops.length, 2)
  assert(ready.skills[0].ops.every((op) => op.kind === 'keep'))
  console.log('PASS orchestration skill covers three instances via two destinations')

  const start = (agent) =>
    rpc('orchestration.workerStart', {
      from,
      agent,
      spec: `offline check ${agent}`,
      worktree: 'current',
      timeoutMs: 5000
    })
  await assert.rejects(start('profile:missing'), /agent_unconfigured/)
  const terminal = await start('grok-us')
  assert.equal(terminal.mode.mode, 'terminal')
  await waitForCondition(() =>
    readJsonLines(join(bin, 'grok.pty_spawns')).some((row) => row.env.CUSTOM_FLAG === 'orch-grok')
  )
  console.log('PASS missing instance rejected and named Grok worker uses isolated PTY settings')
  const chat = await start('profile:codex-jose')
  assert.equal(chat.mode.mode, 'structured')
  const delivered = (id) =>
    readTurns(bin, id).filter((text) => text.includes('offline check profile:codex-jose'))
  await waitForCondition(() => delivered('jose').length > 0)
  assert.equal(delivered('jose').length, 1)
  assert.equal(delivered('us').length, 0)
  console.log('PASS structured worker receives task only on codex-jose')
  const { name, trace } = await registerNativeStub(rpc, bin, 'antigravity')
  const worker = await start(`profile:${name}`)
  assert.equal(worker.mode.mode, 'structured')
  await waitForCondition(() =>
    readJsonLines(trace).some(
      (row) =>
        row.method === 'session/prompt' &&
        row.flag === name &&
        JSON.stringify(row.prompt).includes(`offline check profile:${name}`)
    )
  )
  console.log('PASS native Antigravity worker receives its assignment')
}

export async function checkLabels(page) {
  await page.waitForFunction(
    () =>
      ['codex-us', 'codex-jose'].every(
        (name) =>
          document.body.innerText.includes(`${name} · test ${name}`) &&
          document.body.innerText.includes(`${name} · Terminal`)
      ),
    undefined,
    { timeout: 18000 }
  )
}

async function registerNativeStub(rpc, bin, agent) {
  const name = `${agent}-offline`
  const command = join(bin, name)
  const trace = join(bin, `${name}.jsonl`)
  const standalone = agent === 'pi' || agent === 'claude'
  const fixture = join(process.cwd(), 'tests/e2e/fixtures', `structured-${agent}-stub.cjs`)
  writeFileSync(
    command,
    standalone
      ? `#!${process.execPath}
if(process.env.CUSTOM_FLAG !== ${JSON.stringify(name)}) process.exit(1)
process.argv.splice(2,0,...${JSON.stringify(agent === 'pi' ? [trace, bin] : [trace])})
require(${JSON.stringify(fixture)})
`
      : `#!${process.execPath}
const fs = require('node:fs')
if (process.argv.includes('--version')) { console.log('9999.99.99'); process.exit(0) }
const sessionId = ${JSON.stringify(name)}
require('node:readline').createInterface({input: process.stdin}).on('line', raw=>{
  const frame = JSON.parse(raw)
  if (frame.id === undefined) return
  fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify({method:frame.method, flag:process.env.CUSTOM_FLAG, args:process.argv.slice(2), prompt:frame.params?.prompt})+'\\n')
  const result = frame.method === 'initialize' ? {protocolVersion:1,agentCapabilities:{loadSession:true}} :
    frame.method === 'session/set_config_option' ? {configOptions:[{id:'model',category:'model',name:'Model',type:'select',currentValue:'offline',options:[{value:'offline',name:'Offline'}]},{id:frame.params.configId,category:frame.params.configId==='allow_all'?'permissions':'mode',name:'Permission',type:'select',currentValue:frame.params.value,options:[{value:frame.params.value,name:'Default'}]}]} :
    ['session/new','session/load','session/resume'].includes(frame.method) ? {sessionId,models:{currentModelId:'offline',availableModels:[{modelId:'offline',name:'Offline'}]}} : frame.method === 'session/prompt' ? {stopReason:'end_turn'} : {}
  console.log(JSON.stringify({jsonrpc:'2.0',id:frame.id,result}))
})
`,
    { mode: 0o700 }
  )
  await rpc('settings.mutateAgentProfiles', {
    type: 'save',
    name,
    agent,
    command,
    preferences: { opensAs: 'chat', env: { CUSTOM_FLAG: name } }
  })
  return { name, trace, standalone }
}

export async function verifyNativeProfiles(rpc, openProfile, bin) {
  const { chatAgents } = await rpc('settings.getAgentProfiles')
  assert(!chatAgents.includes('aider'))
  for (const agent of ['claude', 'pi', 'codex', 'cursor', 'antigravity', 'grok', 'opencode']) {
    assert(chatAgents.includes(agent), agent)
  }
  const agents = [
    ...chatAgents.filter((agent) => !['codex', 'antigravity'].includes(agent)),
    'antigravity'
  ]
  const errors = []
  for (const agent of agents) {
    try {
      const { name, trace, standalone } = await registerNativeStub(rpc, bin, agent)
      const profile = (await rpc('settings.getAgentProfiles')).profiles.find((p) => p.name === name)
      assert.equal(profile.preferences.opensAs, 'chat')
      await openProfile(profile, 'chat')
      if (standalone) {
        const messages = agent === 'pi' ? trace : join(bin, `${name}-inputs.jsonl`)
        await waitForCondition(() =>
          readJsonLines(messages).some((row) => JSON.stringify(row).includes(`test ${name}`))
        )
        console.log('PASS native delivery', agent)
        continue
      }
      await waitForCondition(
        () => readJsonLines(trace).some((row) => row.method === 'session/prompt'),
        6000
      )
      const turns = readJsonLines(trace).filter((row) => row.method === 'session/prompt')
      assert.equal(turns.length, 1)
      assert.equal(turns[0].flag, name)
      if (['grok', 'antigravity', 'cursor', 'opencode'].includes(agent)) {
        assert(turns[0].args.includes(agent === 'grok' ? 'stdio' : 'acp'))
      }
      assert(JSON.stringify(turns[0].prompt).includes(name))
      console.log('PASS native ACP delivery', agent)
    } catch (error) {
      console.error(agent, error)
      errors.push(agent)
    }
  }
  assert.deepEqual(errors, [])
}

export async function verifyNativeRestore(page, rpc, opened, bin) {
  for (const [input, expected] of opened) {
    assert.deepEqual(await rpc('settings.getAgentProfileTab', input), expected)
  }
  await page.locator('[role="option"][data-worktree-id]').first().click({ timeout: 8000 })
  const name = 'antigravity-offline'
  await page.getByTestId('sortable-tab').filter({ hasText: name }).first().click({ timeout: 16000 })
  const editor = page.locator('[data-native-chat-prompt-editor=true][contenteditable=true]:visible')
  await editor.click({ timeout: 6000 })
  await page.keyboard.insertText('restore-offline-marker')
  await editor.press('Enter')
  const trace = join(bin, `${name}.jsonl`)
  await waitForCondition(() =>
    readJsonLines(trace).some(
      (r) =>
        r.method === 'session/prompt' && JSON.stringify(r.prompt).includes('restore-offline-marker')
    )
  )
  console.log('PASS restored instance bindings and delivered follow-up through Antigravity')
}

export async function seedProfiles(rpc, catalog, stage) {
  assert.deepEqual(catalog.profiles, [])
  if (stage === 'orchestration') {
    const empty = await rpc('skills.planBundledOrca', { names: ['orchestration'] })
    assert.deepEqual(
      empty.skills[0].ops.flatMap((op) => op.agents),
      []
    )
  }
  assert.equal(catalog.defaultProfileId, null)
  const candidates = await rpc('settings.previewAgentProfiles')
  for (const { name, executablePath } of candidates.filter((row) => row.name === 'codex-us')) {
    await rpc('settings.mutateAgentProfiles', { type: 'create', name, executablePath })
  }
}
