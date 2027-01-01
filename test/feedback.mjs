import { fixture } from './fixture.ts'
import { lockChecks, drawToUnlock } from './browser-lock.mjs'
import { chromium } from 'playwright-core'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import express from 'express'
import { once } from 'node:events'
if (!existsSync('../frontend/dist/index.html')) throw Error('Run npm run build in frontend first')
const { app, stop } = await fixture()
const host = express(),
  dir = resolve('../frontend/dist')
host.use(express.static(dir))
host.use((req, res, next) =>
  req.path.startsWith('/api/') ? app(req, res, next) : res.sendFile(resolve(dir, 'index.html')),
)
const server = host.listen(0, '127.0.0.1')
await once(server, 'listening')
const b = await chromium
  .launch({
    channel: 'chrome',
    headless: true,
    ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--disable-features=OverlayScrollbar', '--disable-blink-features=OverlayScrollbars'],
  })
  .catch(async (err) => {
    server.close()
    await stop()
    throw err
  })
let page
try {
  page = await b.newPage({
    viewport: { width: 1370, height: 870 },
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  })
  const loc = (s) => page.locator(s)
  const role = (n) => page.getByRole('button', { name: n, exact: true })
  const click = (n) => role(n).first().click()
  const input = (n) => page.getByLabel(n, { exact: true }).last()
  const errors = []
  const snap = async (n) => {
    await page.waitForTimeout(350)
    await page.screenshot({ path: resolve('.aurel/screenshots/' + n + '.png') })
  }
  const escape = async () => {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(130)
  }
  const lock = lockChecks(page)
  const fromPage = async (path, method = 'GET', data) =>
    page.evaluate(
      async ({ path, method, data, grant }) => {
        const r = await fetch('/api/' + path, {
          method,
          headers: { 'Content-Type': 'application/json', 'X-Aurel': 'web', 'X-Aurel-Unlock': grant },
          body: JSON.stringify(data),
        })
        if (!r.ok) throw Error('request failed ' + path + ' ' + r.status)
        return (await r.json()).data
      },
      { path, method, data, grant: await lock.grant() },
    )
  page.setDefaultTimeout(9000)
  page.on('requestfailed', (r) => {
    if (r.url().includes('127.0.0.1'))
      console.log('Failed', r.url().split('/').slice(3, 5), r.failure()?.errorText)
  })
  page.on('pageerror', (e) => {
    console.error(e.message)
    errors.push(e.message)
  })
  page.on('response', (r) => {
    if (r.status() >= 400 && r.status() !== 409)
      console.log('HTTP', r.status(), r.url().split('/').slice(3, 5).join('/'))
  })
  const base = 'http://127.0.0.1:' + server.address().port
  await page.goto(base)
  await role('Create account').waitFor()
  await snap('login')
  const blur = (selector) =>
    loc(selector)
      .first()
      .evaluate((el) => getComputedStyle(el).backdropFilter)
  assert.match(await blur('.welcome-card'), /blur\(30px\)/)
  await loc('.privacy-note').filter({ hasText: 'Aurel admins' }).waitFor()
  await click('Next background')
  const scene = (name) => loc('.scene img[data-active="true"][src$="' + name + '.webp"]')
  await scene('forest').waitFor()
  await click('Sign-in appearance')
  await click('Light')
  await click('Clear')
  await click('Cancel')
  assert.equal(await page.getAttribute('html', 'data-theme'), 'dark')
  assert.match(await blur('.welcome-card'), /blur\(30px\)/)
  await click('Sign-in appearance')
  await click('Light')
  await click('Clear')
  const interval = page.getByRole('slider', { name: /Change background every/ })
  assert.equal(await interval.inputValue(), '8')
  await interval.press('Home')
  await click('Apply')
  await page.reload()
  await scene('forest').waitFor()
  assert.equal(await page.getAttribute('html', 'data-theme'), 'light')
  assert.match(await blur('.welcome-card'), /blur\(12px\)/)
  await click('Create account')
  await loc('input[name=name]').fill('Mira')
  await loc('input[name=email]').fill('mira@example.test')
  await snap('register-light')
  await scene('tokyo').waitFor({ timeout: 7000 })
  assert.equal(await loc('.scene-controls small').innerText(), '03 / 05')
  assert.equal(await loc('input[name=email]').inputValue(), 'mira@example.test')
  await click('Previous background')
  await scene('forest').waitFor()
  for (const width of [320, 390, 768, 1024]) {
    await page.setViewportSize({ width, height: 830 })
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    if (width === 390) {
      await click('Previous background')
      await scene('travel').waitFor()
      await page.evaluate(() => window.scrollTo(0, 0))
      await snap('register-mobile')
      await click('Sign-in appearance')
      assert.equal(await interval.inputValue(), '4')
      await interval.press('ArrowRight')
      await snap('welcome-options')
      await click('Frosted')
      await click('System')
      await click('Apply')
    }
  }
  assert.equal(await loc('input[name=name]').inputValue(), 'Mira')
  assert.equal(await loc('input[name=email]').inputValue(), 'mira@example.test')
  await page.setViewportSize({ width: 1370, height: 870 })
  const initialPassword = randomUUID()
  await loc('input[name=password]').fill('short')
  await loc('.password-hint').filter({ hasText: 'at least 10' }).waitFor()
  await click('Show password')
  assert.equal(await loc('input[name=password]').getAttribute('type'), 'text')
  await click('Hide password')
  await loc('input[name=password]').fill(initialPassword)
  await loc('.password-hint svg').waitFor()
  await click('Create account')
  await click('I saved my code')
  await snap('lock-setup')
  await lock.setup()
  await role('Add item').first().waitFor()

  const saved = async () => (await fromPage('auth/me')).preferences
  const dialogButton = (n) => loc('dialog[open]').last().getByRole('button', { name: n, exact: true })
  const saveDesign = async () => {
    await click('Save changes')
    await dialogButton('Apply changes').click()
    await loc('.savebar').waitFor({ state: 'detached' })
  }
  await click('Dashboard')
  await loc('.mini-cats button').first().waitFor()
  for (const selector of ['aside', '.top', '.dashboard .panel']) {
    assert.match(await blur(selector), /blur\(30px\)/)
  }
  const layout = await page.evaluate(() => {
    const box = document.querySelector('.dashboard')
    const grid = document.querySelector('.mini-cats')
    return {
      complete: grid.closest('.panel').clientWidth >= box.clientWidth - 3,
      allVisible: grid.scrollHeight <= grid.clientHeight + 1,
      columns: grid.children[0].offsetTop === grid.children[1].offsetTop,
    }
  })
  assert.deepEqual(layout, { complete: true, allVisible: true, columns: true })
  await snap('dashboard-empty')
  await click('Customize')
  await role('Citron').waitFor()
  for (const width of [1370, 390, 1024, 1536]) {
    await page.setViewportSize({ width, height: 870 })
    await page.waitForTimeout(220)
    const grid = await loc('.theme-grid').evaluate((el) => {
      const buttons = [...el.querySelectorAll('button')]
      const last = buttons.at(-1)
      return {
        total: buttons.length,
        columns: buttons.filter((b) => b.offsetTop === buttons[0].offsetTop).length,
        full: Math.abs(last.getBoundingClientRect().right - el.getBoundingClientRect().right) <= 1,
      }
    })
    assert.equal(grid.total, 14)
    assert(grid.full, 'Theme row gap at width ' + width)
    if (width === 390) assert.equal(grid.columns, 2)
    if (width >= 1370) assert.equal(grid.columns, 7)
  }
  await page.setViewportSize({ width: 1370, height: 870 })
  const live = page.getByRole('switch', { name: 'Live preview' })
  assert.equal(await live.getAttribute('aria-checked'), 'true')
  await click('Classic style')
  assert.equal(await blur('aside'), 'none')
  await click('Customize parts')
  await click('Buttons style')
  await page.getByRole('option', { name: 'Liquid', exact: true }).click()
  await saveDesign()
  assert.equal((await saved()).design, 'Classic')
  assert.equal((await saved()).parts.buttons, 'Liquid')
  await page.reload()
  await role('Classic style').waitFor()
  assert.equal(await blur('aside'), 'none')
  assert.match(await blur('.part-toggle'), /blur\(30px\)/)
  await role('Classic style').scrollIntoViewIfNeeded()
  await snap('styles-mixed')
  for (const preset of ['Flat', 'Outline', 'Neumorphic', 'Clay', 'Brutalist', 'Liquid', 'Glass']) {
    await click(preset + ' style')
    assert.equal(await role(preset + ' style').getAttribute('aria-pressed'), 'true')
  }
  await click('Customize parts')
  await click('Match all parts')
  await saveDesign()
  assert.deepEqual((await saved()).parts, {})
  await live.click()
  await click('Solid')
  assert.match(await blur('aside'), /blur\(30px\)/)
  await page.getByRole('switch', { name: 'Live preview' }).click()
  assert.match(await blur('aside'), /blur\(0px\)/)
  await click('Clear')
  await loc('.surface-picker input').first().press('ArrowRight')
  await loc('.surface-picker input').last().press('ArrowLeft')
  assert.match(await blur('aside'), /blur\(13px\)/)
  await saveDesign()
  assert.equal((await saved()).glassOpacity, 11)
  assert.equal((await saved()).glassBlur, 13)
  await page.reload()
  await role('Frosted').waitFor()
  assert.match(await blur('aside'), /blur\(13px\)/)
  await click('Frosted')
  await saveDesign()
  assert.equal(await role('Reset').isDisabled(), true)
  console.log('Welcome scenes, guest appearance, glass preview, save and reload passed')
  const washes = new Set()
  for (const name of ['Crimson', 'Iris', 'Lagoon', 'Citron']) {
    await click(name)
    if (name === 'Iris') await snap('iris-dark')
    washes.add(await page.evaluate(() => getComputedStyle(document.body, '::after').backgroundImage))
  }
  assert.equal(washes.size, 4)
  await loc('.theme-grid').getByRole('button', { name: 'Aurel', exact: true }).click()
  assert.equal(await role('Reset').isDisabled(), true)
  await role('Reset').evaluate((button) => button.click())
  assert.equal(await loc('dialog,.savebar').count(), 0)
  assert.equal((await saved()).mode, 'system')
  await click('Light')
  await click('Rose')
  const selection = await page
    .locator('nav .selected')
    .first()
    .evaluate((e) => getComputedStyle(e).backgroundImage)
  assert.match(selection, /gradient/)
  assert(!selection.includes('255, 255, 255'), 'Selected fill should follow Rose')
  assert.equal(await page.getAttribute('html', 'data-theme'), 'light')
  assert.equal((await saved()).mode, 'system')
  await click('Save changes')
  await snap('confirm')
  await dialogButton('Cancel').click()
  assert.equal((await saved()).mode, 'system')
  await click('Dashboard')
  await dialogButton('Keep editing').click()
  assert(page.url().endsWith('customize'))
  await saveDesign()
  assert.equal((await saved()).mode, 'light')
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
  assert.equal(await role('Reset').isEnabled(), true)
  await snap('appearance-light')
  await click('Appearance mode')
  await dialogButton('System').click()
  await dialogButton('Use in draft').click()
  await saveDesign()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await click('Iris')
  await click('Reset')
  await dialogButton('Cancel').click()
  assert.equal((await saved()).dark.primary, '#ffa4bd')
  await click('Reset')
  await dialogButton('Reset customization').click()
  await loc('.toast').getByText('Customization reset').waitFor()
  assert.equal(await role('Reset').isDisabled(), true)
  assert.equal(await loc('.savebar').count(), 0)
  await click('Dashboard')
  await loc('.dashboard').waitFor()
  assert.equal(await loc('dialog,.previewing').count(), 0)
  assert.deepEqual((await saved()).dark, {})
  await click('Customize')
  await click('Dark')
  await click('System')
  assert.equal(await role('Reset').isDisabled(), true)
  assert.equal(await loc('.savebar').count(), 0)
  await click('Iris')
  await page.goBack()
  await dialogButton('Discard').click()
  await loc('.dashboard').waitFor()
  console.log('Mode, themes, confirm, cancel, browser back and reset passed')
  await click('Settings')
  await click('Alerts, sounds and animations')
  await role('Preview alert').waitFor()
  const soundEvent = loc('.sound-events button').first()
  await soundEvent.click()
  assert.equal(await role('Reset').isEnabled(), true)
  await soundEvent.click()
  assert.equal(await role('Reset').isDisabled(), true)
  assert.equal(await loc('.savebar').count(), 0)
  await snap('feedback')
  await page.setViewportSize({ width: 390, height: 844 })
  await snap('feedback-phone')
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1370, height: 870 })
  await click('Position')
  await page.getByRole('option', { name: 'Top right' }).click()
  await click('Preview alert')
  await loc('.toast[data-position="Top right"]').waitFor()
  await click('Dismiss alert')
  await click('Preview sound')
  await click('Choose sound')
  const wav = Buffer.alloc(8044)
  wav.write('RIFF')
  wav.writeUInt32LE(8036, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(16000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(8000, 40)
  await loc('dialog input[type=file]').setInputFiles({
    name: 'notice.wav',
    mimeType: 'audio/wav',
    buffer: wav,
  })
  await page.getByText('notice.wav', { exact: false }).first().waitFor()
  await click('Preview sound')
  await click('Screen')
  await page.getByRole('option', { name: '404 · Page not found' }).click()
  await input('Title').fill('This page is missing')
  await saveDesign()
  const f = (await saved()).feedback
  assert(f.clip && f.tone === 'Custom' && f.position === 'Top right')
  await page.goto(base + '/unrecognized/path')
  await lock.unlock()
  await page.getByText('This page is missing').waitFor()
  await snap('404')
  await click('Go home')
  await role('Add item').first().waitFor()
  await page.context().setOffline(true)
  await loc('.connection-badge').click()
  await loc('dialog .system-screen').waitFor()
  await snap('offline')
  await page.context().setOffline(false)
  await loc('.connection-badge').waitFor({ state: 'hidden' })
  await role('Add item').first().waitFor()
  await click('Add item')
  assert.equal(await loc('.sheet').evaluate((el) => getComputedStyle(el).scrollbarWidth), 'none')
  await loc('input[placeholder="What do you want to do?"]').fill('Unfinished')
  await escape()
  await dialogButton('Cancel').click()
  assert.equal(await loc('input[placeholder="What do you want to do?"]').inputValue(), 'Unfinished')
  await escape()
  await dialogButton('Discard changes').click()
  await loc('dialog[open]').waitFor({ state: 'hidden' })
  console.log('Alerts, sound upload, 404, offline, scrollbars and discard passed')
  await click('Settings')
  assert(await page.getByLabel('Email', { exact: true }).evaluate((el) => el.readOnly))
  assert.equal(await page.getByLabel('Current password', { exact: true }).count(), 0)
  const newPass = loc('input[aria-label="New password"]')
  const confirmPass = loc('input[aria-label="Confirm new password"]')
  await newPass.fill(initialPassword)
  await confirmPass.fill(randomUUID())
  await click('Change password')
  await page.getByText('Passwords do not match.').waitFor()
  await confirmPass.fill(initialPassword)
  await click('Change password')
  await dialogButton('Update password').click()
  await page.getByText('New password cannot be the same as the current password.').waitFor()
  const fresh = randomUUID()
  await newPass.fill(fresh)
  await confirmPass.fill(fresh)
  await click('Change password')
  await dialogButton('Update password').click()
  await dialogButton('I saved my code').click()
  assert.equal((await fromPage('auth/me')).email, 'mira@example.test')
  await snap('security')
  console.log('Locked email, mismatched passwords, reused password, and new password passed')
  await page.setViewportSize({ width: 360, height: 780 })
  await click('Change app lock')
  await input('Current PIN').fill('238651')
  await dialogButton('Continue').click()
  await dialogButton('Pattern').click()
  const pattern = async () => {
    for (const id of [1, 4, 7, 8, 9]) await click('Dot ' + id)
  }
  await pattern()
  await dialogButton('Continue').click()
  await pattern()
  await dialogButton('Change app lock').click()
  await loc('dialog').waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 1370, height: 870 })
  await click('Lock now')
  await page.setViewportSize({ width: 360, height: 780 })
  await role('Dot 1').waitFor()
  await snap('pattern-lock')
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.equal(await loc('.layout').count(), 0)
  let unlocks = 0
  page.on('request', (req) => {
    if (req.url().endsWith('/auth/unlock')) unlocks++
  })
  await drawToUnlock(page, '.pattern', [1, 7])
  await page.waitForTimeout(350)
  assert.equal(unlocks, 0)
  await drawToUnlock(page, '.pattern', [1, 3, 9])
  await page.getByText(/Incorrect app lock/).waitFor()
  assert.equal(unlocks, 1)
  await drawToUnlock(page, '.pattern')
  await role('Change app lock').waitFor()
  assert.equal(unlocks, 2)
  await click('Change app lock')
  await pattern()
  await dialogButton('Continue').click()
  await dialogButton('Passphrase').click()
  const phrase = randomUUID()
  await input('New Passphrase').fill(phrase)
  await dialogButton('Continue').click()
  await input('Confirm Passphrase').fill(phrase)
  await dialogButton('Change app lock').click()
  await loc('dialog').waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 1370, height: 870 })
  await click('Lock now')
  await input('Passphrase').fill(phrase.slice(0, 5))
  await page.waitForTimeout(1100)
  assert.equal(unlocks, 2)
  await input('Passphrase').fill(phrase.slice(0, 9))
  await page.waitForTimeout(180)
  await input('Passphrase').fill(phrase)
  await role('Change app lock').waitFor()
  assert.equal(unlocks, 3)
  console.log(
    'Automatic PIN, pattern and passphrase checks, short inputs and wrong-pattern retry passed',
  )
  assert.equal(errors.length, 0)
  console.log('All browser checks passed')
} catch (e) {
  console.error(String(e).slice(0, 700))
  if (page) await page.screenshot({ path: resolve('.aurel/screenshots/failure.png') }).catch(() => {})
  process.exitCode = 1
} finally {
  await b.close()
  server.close()
  await stop()
}
