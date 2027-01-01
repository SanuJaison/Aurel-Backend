import { fixture } from './fixture.ts'
import { lockChecks } from './browser-lock.mjs'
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
  const browserContext = await b.newContext({
    viewport: { width: 1370, height: 870 },
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  })
  page = await browserContext.newPage()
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
  await click('Create account')
  await loc('input[name=name]').fill('Mira')
  await loc('input[name=email]').fill('mira@example.test')
  await loc('input[name=password]').fill(randomUUID())
  await click('Create account')
  await click('I saved my code')
  await lock.setup()
  await role('Add item').waitFor()
  const second = await page.context().newPage()
  const secondLock = lockChecks(second)
  await second.goto(base + '/items')
  await secondLock.unlock()
  await second.reload()
  await second.getByRole('button', { name: 'Lock now', exact: true }).first().waitFor()
  await page.bringToFront()
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.reload()
  await role('Add item').waitFor()
  await click('Lock now')
  await second.getByLabel('PIN', { exact: true }).waitFor()
  await second.close()
  console.log('User tab switch, reload, independent grants and shared manual lock passed')
  await input('PIN').waitFor()
  await snap('locked')
  await lock.unlock()
  await snap('empty')
  console.log('Registered user and entered workspace')
  await click('Add item')
  const itemTitle = loc('input[placeholder="What do you want to do?"]')
  await itemTitle.fill('Visit the Alps')
  await page.setViewportSize({ width: 360, height: 435 })
  await page.waitForTimeout(450)
  const visibleInput = async (field) => {
    const inputRect = await field.boundingBox()
    assert(
      inputRect.y >= 0 && inputRect.y + inputRect.height <= page.viewportSize().height,
      'Field outside keyboard viewport ' + JSON.stringify(inputRect),
    )
    assert(
      await field.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return document.elementFromPoint(box.x + 10, box.y + box.height / 2) === el
      }),
      'Input obscured by modal controls',
    )
  }
  await visibleInput(itemTitle)
  await snap('web-keyboard-editor')
  // Some mobile browsers pan the visual viewport without changing window.innerHeight.
  await page.evaluate(() => {
    const view = window.visualViewport
    Object.defineProperties(view, {
      height: { value: 290, configurable: true },
      offsetTop: { value: 32, configurable: true },
    })
    view.dispatchEvent(new Event('resize'))
  })
  await page.waitForTimeout(350)
  const editor = await loc('dialog[open] .sheet').last().boundingBox()
  assert(
    editor.y >= 32 && editor.y + editor.height <= 323,
    'Editor covered by keyboard ' + JSON.stringify(editor),
  )
  await visibleInput(itemTitle)
  await page.evaluate(() => {
    const view = window.visualViewport
    delete view.height
    delete view.offsetTop
    view.dispatchEvent(new Event('resize'))
  })
  await page.waitForTimeout(270)
  await click('Status')
  await loc('.popup input').fill('Plann')
  await page.waitForTimeout(350)
  await visibleInput(loc('.popup input'))
  await page.getByRole('option', { name: 'Planned' }).click()
  await page.setViewportSize({ width: 1370, height: 870 })
  await page.waitForTimeout(300)
  await click('Cover 5')
  await page.waitForFunction(() => document.querySelector('.picks .photo-4 img')?.naturalWidth > 0)
  console.log('Short item modal, keyboard input, dropdown and WebP cover passed')
  await click('Target date')
  await snap('calendar')
  await escape()
  await snap('item')
  await loc('form button.primary').last().click()
  await role('Visit the Alps').first().waitFor()
  console.log('First save')
  const cats = await fromPage('categories')
  const items = [
    'See Mount Fuji',
    'Take a pottery class',
    'Go to a music festival',
    'Stay in a forest cabin',
    'Visit Kyoto',
    'Make pasta from scratch',
    'See the northern lights',
    'Learn to surf',
  ]
  for (let i = 7; i >= 0; i--) {
    await fromPage('items', 'POST', {
      categoryId: cats[[3, 5, 8, 4, 3, 6, 9, 5][i]].id,
      title: items[i],
      description: '',
      notes: '',
      location: '',
      tags: ['test'],
      status: ['Planned', 'In progress', 'Not started', 'Completed'][i % 4],
      priority: 'High',
      currency: 'USD',
      estimatedBudget: 10,
      targetDate: '',
      completedAt: '',
      cover: i,
      coverImage: '',
      media: [],
      starred: i % 3 === 0,
      referenceLinks: [],
      fields: [],
    })
  }
  await page.reload()
  await role('Lock now').waitFor()
  await loc('article').first().waitFor()
  await snap('populated')
  const pos = async () =>
    page.evaluate(() => [
      document.documentElement.clientWidth,
      document.querySelector('article').getBoundingClientRect().x,
      document.querySelector('article').getBoundingClientRect().width,
    ])
  const before = await pos()
  console.log('Gutter width', 1370 - before[0])
  await click('See Mount Fuji')
  await snap('detail')
  assert.deepEqual(await pos(), before)
  await click('Mark completed')
  await role('Reopen').waitFor()
  await click('Close')
  await loc('dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(before, await pos())
  console.log('Scrollbar test', before)
  await click('Dashboard')
  await snap('dashboard')
  assert(
    await loc('.dashboard .empty-widget')
      .first()
      .evaluate((el) => el.clientHeight < 120),
  )
  assert(await loc('.dashboard .mini-cats').evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
  await loc('.stats button').filter({ hasText: 'In progress' }).click()
  await loc('article').first().waitFor()
  assert.equal(await loc('article').count(), 2)
  await click('Dashboard')
  await loc('.stats button').filter({ hasText: 'Pending' }).click()
  await loc('article').first().waitFor()
  assert.equal(await loc('article').count(), 4)
  await click('Categories')
  await snap('categories')
  await click('Customize')
  await snap('custom')
  await click('Navigation')
  await snap('nav')
  await click('Typography')
  await loc('input[placeholder="Welcome back"]').fill('Hello')
  await click('Save changes')
  await click('Apply changes')
  await loc('.toast')
    .getByText('Customization saved')
    .first()
    .waitFor({ timeout: 3600 })
    .catch(() => {})
  await click('Settings')
  await snap('settings')
  await click('Gallery')
  await click('Add files')
  await loc('input[type=file]').setInputFiles('../frontend/docs/preview/editorial.png')
  await loc('.library-grid button').first().waitFor()
  await snap('gallery')
  console.log('Gallery upload and customizations')
  await page.reload()
  await role('Lock now').waitFor()
  await loc('.library-grid button').first().waitFor()
  await page.waitForFunction(() => document.querySelector('.library-grid img')?.naturalWidth > 0)
  assert.equal((await fromPage('auth/me')).preferences.labels.greeting, 'Hello')
  await click('My bucket list')
  for (const width of [320, 375, 390, 640, 768, 960, 1100, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await page.waitForTimeout(150)
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'overflow at ' + width,
    )
    if (width === 390) {
      await snap('phone')
      await click('Open menu')
      await click('Customize')
      await snap('phone-custom')
      await click('Customize section')
      await page.getByRole('option', { name: 'Navigation' }).click()
      await loc('.panel .sortable').first().waitFor()
      await click('Open menu')
      await click('My bucket list')
    }
  }
  await page.setViewportSize({ width: 1370, height: 870 })
  await click('Filters')
  await click('Sort by')
  await page.getByRole('option', { name: 'Custom order' }).click()
  await click('Apply filters')
  await loc('.arrange .grip').nth(8).waitFor({ state: 'attached' })
  const ids = await loc('.arrange .grip').evaluateAll((buttons) =>
    buttons.map((button) => button.getAttribute('aria-label').split(' ')[1]),
  )
  assert.equal(ids.length, 9)
  await role('Reorder ' + ids[0]).focus()
  for (const key of ['Space', 'ArrowRight', 'Space']) {
    await page.keyboard.press(key)
    await page.waitForTimeout(240)
  }
  await page.waitForTimeout(400)
  assert.equal((await fromPage('items?sort=Custom%20order')).items[1].id, ids[0])
  console.log('Custom card order saved')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.mouse.move(950, 550)
  await page.mouse.wheel(0, 130)
  await page.waitForTimeout(400)
  const scroll = await page.evaluate(() => window.scrollY)
  assert(scroll > 0)
  await click('Add item')
  const opening = await page.evaluate(() => window.scrollY)
  await page.mouse.move(50, 160)
  await page.mouse.wheel(0, 220)
  await page.waitForTimeout(340)
  assert.equal(await page.evaluate(() => window.scrollY), opening)
  await page.mouse.move(675, 630)
  await page.mouse.wheel(0, 160)
  await page.waitForTimeout(340)
  assert(await loc('.sheet').evaluate((el) => el.scrollTop > 0))
  assert.equal(await loc('.sheet').evaluate((el) => getComputedStyle(el).scrollbarWidth), 'none')
  await escape()
  console.log('Wheel scrolling and modal lock passed')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await click('Settings')
  for (const name of ['Export JSON', 'Download full backup']) {
    const dl = page.waitForEvent('download')
    await click(name)
    assert.equal(await (await dl).failure(), null)
  }
  console.log('Both backup downloads passed')
  await click('Customize')
  await click('Button fill')
  const field = input('Hex Button fill')
  await field.fill('#95e7cb')
  await escape()
  const brandName = input('Workspace name')
  await brandName.fill('My space')
  await loc('.brand-preview .default-mark').waitFor()
  assert.equal(await loc('.brand-preview .brand-name').innerText(), 'My space')
  await click('Custom logo')
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#ddd"/></svg>',
  )
  await loc('input[type=file]').setInputFiles({
    name: 'demo.svg',
    mimeType: 'image/svg+xml',
    buffer: svg,
  })
  await loc('dialog').waitFor({ state: 'hidden' })
  const mark = loc('.brand-preview img')
  await mark.waitFor()
  const logoPath = await mark.getAttribute('src')
  assert.equal(await brandName.inputValue(), 'My space')
  await click('Reset workspace name')
  assert.equal(await mark.getAttribute('src'), logoPath)
  assert.equal(await loc('.brand-preview .brand-name').innerText(), 'Aurel')
  await brandName.fill('My journal')
  assert.equal(await mark.getAttribute('src'), logoPath)
  await click('Typography')
  await click('Add font')
  await loc('input[type=file]').setInputFiles('../frontend/public/branding/fonts/manrope.woff2')
  await loc('dialog').waitFor({ state: 'hidden' })
  await click('Navigation')
  const first = role('Reorder dashboard')
  await first.focus()
  for (const key of ['Space', 'ArrowDown', 'Space']) {
    await page.keyboard.press(key)
    await page.waitForTimeout(280)
  }
  await click('Save changes')
  await click('Apply changes')
  await page.waitForTimeout(600)
  const prefs = (await fromPage('auth/me')).preferences
  assert.equal(prefs.dark.primary, '#95e7cb')
  assert(prefs.logo)
  assert.equal(prefs.name, 'My journal')
  assert.equal(await loc('.brand-link .brand-name').innerText(), 'My journal')
  assert.equal(await loc('.brand-link img').getAttribute('src'), logoPath)
  assert(prefs.fonts.display.startsWith('asset:'))
  assert.equal(prefs.nav[1], 'dashboard')
  console.log('Custom SVG, WOFF2, hex and keyboard reorder persisted')
  await click('Gallery')
  await loc('.library-grid button').filter({ hasText: 'demo.png' }).click()
  await loc('dialog input[type=file]').setInputFiles({
    name: 'changed.svg',
    mimeType: 'image/svg+xml',
    buffer: svg,
  })
  await click('Replace everywhere')
  await loc('dialog').getByText('changed.png').first().waitFor()
  await click('Delete')
  await click('Permanently delete')
  await loc('dialog [role=alert]').waitFor()
  await click('Close')
  console.log('Replace and reference protection passed')
  await click('Add files')
  const video = await page.evaluate(async () => {
    const c = document.createElement('canvas')
    c.width = 320
    c.height = 240
    document.body.append(c)
    const ctx = c.getContext('2d')
    const stream = c.captureStream(0)
    const r = new MediaRecorder(stream, { mimeType: 'video/webm' })
    const data = []
    r.ondataavailable = (e) => data.push(e.data)
    const end = new Promise((resolve) => (r.onstop = () => resolve()))
    r.start(250)
    for (let i = 0; i < 28; i++) {
      ctx.fillStyle = 'rgb(' + i * 8 + ',80,98)'
      ctx.fillRect(0, 0, c.width, c.height)
      ctx.fillStyle = 'white'
      ctx.fillRect(i * 8, 0, 70, 70)
      stream.getVideoTracks()[0].requestFrame()
      await new Promise((resolve) => setTimeout(resolve, 55))
    }
    r.stop()
    await end
    c.remove()
    stream.getTracks().forEach((t) => t.stop())
    return Array.from(new Uint8Array(await new Blob(data).arrayBuffer()))
  })
  console.log('Submitted bytes', video.length)
  await loc('input[type=file]').setInputFiles({
    name: 'test.webm',
    mimeType: 'video/webm',
    buffer: Buffer.from(video),
  })
  await loc('.library-grid button').filter({ hasText: 'test.webm' }).click()
  await page.waitForFunction(() => document.querySelector('dialog video').readyState >= 1)
  await page.evaluate(async () => {
    const el = document.querySelector('dialog video')
    el.muted = true
    await el.play()
  })
  await page.waitForFunction(() => document.querySelector('dialog video').currentTime > 0.2)
  await click('Close')
  console.log('Video uploaded and decoded')
  await click('My bucket list')
  await click('Add item')
  await loc('input[placeholder="What do you want to do?"]').fill('New idea')
  await click('Status')
  await input('Find Status').fill('Someday')
  await page.keyboard.press('Enter')
  await click('Target date')
  await input('Type Target date').fill('2031-10-10')
  await click('Apply')
  await loc('form button.primary').last().click()
  await role('New idea').waitFor()
  const result = await fromPage('items')
  assert.equal(result.items[0].status, 'Someday')
  assert.equal(result.items[0].targetDate, '2031-10-10')
  console.log('Custom select and calendar passed')
  await click('Categories')
  const grips = loc('.catgrid .grip')
  const names = (list) => list.evaluateAll((grips) => grips.map((g) => g.getAttribute('aria-label')))
  await grips.nth(10).waitFor({ state: 'attached' })
  const initialCategories = await names(grips)
  const swapped = [initialCategories[1], initialCategories[0], ...initialCategories.slice(2)]
  const a = await grips.nth(0).boundingBox(),
    c = await grips.nth(1).boundingBox()
  await page.mouse.move(a.x + 8, a.y + 8)
  await page.mouse.down()
  await page.mouse.move(c.x + 12, c.y + 8, { steps: 18 })
  await page.waitForTimeout(150)
  await page.mouse.up()
  await page.waitForTimeout(500)
  assert.equal((await fromPage('auth/me')).preferences.categories.length, 11)
  assert.deepEqual(await names(grips), swapped)
  await page.reload()
  await grips.first().waitFor()
  const rail = loc('.rail-categories .grip')
  assert.deepEqual(await names(rail), swapped)
  await rail.first().focus()
  for (const key of ['Space', 'ArrowDown', 'Space']) {
    await page.keyboard.press(key)
    await page.waitForTimeout(180)
  }
  await page.waitForTimeout(500)
  assert.deepEqual(await names(grips), initialCategories)
  await page.reload()
  await grips.first().waitFor()
  assert.deepEqual(await names(rail), initialCategories)
  const dragPair = async (selector) => {
    const pair = loc(selector)
    await pair.nth(1).scrollIntoViewIfNeeded()
    const first = await pair.first().boundingBox()
    const next = await pair.nth(1).boundingBox()
    await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2)
    await page.mouse.down()
    await page.mouse.move(next.x + next.width / 2, next.y + next.height / 2, { steps: 20 })
    await page.mouse.up()
    await page.waitForTimeout(550)
  }
  await dragPair('.catgrid .category-photo')
  assert.deepEqual(await names(rail), swapped)
  await dragPair('.rail-categories .sortable > button:not(.grip)')
  assert.deepEqual(await names(grips), initialCategories)
  await click('Customize')
  await click('Navigation')
  await page.getByRole('switch', { name: 'Live preview' }).click()
  const categoryPanel = '.panel:has(> h3:text-is("Categories")) .grip'
  await dragPair(categoryPanel)
  assert.deepEqual(await names(loc(categoryPanel)), swapped)
  assert.deepEqual(await names(rail), initialCategories)
  console.log('Card and sidebar dragging, keyboard reorder, draft preview and persistence passed')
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
