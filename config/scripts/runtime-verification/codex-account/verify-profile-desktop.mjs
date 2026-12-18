// Run with node --import tsx after rebuilding Electron. Synthetic local accounts only.
import assert from 'node:assert/strict'
import { closeElectronAppForE2E } from '../../../../tests/e2e/desktop/electron-fixtures/electron-process-shutdown.ts'
import { _electron } from 'playwright-core'
import {
  existsSync,
  readFileSync,
  mkdtempSync,
  writeFileSync,
  realpathSync,
  mkdirSync,
  unlinkSync
} from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { createElectronHomeIsolation } from '../../../../tests/e2e/desktop/electron-fixtures/electron-home-isolation.ts'
import { getE2ECompletedOnboardingProfile } from '../../../../tests/e2e/desktop/electron-fixtures/e2e-completed-onboarding-profile.ts'
import {
  checkLabels,
  verifyOrchestration,
  verifyNativeProfiles,
  seedProfiles,
  verifyNativeRestore,
  verifyCreateDialog,
  verifyRestoredPermissions,
  verifyProfilePermissions,
  verifyAccountViews,
  verifyAccountSnapshots,
  createCodexStub,
  createGrokStub,
  readJsonLines,
  readTurns,
  waitForCondition
} from './verify-profile-desktop-stubs.mjs'

assert.equal(process.platform, 'darwin')
assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-prof-')))
const settings = getE2ECompletedOnboardingProfile()
settings.settings.telemetry.optedIn = false
writeFileSync(join(dir, 'orca-data.json'), JSON.stringify(settings))
const isolation = createElectronHomeIsolation({
  userDataDir: dir,
  inheritedEnv: {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin',
    TMPDIR: tmpdir(),
    USER: process.env.USER,
    SHELL: '/bin/zsh',
    LANG: 'en_US.UTF-8'
  },
  launchEnv: { NODE_ENV: 'development', ORCA_BACKGROUND_LAUNCH: '1', ORCA_E2E_HEADLESS: '1' },
  extraEnv: {}
})
const root = join(dir, 'project')
const folderGroupDir = join(dir, 'folder-group')
mkdirSync(root)
mkdirSync(folderGroupDir)
const bin = join(isolation.isolatedHome, '.local/bin')
mkdirSync(bin, { recursive: true })
for (const suffix of ['us', 'jose', 'extra']) {
  createCodexStub(join(bin, `codex-${suffix}`), bin, suffix)
}
createGrokStub(join(bin, 'grok-us'), bin)

const opened = new Map()
let trees

