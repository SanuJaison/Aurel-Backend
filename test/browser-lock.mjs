import { strict as assert } from 'node:assert'

export function lockChecks(page) {
  let grant
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const input = (name) => page.getByLabel(name, { exact: true })
  const pin = '238651'
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname
    if (
      response.ok() &&
      ['/api/auth/lock', '/api/auth/unlock', '/api/auth/password', '/api/auth/resume'].includes(path) &&
      response.status() === 200
    )
      grant = response.json().then((result) => result.data.grant)
  })
  return {
    grant: () => grant,
    async setup() {
      await input('New PIN').fill(pin)
      await button('Continue').click()
      await input('Confirm PIN').fill(pin)
      await button('Set app lock').click()
    },
    async unlock() {
      await input('PIN').waitFor()
      assert.equal(await page.locator('.layout').count(), 0)
      assert.equal(await page.evaluate(async () => (await fetch('/api/items')).status), 423)
      await input('PIN').fill(pin)
      await button('Unlock').click()
      await button('Lock now').waitFor()
    },
  }
}
