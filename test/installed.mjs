import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'
import express from 'express'
import { fixture } from './fixture.ts'
import { lockChecks } from './browser-lock.mjs'

const { app, stop } = await fixture()
const { settings } = await import('../src/config/index.ts')
const { Users } = await import('../src/models/index.ts')
const servers = []
async function serve(name) {
  const dir = resolve('../' + name + '/dist')
  const host = express()
  host.use(express.static(dir))
  host.use((req, res, next) =>
    req.path.startsWith('/api/') ? app(req, res, next) : res.sendFile(resolve(dir, 'index.html')),
  )
  const server = host.listen(0, '127.0.0.1')
  servers.push(server)
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port
}
let browser, page
mkdirSync('.aurel/screenshots', { recursive: true })
const snap = async (name) => {
  await page.waitForTimeout(300)
  await page.screenshot({ path: '.aurel/screenshots/' + name + '.png' })
}
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const click = (name) => button(name).click()
const loc = (selector) => page.locator(selector)
const email = 'preview@example.test',
  password = randomUUID()
try {
  const site = await serve('frontend')
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const ctx = await browser.newContext({
    viewport: { width: 1320, height: 888 },
    reducedMotion: 'reduce',
    colorScheme: 'dark',
  })
  page = await ctx.newPage()
  page.setDefaultTimeout(11000)
  const lock = lockChecks(page)
  await page.goto(site)
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  const cache = await page.evaluate(async () => {
    const keys = await caches.keys()
    const entries = await Promise.all(
      keys.map(async (k) => (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname)),
    )
    return entries.flat()
  })
  assert(cache.includes('/index.html') && cache.includes('/favicon/512.png'))
  assert(cache.every((path) => !path.startsWith('/api/')))
  const manifest = await page.evaluate(async () =>
    (await fetch(document.querySelector('link[rel=manifest]').href)).json(),
  )
  assert.equal(manifest.display, 'standalone')
  await click('Create account')
  await loc('input[name=name]').fill('Ari Fields')
  await loc('input[name=email]').fill(email)
  await loc('input[name=password]').fill(password)
  await click('Create account')
  await click('I saved my code')
  await lock.setup()
  await click('Categories')
  await page.waitForFunction(() => document.querySelectorAll('.category-photo > img').length === 11)
  await snap('categories-new')
  await click('Edit Movies to Watch')
  await click('Forest cover')
  await click('Save category')
  await loc('dialog').waitFor({ state: 'hidden' })
  await page.reload()
  await lock.unlock()
  await loc('.category-photo > img[src$="forest.webp"]').first().waitFor()
  await loc('.catbody').filter({ hasText: 'Movies to Watch' }).click()
  await click('Add item')
  await loc('[placeholder="What do you want to do?"]').fill('Film festival')
  await loc('.use-category-cover img[src$="forest.webp"]').waitFor()
  await click('Target date')
  const field = page.getByLabel('Type Target date')
  await field.pressSequentially('29022031')
  assert.equal(await field.inputValue(), '29/02/2031')
  assert(await button('Apply').isDisabled())
  await field.fill('29022032')
  assert.equal(await field.inputValue(), '29/02/2032')
  await snap('calendar-new')
  await field.press('Enter')
  assert.match(await button('Target date').innerText(), /29\/02\/2032/)
  await loc('form button.primary').last().click()
  await loc('dialog').waitFor({ state: 'hidden' })
  await click('Gallery')
  await click('Add files')
  await loc('dialog input[type=file]').setInputFiles('../frontend/public/favicon/192.png')
  await page.waitForFunction(() => document.querySelector('.library-grid img')?.naturalWidth === 192)
  await click('Settings')
  await button('Install Aurel').waitFor()
  await ctx.grantPermissions(['geolocation'], { origin: site })
  await ctx.setGeolocation({ latitude: 13.123, longitude: 72.349 })
  await click('Share approximate location')
  await click('Share once')
  await button('Remove location').waitFor()
  await ctx.setOffline(true)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page
    .getByText(/offline/i)
    .first()
    .waitFor()
  assert.equal(await loc('.layout').count(), 0)
  await ctx.setOffline(false)
  await page.reload()
  await lock.unlock()
  await button('Remove location').waitFor()
  console.log('PWA offline reload, private media, location consent, covers and leap dates passed')
  if (existsSync('../admin/dist/index.html')) {
    const admin = await serve('admin')
    const user = await Users.findOne({ email }).lean()
    settings.ADMIN_ORIGIN = admin
    settings.ADMIN_USER_ID = user._id
    page = await browser.newPage({ viewport: { width: 1320, height: 888 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(11000)
    await page.goto(admin)
    await loc('[name=email]').fill(email)
    await loc('[name=password]').fill(password)
    await loc('[name=secret]').fill('238651')
    await click('Sign in')
    await loc('.person').first().click()
    await page.getByText(/13\.1°/).waitFor()
    await snap('admin-profile')
    await click('Bucket list 1')
    await page.getByText('Film festival').first().click()
    await page.getByText('2032-02-29').waitFor()
    await click('Media 1')
    await page.waitForFunction(() => document.querySelector('.asset img')?.naturalWidth === 192)
    await snap('admin-files')
    await page.setViewportSize({ width: 375, height: 820 })
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await loc('.identity').scrollIntoViewIfNeeded()
    await snap('admin-small')
    await click('Access log')
    await page.getByText('Opened file').first().waitFor()
    await click('Sign out')
    await button('Sign in').waitFor()
    console.log('Admin authentication, profile, entries, media, log, mobile and sign out passed')
  }
} catch (e) {
  if (page) await snap('installed-failure').catch(() => {})
  throw e
} finally {
  await browser?.close()
  for (const server of servers) server.close()
  await stop()
}