async function launch(stage) {
  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [
      '--password-store=basic',
      '--use-mock-keychain',
      process.cwd(),
      '-ApplePersistenceIgnoreState',
      'YES'
    ],
    env: isolation.env,
    timeout: 30000
  })
  try {
    const page = await app.firstWindow({ timeout: 24000 })
    await page.setViewportSize({ width: 1280, height: 840 })
    await page.waitForFunction(() => !!window.api?.runtime?.call)
    assert.equal(await app.evaluate(({ app }) => app.getPath('home')), isolation.isolatedHome)
    const hidden = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((w) => !w.isVisible())
    )
    assert(hidden)

    async function rpc(method, params) {
      const r = await page.evaluate(
        ([m, p]) => window.api.runtime.call({ method: m, params: p }),
        [method, params]
      )
      assert(r.ok, `${method} failed (${r.error?.code}: ${r.error?.message})`)
      return r.result
    }
    async function expectDelivery(id, marker) {
      await waitForCondition(() => readTurns(bin, id).includes(marker), 15000)
      assert.equal(readTurns(bin, id).filter((text) => text === marker).length, 1)
      if (id === 'us' || id === 'jose') {
        assert(!readTurns(bin, id === 'us' ? 'jose' : 'us').includes(marker))
      }
      assert.doesNotMatch(
        await page.locator('body').innerText(),
        /找不到 Codex|安装 Codex|Install Codex/i
      )
    }
    async function openProfile(
      { binding, name, baseAgent = 'codex' },
      surface,
      promptText = `test ${name}`
    ) {
      const req = {
        ...(surface === 'chat' && promptText
          ? { prompt: { text: promptText, delivery: 'submit' } }
          : {}),
        agent: baseAgent,
        surface,
        profileBinding: binding,
        target: { kind: 'existing', worktree: `id:${trees.worktrees[0].id}` },
        presentation: 'focused',
        operationId: `${Date.now()}-${crypto.randomUUID().replaceAll('-', '')}`
      }
      const result = await rpc('agent.launchNamedProfile', req)
      assert.equal(result.outcome.kind, surface === 'chat' ? 'structured' : 'terminal')
      const query =
        surface === 'chat'
          ? { sessionId: result.outcome.sessionId }
          : { paneKey: result.outcome.paneKey }
      opened.set(query, { name, enabled: true })
      assert.deepEqual(await rpc('settings.getAgentProfileTab', query), { name, enabled: true })
      return result
    }

    const catalog = await rpc('settings.getAgentProfiles')
    if (stage === 'seed' || stage === 'orchestration' || stage === 'native') {
      await seedProfiles(rpc, catalog, stage)
      const { repo } = await rpc('repo.add', { path: root, kind: 'folder' })
      await rpc('projectGroup.create', { name: 'E2E Folder Group', parentPath: folderGroupDir })
      trees = await rpc('worktree.list', { repo: `id:${repo.id}` })
      const [us] = (await rpc('settings.getAgentProfiles')).profiles
      if (stage === 'native') {
        if (process.argv.includes('--models')) {
          const { verifyModels } = await import('./verify-profile-models.mjs')
          return await verifyModels(page, rpc, openProfile, bin)
        }
        return await verifyNativeProfiles(rpc, openProfile, bin)
      }
      const origin = await openProfile(us, 'terminal')
      if (stage === 'orchestration') {
        await verifyOrchestration(rpc, origin.outcome.handle, bin, isolation.isolatedHome)
        return
      }
      await page
        .getByTestId('sortable-tab')
        .filter({ hasText: 'codex-us · Terminal' })
        .waitFor({ timeout: 15000 })
      return
    }

    if (stage === 'native-restore') {
      return await verifyNativeRestore(page, rpc, opened, bin)
    }
    if (stage === 'restore') {
      const usProfile = catalog.profiles.find((p) => p.name === 'codex-us')
      const extraProfile = catalog.profiles.find((p) => p.name === 'codex-extra')
      verifyRestoredPermissions(catalog.profiles)
      assert.equal(catalog.defaultProfileId, usProfile.binding.profileId)
      assert.deepEqual(catalog.profiles.map((p) => p.name).sort(), [
        'codex-extra',
        'codex-jose',
        'codex-us',
        'grok-us'
      ])
      await checkLabels(page)
      for (const [input, expected] of opened) {
        assert.deepEqual(await rpc('settings.getAgentProfileTab', input), expected)
      }
      console.log('PASS restored four named tabs and host defaultProfileId')

      const tabs = page.getByTestId('sortable-tab')
      const before = await tabs.count()
      await page
        .locator('[data-contextual-tour-target=tab-create-menu]')
        .last()
        .click({ timeout: 6000 })
      const menu = page.getByRole('menu').first()
      for (const name of ['codex-us', 'codex-jose']) {
        for (const kind of [/Local chat|本地对话/, /Local terminal|本地终端/]) {
          const item = menu
            .getByRole('menuitem')
            .filter({ hasText: name })
            .filter({ hasText: kind })
          await item.waitFor({ timeout: 5000 })
          assert(await item.isEnabled())
        }
      }
      assert.equal(
        await menu
          .getByRole('menuitem')
          .filter({ hasText: 'grok-us' })
          .filter({ hasText: /Local chat|本地对话/ })
          .count(),
        1
      )
      const grokItem = menu
        .getByRole('menuitem')
        .filter({ hasText: 'grok-us' })
        .filter({ hasText: /Local terminal|本地终端/ })
      await grokItem.click({ timeout: 5000 })
      await waitForCondition(
        () =>
          existsSync(join(bin, 'grok.pty')) && readFileSync(join(bin, 'grok.pty'), 'utf8') === 'T',
        10000
      )
      assert.equal(readJsonLines(join(bin, 'grok.pty_spawns'))[0].env.GROK_HOME, null)
      console.log('PASS Grok chat and terminal menu and isolated PTY launch')

      await page
        .locator('[data-contextual-tour-target=tab-create-menu]')
        .last()
        .click({ timeout: 6000 })
      await page
        .getByRole('menu')
        .first()
        .getByRole('menuitem')
        .filter({ hasText: 'codex-us' })
        .filter({ hasText: /Local chat|本地对话/ })
        .click({ timeout: 5000 })
      await tabs.nth(before + 1).waitFor({ timeout: 10000 })
      await page
        .locator('[data-testid=sortable-tab][data-active=true]')
        .filter({ hasText: 'codex-us · Codex Chat' })
        .waitFor({ timeout: 6000 })
      const composer = page.locator(
        '[data-composer-field] [data-native-chat-prompt-editor=true][contenteditable=true]:visible'
      )
      async function submit(id, marker) {
        await composer.click({ timeout: 6000 })
        await page.keyboard.insertText(marker)
        assert.equal(await composer.innerText(), marker)
        await composer.press('Enter')
        await expectDelivery(id, marker)
      }
      await submit('us', 'blank-marker')
      console.log('PASS menu selects an editable blank named chat and delivers its first message')
      await tabs.filter({ hasText: 'codex-us · test' }).click({ timeout: 5000 })
      await page.getByText('test codex-us', { exact: true }).last().waitFor({ timeout: 5000 })
      await submit('us', 'resume-marker')
      console.log('PASS existing chat delivers follow-up after restart')
      await page.mouse.click(620, 330, { button: 'right' })
      await page
        .getByRole('menuitem', { name: /交接给智能体|Hand off to agent/i })
        .click({ timeout: 5000 })
      await page
        .getByRole('combobox', { name: /Local agent instance|本机智能体实例/ })
        .click({ timeout: 5000 })
      await page.getByRole('option', { name: 'codex-jose' }).click({ timeout: 5000 })
      const review = page.getByRole('dialog').locator('textarea')
      assert.match(await review.inputValue(), /test codex-us/)
      await review.fill('reviewed-marker')
      await page
        .getByRole('button', { name: /Send to new chat|发送到新对话/ })
        .click({ timeout: 5000 })
      await tabs.filter({ hasText: 'codex-jose · reviewed-marker' }).waitFor({ timeout: 12000 })
      await expectDelivery('jose', 'reviewed-marker')
      await checkLabels(page)
      console.log('PASS reviewed US to Jose handoff preserves original tabs')

      // Test tab.newAgent shortcut opens default instance codex-us.
      const beforeShortcut = await tabs.count()
      await page.keyboard.press('Meta+Alt+t')
      await tabs.nth(beforeShortcut).waitFor({ timeout: 10000 })
      await page
        .locator('[data-testid=sortable-tab][data-active=true]')
        .filter({ hasText: 'codex-us' })
        .waitFor({ timeout: 6000 })
      console.log('PASS tab.newAgent shortcut launches host default codex-us')

      // Test disabled default fails closed without global fallback; also test live Chat disconnect on disable.
      await rpc('settings.mutateAgentProfiles', {
        type: 'enable',
        binding: extraProfile.binding,
        enabled: true
      })
      await rpc('settings.mutateAgentProfiles', {
        type: 'default',
        profileId: extraProfile.binding.profileId
      })
      await openProfile(extraProfile, 'chat', 'extra-live-marker')
      await expectDelivery('extra', 'extra-live-marker')
      await rpc('settings.mutateAgentProfiles', {
        type: 'enable',
        binding: extraProfile.binding,
        enabled: false
      })
      await page.evaluate(() =>
        window.dispatchEvent(new Event('orca:local-codex-profiles-changed'))
      )
      await delay(200)
      // Triggering shortcut with disabled default must fail closed and not add a tab.
      const beforeFailShortcut = await tabs.count()
      await page.keyboard.press('Meta+Alt+t')
      await page
        .getByText(/The instance changed or is disabled|该实例已变更或已停用/)
        .first()
        .waitFor({ timeout: 5000 })
      assert.equal(await tabs.count(), beforeFailShortcut)
      // Disabling the live profile locks its composer to non-editable 'Instance unavailable' and records no turn.
      const disabledEditor = page.locator(
        '[data-composer-field] [data-native-chat-prompt-editor=true]:visible'
      )
      await disabledEditor.waitFor({ timeout: 5000 })
      assert.equal(await disabledEditor.getAttribute('contenteditable'), 'false')
      assert.match(
        (await disabledEditor.getAttribute('aria-label')) ?? '',
        /^(Instance unavailable|实例不可用)$/
      )
      const turnsBeforeDisable = readTurns(bin, 'extra').length
      await disabledEditor.click({ timeout: 6000 })
      await page.keyboard.insertText('blocked-after-disable')
      await disabledEditor.press('Enter')
      await delay(400)
      assert.equal(readTurns(bin, 'extra').length, turnsBeforeDisable)
      console.log('PASS disabled default shortcut and live chat disable both fail closed')

      // Restore default to codex-us and test New Workspace modal launching codex-jose.
      await rpc('settings.mutateAgentProfiles', {
        type: 'default',
        profileId: usProfile.binding.profileId
      })
      await page.evaluate(() =>
        window.dispatchEvent(new Event('orca:local-codex-profiles-changed'))
      )
      await page
        .locator('[data-contextual-tour-target=workspace-create-control]')
        .click({ timeout: 5000 })
      const dialog = page.getByRole('dialog')
      await dialog
        .getByRole('combobox', { name: /Local agent|本机智能体/ })
        .click({ timeout: 5000 })
      await page.getByRole('option', { name: /codex-jose/ }).click({ timeout: 5000 })
      await dialog
        .getByRole('button', { name: /Create workspace|创建工作区|Create worktree|创建工作树/ })
        .click({ timeout: 5000 })
      await page
        .locator('[data-testid=sortable-tab]')
        .filter({ hasText: 'codex-jose · Codex Chat' })
        .first()
        .waitFor({ timeout: 12000 })
      console.log('PASS New Workspace modal launches selected local instance')

      // Switch back to original workspace and verify terminal menu launches only Jose PTY.
      await page
        .locator(`[data-worktree-id="${trees.worktrees[0].id}"]`)
        .first()
        .click({ timeout: 5000 })
      await page
        .locator('[data-contextual-tour-target=tab-create-menu]')
        .last()
        .click({ timeout: 5000 })
      await page
        .getByRole('menuitem')
        .filter({ hasText: 'codex-jose' })
        .filter({ hasText: /Local terminal|本地终端/ })
        .click({ timeout: 5000 })
      await tabs.filter({ hasText: 'codex-jose · Terminal' }).nth(1).waitFor({ timeout: 12000 })
      await waitForCondition(
        () =>
          existsSync(join(bin, 'jose.pty')) && readFileSync(join(bin, 'jose.pty'), 'utf8') === 'TT',
        8000
      )
      assert.equal(readFileSync(join(bin, 'us.pty'), 'utf8'), 'T')
      console.log('PASS terminal menu starts only the selected wrapper in a PTY')
      await verifyAccountViews(page)
      return
    }

    // Stage 'settings'
    await page
      .locator('[data-contextual-tour-target=tab-create-menu]')
      .last()
      .click({ timeout: 10000 })
    await page
      .getByRole('menuitem')
      .filter({ hasText: /智能体设置|Agent settings/i })
      .click({ timeout: 5000 })
    const category = page.locator('[data-instance-category="codex"]')
    await category
      .getByRole('button', { name: /New agent|新增智能体/ })
      .first()
      .click({ timeout: 7000 })
    const createForm = page.getByRole('dialog').locator('[data-instance-create-form]')
    await createForm
      .getByRole('button', { name: 'codex-jose', exact: true })
      .click({ timeout: 5000 })
    assert.equal(
      await createForm.getByLabel(/^(Instance name|实例名称)$/).inputValue(),
      'codex-jose'
    )
    assert.equal(
      await createForm.getByLabel(/^(Command or absolute path|命令或绝对路径)$/).inputValue(),
      join(bin, 'codex-jose')
    )
    await verifyCreateDialog(page, createForm, rpc)

    const joseRow = category.locator('[data-settings-row]').filter({ hasText: 'codex-jose' })
    await joseRow.waitFor({ timeout: 5000 })
    await joseRow
      .getByRole('button', { name: /codex-jose (actions|操作)/ })
      .click({ timeout: 5000 })
    await page.getByRole('menuitem', { name: /^(Check script|检查脚本)$/ }).click({ timeout: 5000 })
    await page
      .getByText(/executable matches the saved digest|可执行文件与已保存摘要一致/)
      .first()
      .waitFor({ timeout: 5000 })
    const joseSwitch = joseRow.getByRole('switch', { name: /codex-jose (availability|可用性)/ })
    await joseSwitch.click({ timeout: 5000 })
    await page.waitForFunction(async () => {
      const r = await window.api.runtime.call({ method: 'settings.getAgentProfiles' })
      return r.ok && r.result.profiles.find((p) => p.name === 'codex-jose')?.enabled === false
    })
    const disabled = (await rpc('settings.getAgentProfiles')).profiles.find(
      (profile) => profile.name === 'codex-jose'
    )
    await assert.rejects(
      rpc('settings.verifyAgentProfile', disabled.binding),
      /settings.verifyAgentProfile failed/
    )
    await joseSwitch.click({ timeout: 5000 })
    await page.waitForFunction(async () => {
      const r = await window.api.runtime.call({ method: 'settings.getAgentProfiles' })
      return r.ok && r.result.profiles.find((p) => p.name === 'codex-jose')?.enabled === true
    })

    // Expand native codex-jose row and edit Model, Reasoning effort, Arguments, and Environment.
    await joseRow.getByRole('button', { name: 'codex-jose', exact: true }).click({ timeout: 5000 })
    await verifyProfilePermissions(page, category, joseRow, rpc)
    await page.waitForFunction(async () => {
      const r = await window.api.runtime.call({ method: 'settings.getAgentProfiles' })
      const p = r.ok ? r.result.profiles.find((row) => row.name === 'codex-jose') : null
      return (
        p?.preferences?.model === 'gpt-5.2-codex' &&
        p?.preferences?.effort === 'high' &&
        p?.preferences?.args === '--search' &&
        p?.preferences?.env?.CUSTOM_FLAG === 'yes'
      )
    })

    // Register codex-extra via local wrapper pill.
    await category
      .getByRole('button', { name: /New agent|新增智能体/ })
      .first()
      .click({ timeout: 7000 })
    await createForm
      .getByRole('button', { name: 'codex-extra', exact: true })
      .click({ timeout: 5000 })
    await createForm.getByRole('button', { name: /^(Add|添加)$/ }).click({ timeout: 5000 })
    await category
      .locator('[data-settings-row]')
      .filter({ hasText: 'codex-extra' })
      .waitFor({ timeout: 5000 })

    // Non-Codex grok-us via plain command name in native row.
    const grokCategory = page.locator('[data-instance-category="grok"]')
    await grokCategory
      .getByRole('button', { name: /New agent|新增智能体/ })
      .first()
      .click({ timeout: 7000 })
    await createForm.getByLabel(/^(Instance name|实例名称)$/).fill('grok-us')
    await createForm.getByLabel(/^(Command or absolute path|命令或绝对路径)$/).fill('grok-us')
    await createForm.getByRole('button', { name: /^(Add|添加)$/ }).click({ timeout: 5000 })
    await grokCategory
      .locator('[data-settings-row]')
      .filter({ hasText: 'grok-us' })
      .waitFor({ timeout: 5000 })

    // Set Default agent to codex-us in UI.
    await page.getByRole('combobox', { name: /Default agent|默认智能体/ }).click({ timeout: 5000 })
    await page.getByRole('option', { name: /codex-us/ }).click({ timeout: 5000 })
    await page.waitForFunction(async () => {
      const r = await window.api.runtime.call({ method: 'settings.getAgentProfiles' })
      return r.ok && r.result.defaultProfileId !== null
    })

    await page
      .getByText(/^(返回应用|Back to app)$/)
      .first()
      .click({ timeout: 5000 })
    console.log('PASS settings edit, command inspect, grok registration, and host default switch')

    const { profiles } = await rpc('settings.getAgentProfiles')
    for (const targetName of ['codex-us', 'codex-jose']) {
      await openProfile(
        profiles.find((row) => row.name === targetName),
        'chat'
      )
    }
    await openProfile(
      profiles.find((row) => row.name === 'codex-jose'),
      'terminal'
    )
    await checkLabels(page)

    // Verify real stub argv/env/model/effort for codex-jose Chat.
    await expectDelivery('us', 'test codex-us')
    await expectDelivery('jose', 'test codex-jose')
    await waitForCondition(() => readJsonLines(join(bin, 'jose.turn_params')).length > 0)
    const joseSpawn = readJsonLines(join(bin, 'jose.spawns')).at(-1)
    assert(joseSpawn.argv.includes('--search'), JSON.stringify(joseSpawn.argv))
    assert(!joseSpawn.argv.includes('--orca-mode=1'), JSON.stringify(joseSpawn.argv))
    assert.equal(joseSpawn.env.CUSTOM_FLAG, 'yes')
    assert.equal(joseSpawn.env.CODEX_HOME, null)
    assert.equal(joseSpawn.env.HTTP_PROXY, null)
    const joseThread = readJsonLines(join(bin, 'jose.threads')).at(-1)
    assert.equal(joseThread.model, 'gpt-5.2-codex')
    const joseTurn = readJsonLines(join(bin, 'jose.turn_params')).at(-1)
    assert.equal(joseTurn.effort, 'high')
    console.log('PASS codex-jose Chat stub received model, effort, args, and isolated env')

    // Verify wrapper connection failure surfaces actionable terminal error, then launch cleanly and disable before restore.
    const extraProfile = profiles.find((row) => row.name === 'codex-extra')
    writeFileSync(join(bin, 'extra.connect-fail'), '1')
    const failRes = await page.evaluate(
      (req) => window.api.runtime.call({ method: 'agent.launchNamedProfile', params: req }),
      {
        agent: 'codex',
        surface: 'chat',
        profileBinding: extraProfile.binding,
        target: { kind: 'existing', worktree: `id:${trees.worktrees[0].id}` },
        presentation: 'focused',
        operationId: `${Date.now()}-${crypto.randomUUID().replaceAll('-', '')}`
      }
    )
    assert.equal(failRes.ok, false)
    assert.match(failRes.error.message, /agent_profile_connect_failed:codex-extra/)
    unlinkSync(join(bin, 'extra.connect-fail'))
    await openProfile(extraProfile, 'chat')
    await expectDelivery('extra', 'test codex-extra')
    await rpc('settings.mutateAgentProfiles', {
      type: 'enable',
      binding: extraProfile.binding,
      enabled: false
    })
    for (const [query, info] of opened) {
      if (info.name === 'codex-extra') {
        opened.set(query, { ...info, enabled: false })
      }
    }
    console.log('PASS wrapper connect failure hint and direct launch guard')

    for (const [input, { name }] of opened) {
      if (!input.sessionId || name === 'codex-extra') {
        continue
      }
      await page.waitForFunction(
        async (params) => {
          const r = await window.api.runtime.call({ method: 'agentSession.accountUsage', params })
          return r.ok && r.result.status === 'ok'
        },
        input,
        { timeout: 15000, polling: 500 }
      )
      const usage = await rpc('agentSession.accountUsage', input)
      assert.deepEqual(usage.account, { kind: 'profile', name })
      assert.equal(usage.rateLimits.session.usedPercent, name === 'codex-us' ? 17 : 46)
      assert.equal(usage.reset, undefined)
      const fork = await page.evaluate(
        (params) => window.api.runtime.call({ method: 'aiVault.prepareSessionResume', params }),
        {
          sourceChat: { sessionId: input.sessionId, workspaceId: trees.worktrees[0].id },
          fork: true
        }
      )
      assert.equal(fork.ok, false)
      assert.match(fork.error.message, /uses a Codex instance/)
    }
    await verifyAccountSnapshots(rpc, profiles)
    console.log('PASS concurrent tabs and independent usage readings')

    const { binding, name } = profiles.find((p) => p.name === 'codex-us')
    for (const change of [{ type: 'enable', enabled: false }, { type: 'remove' }]) {
      const rejected = await page.evaluate(
        (params) => window.api.runtime.call({ method: 'settings.mutateAgentProfiles', params }),
        { ...change, binding }
      )
      assert.equal(rejected.ok, false)
      assert.match(rejected.error.message, /agent_profile_terminal_active/)
    }
    for (const next of ['US renamed', name]) {
      await rpc('settings.mutateAgentProfiles', { type: 'rename', name: next, binding })
      await page.evaluate(() =>
        window.dispatchEvent(new Event('orca:local-codex-profiles-changed'))
      )
      await page.waitForFunction(
        (label) =>
          document.body.innerText.includes(`${label} · test codex-us`) &&
          document.body.innerText.includes(`${label} · Terminal`),
        next,
        { timeout: 5000 }
      )
    }
    console.log('PASS active terminal mutation guard and live rename')
  } finally {
    await closeElectronAppForE2E(
      app,
      stage === 'settings' || stage === 'seed' ? {} : { cleanupDaemonsForUserDataDir: dir }
    )
  }
}

let complete = false
const keep = setInterval(() => {}, 1000)
try {
  if (process.argv.includes('--models')) {
    await launch('native')
  } else if (process.argv.includes('--native')) {
    await launch('native')
    await launch('native-restore')
  } else if (process.argv.includes('--orchestration')) {
    await launch('orchestration')
  } else {
    await launch('seed')
    await launch('settings')
    await launch('restore')
  }
  complete = true
} finally {
  if (!complete) {
    const { cleanupE2EDaemons } =
      await import('../../../../tests/e2e/desktop/electron-fixtures/electron-process-shutdown.ts')
    await cleanupE2EDaemons(dir)
  }
  clearInterval(keep)
}
