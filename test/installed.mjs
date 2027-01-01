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
const { seedAdmin, adminEmail } = await import('../src/services/seed-admin.ts')
const servers = []
let releaseEstimate
const slowEstimate = new Promise((resolve) => {
  releaseEstimate = resolve
})
const { Users } = await import('../src/models/index.ts')
async function serve(name) {
  const dir = resolve('../' + name + '/dist')
  const host = express()
  if (name === 'frontend') {
    host.get('/api/network', async (_req, res) => {
      await slowEstimate
      res.json({ city: 'Example City', region: 'KL', country: 'IN' })
    })
  }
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
  for (let i = 0; i < 50 && !(await Users.exists({ email, 'lastDevice.display': { $exists: true } })); i++)
    await page.waitForTimeout(100)
  assert(
    await Users.exists({ email, 'lastDevice.display': { $exists: true } }),
    'Device reporting waited for the network',
  )
  releaseEstimate()
  await click('Categories')
  await page.waitForFunction(() => document.querySelectorAll('.category-photo > img').length === 11)
  await snap('categories-new')
  await click('Edit Movies to Watch')
  await click('Forest cover')
  await click('Save category')
  await loc('dialog').waitFor({ state: 'hidden' })
  await page.reload()
  await button('Lock now').waitFor()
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
  for (const [action, subject, submit] of [
    ['Give feedback', 'More travel covers', 'Send feedback'],
    ['Report a problem', 'Calendar on mobile', 'Send report'],
  ]) {
    await click(action)
    await loc('.mailbox input').fill(subject)
    await loc('.mailbox textarea').fill('Here is an example from my workspace.')
    await click(submit)
    await loc('.mail-history .mine').waitFor()
    await loc('dialog[aria-label="Conversation"] button[aria-label="Close"]').click()
  }
  const memberPage = page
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
    const user = await seedAdmin('')
    settings.ADMIN_ORIGIN = admin
    settings.ADMIN_USER_ID = user.id
    const adminContext = await browser.newContext({
      viewport: { width: 1320, height: 888 },
      reducedMotion: 'reduce',
    })
    page = await adminContext.newPage()
    page.setDefaultTimeout(11000)
    const checkVisibility = async (name, label) => {
      const input = loc('[name=' + name + ']')
      const value = await input.inputValue()
      assert.equal(await input.getAttribute('type'), 'password')
      await click('Show ' + label)
      assert.equal(await input.getAttribute('type'), 'text')
      assert.equal(await input.inputValue(), value)
      await click('Hide ' + label)
      assert.equal(await input.getAttribute('type'), 'password')
      assert.equal(await input.inputValue(), value)
    }
    await page.goto(admin)
    await loc('[name=email]').fill(adminEmail)
    await loc('[name=password]').fill(user.password)
    await checkVisibility('password', 'password')
    await snap('admin-login')
    assert.match(await loc('.access form').evaluate((el) => getComputedStyle(el).backdropFilter), /blur\(/)
    assert.equal(await loc('[name=secret]').count(), 0)
    await click('Sign in')
    await button('PIN').waitFor()
    await click('Passphrase')
    await loc('[name=secret]').fill('Test phrase')
    await checkVisibility('secret', 'passphrase')
    await click('Show passphrase')
    await click('PIN')
    assert.equal(await loc('[name=secret]').getAttribute('type'), 'password')
    assert.equal(await loc('[name=secret]').inputValue(), '')
    await snap('admin-choose')
    await click('Pattern')
    await page.setViewportSize({ width: 375, height: 820 })
    await snap('admin-pattern')
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const pattern = async () => {
      for (const n of '14789') await click('Dot ' + n)
    }
    await pattern()
    await click('Continue')
    await pattern()
    await click('Set app lock')
    await click('Change password')
    await snap('admin-security')
    const replacement = randomUUID()
    await loc('[name=password]').fill(replacement)
    await loc('[name=confirmPassword]').fill(replacement)
    await checkVisibility('password', 'new password')
    await checkVisibility('confirmPassword', 'confirm new password')
    await click('Change password')
    await page.getByText(/Password changed/).waitFor()
    await click('App lock')
    await page.setViewportSize({ width: 1320, height: 900 })
    await snap('admin-pattern-settings')
    assert.match(await loc('.security').evaluate((el) => getComputedStyle(el).backdropFilter), /blur\(/)
    const panels = await loc('.security .dots').evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().top),
    )
    assert.equal(panels.length, 2)
    assert(Math.abs(panels[0] - panels[1]) < 2, 'Current and new patterns must align')
    await page.setViewportSize({ width: 375, height: 820 })
    await click('PIN')
    await pattern()
    await loc('[name=secret]').fill('238651')
    await loc('[name=confirm]').fill('238651')
    await checkVisibility('secret', 'new PIN')
    await checkVisibility('confirm', 'confirm PIN')
    await click('Save app lock')
    await page.getByText(/App lock changed/).waitFor()
    await page.reload()
    await button('Lock now').waitFor()
    assert.equal(await loc('.access').count(), 0)
    await click('Open menu')
    await click('Overview')
    await loc('.person').first().waitFor()
    const other = await adminContext.newPage()
    await other.goto(admin)
    await other.getByRole('button', { name: 'Lock now', exact: true }).first().waitFor()
    await other.bringToFront()
    await page.reload()
    await page.bringToFront()
    await button('Lock now').waitFor()
    assert.equal(await loc('.access').count(), 0)
    await click('Lock now')
    await other.getByRole('button', { name: 'Sign in', exact: true }).first().waitFor()
    assert.equal(await other.locator('.person').count(), 0)
    await other.close()
    await loc('[name=secret]').fill('238651')
    await checkVisibility('secret', 'PIN')
    await click('Unlock')
    await click('Open menu')
    await click('Sign out')
    await loc('[name=email]').fill(adminEmail)
    await loc('[name=password]').fill(replacement)
    await click('Sign in')
    await loc('[name=secret]').fill('238651')
    await click('Unlock')
    await page.setViewportSize({ width: 1320, height: 888 })
    await loc('.person').first().waitFor()
    await snap('console-overview')
    assert.equal(await button('Appearance').count(), 0)
    await click('Switch to light mode')
    await loc('html[data-admin="light"]').waitFor()
    await click('Users')
    await loc('.person').first().waitFor()
    const checkWidth = async (width) => {
      await page.setViewportSize({ width, height: 888 })
      await page.waitForTimeout(280)
      assert(
        await page.evaluate(() => {
          const elements = document.querySelectorAll('.user-row, .report, .records, .activity-feed')
          return (
            document.documentElement.scrollWidth <= innerWidth &&
            [...elements].every((el) => el.scrollWidth <= el.clientWidth + 1)
          )
        }),
        'Dashboard overflow at ' + width,
      )
    }
    await loc('.location').filter({ hasText: 'Example City, KL, India' }).waitFor()
    await loc('.device-toggle').filter({ hasText: 'Chrome' }).waitFor()
    await loc('.report').filter({ hasText: 'Screen' }).waitFor()
    await loc('.usage').filter({ hasText: 'Storage used' }).waitFor()
    await snap('console-users-light')
    assert.match(await loc('.records').evaluate((el) => getComputedStyle(el).backdropFilter), /blur\(/)
    // Reproduce a member who has not opened the app since reporting was introduced.
    const usersRoute = '**/api/admin/users?*'
    await page.route(usersRoute, async (route) => {
      const response = await route.fetch()
      const json = await response.json()
      for (const row of json.data.rows) {
        for (const field of ['lastDevice', 'lastSeenAt', 'networkLocation', 'sharedLocation'])
          delete row[field]
        row.online = false
      }
      await route.fulfill({ response, json })
    })
    await click('Refresh')
    await loc('.report').filter({ hasText: 'Awaiting first report' }).waitFor()
    assert.doesNotMatch(await loc('.report').innerText(), /Example City|Chrome/)
    await snap('console-unreported')
    await page.unroute(usersRoute)
    await click('Refresh')
    await loc('.report').filter({ hasText: 'Example City' }).waitFor()
    await click('Hide device and location for Ari Fields')
    assert.equal(await loc('.report').count(), 0)
    await click('Show device and location for Ari Fields')
    await click('Switch to dark mode')
    await loc('html[data-admin="dark"]').waitFor()
    for (const width of [320, 555, 768, 860, 992, 1081, 1151, 1320]) await checkWidth(width)
    await snap('console-users')
    await click('Ban')
    await click('Cancel')
    await click('Delete')
    assert(await button('Delete account').isDisabled())
    await click('Cancel')
    await loc('.chev').first().click()
    const frame = page.frameLocator('iframe')
    const inSpace = (name) => frame.getByRole('button', { name, exact: true }).first()
    await inSpace('Film festival').waitFor()
    assert.equal(await inSpace('Add item').count(), 0)
    await frame.locator('html[data-theme="dark"]').waitFor()
    await snap('console-space')
    await inSpace('Film festival').click()
    await frame.getByText('Item details').first().waitFor()
    assert.equal(await inSpace('Edit').count(), 0)
    assert.equal(await inSpace('Mark completed').count(), 0)
    await page.keyboard.press('Escape')
    await inSpace('Categories').click()
    await frame.locator('.catbody').first().waitFor()
    assert.equal(await frame.locator('.grip,.edit').count(), 0)
    await inSpace('Gallery').click()
    await frame.locator('.library-grid img').first().waitFor()
    assert.equal(await inSpace('Add files').count(), 0)
    await frame.locator('.library-grid button').first().click()
    await frame.locator('.viewer img').waitFor()
    assert.equal(await inSpace('Replace').count(), 0)
    await page.keyboard.press('Escape')
    await click('Account details')
    await page.getByText(/13\.1°/).waitFor()
    await snap('admin-profile')
    await click('Bucket list 1')
    await page.getByText('Film festival').first().click()
    await page.getByText('2032-02-29').waitFor()
    await click('Media 1')
    await page.waitForFunction(() => document.querySelector('.asset img')?.naturalWidth === 192)
    assert.doesNotMatch(await loc('.asset').first().innerText(), /[0-9a-f]{24}/i)
    await snap('admin-files')
    await page.setViewportSize({ width: 375, height: 820 })
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await loc('.identity').scrollIntoViewIfNeeded()
    await snap('admin-small')
    await click('Dismiss details')
    await click('Back to users')
    await loc('.person').first().waitFor()
    await page.waitForFunction(() => {
      const tabs = document.querySelector('.records .tabs')
      return tabs && tabs.scrollWidth <= tabs.clientWidth
    })
    await snap('console-mobile')
    await click('Open menu')
    await click('Admin activity')
    const opened = loc('.activity-feed article').filter({ hasText: 'Opened a file' }).first()
    await opened.waitFor()
    assert.match(await opened.innerText(), /Ari Fields/)
    assert.match(await opened.innerText(), /192\.png/)
    assert.doesNotMatch(await loc('.activity-feed').innerText(), /[0-9a-f]{24}/i)
    await snap('console-activity-mobile')
    await checkWidth(1320)
    await snap('console-activity')
    await click('Inbox')
    const letter = (subject) => loc('.letter').filter({ hasText: subject }).first()
    await letter('Calendar on mobile').waitFor()
    await snap('admin-inbox')
    await letter('More travel covers').click()
    await loc('.conversation textarea').fill('Thanks for the suggestion!')
    await click('Send reply')
    await loc('.parcel.admin').waitFor()
    await click('Back to inbox')
    for (const allow of [false, true]) {
      await click('New notification')
      await loc('.people-list button').filter({ hasText: email }).first().click()
      await loc('.composer input[maxlength="120"]').fill(allow ? 'Share your ideas' : 'Scheduled update')
      await loc('.composer textarea').fill('We have a new release on the way.')
      if (allow) await page.getByRole('switch', { name: 'Allow replies' }).click()
      await snap(allow ? 'admin-send-replies' : 'admin-send-notification')
      await click('Review notification')
      await click('Send notification')
      await page.getByText('Notification sent to 1 user.').waitFor()
      await letter(allow ? 'Share your ideas' : 'Scheduled update').waitFor()
    }
    const consolePage = page
    page = memberPage
    await page.bringToFront()
    await page.reload()
    await loc('.layout, input[autocomplete="one-time-code"], .lock-form, input[type="password"]')
      .first()
      .waitFor()
    if (!(await loc('.layout').count())) await lock.unlock()
    await click('Notifications')
    const mail = (subject) => loc('.mail-row').filter({ hasText: subject }).first()
    await mail('More travel covers').waitFor()
    await snap('member-inbox')
    await loc('.mailbox').getByRole('button', { name: 'Give feedback' }).click()
    await loc('dialog[aria-label="Give feedback"] input').waitFor()
    await click('Inbox')
    await mail('More travel covers').click()
    await page.getByText('Thanks for the suggestion!').waitFor()
    await click('Inbox')
    await mail('Scheduled update').click()
    await page.getByText('Replies are turned off for this notification.').waitFor()
    assert.equal(await loc('.mailbox textarea').count(), 0)
    await click('Inbox')
    await mail('Share your ideas').click()
    await loc('.mailbox textarea').fill('Please include more photos.')
    await click('Send reply')
    await loc('.mail-history .mine').waitFor()
    await page.setViewportSize({ width: 375, height: 820 })
    await snap('member-reply')
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    page = consolePage
    await page.bringToFront()
    await click('Refresh')
    await letter('Please include more photos.').click()
    await page.getByText('Please include more photos.').waitFor()
    await checkWidth(375)
    await snap('admin-thread-mobile')
    console.log('User feedback, problem reports, notification reply permissions and inbox delivery passed')
    await click('Open menu')
    await click('Users')
    await click('Ban')
    await click('Ban account')
    await button('Unban').waitFor()
    await click('Unban')
    await click('Unban account')
    await button('Ban').waitFor()
    await click('Delete')
    await loc('dialog input').fill(email)
    await click('Delete account')
    await page.getByText('No users to show').waitFor()
    await click('Open menu')
    await click('Sign out')
    await button('Sign in').waitFor()
    console.log(
      'Admin setup, pattern, PIN, password change, relock, profile, entries, media, log, mobile and sign out passed',
    )
  }
} catch (e) {
  if (page) await snap('installed-failure').catch(() => {})
  throw e
} finally {
  await browser?.close()
  for (const server of servers) server.close()
  await stop()
}
