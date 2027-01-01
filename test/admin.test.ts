import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { fixture } from './fixture'

test(
  'Separate administrator access, consent, scoped media and revocation',
  { timeout: 120000 },
  async (t) => {
    const { app, stop } = await fixture()
    t.after(stop)
    const { settings } = await import('../src/config')
    const { Users } = await import('../src/models')
    const origin = 'https://admin.example.test'
    const member = async (name: string) => {
      const client = request
        .agent(app)
        .set('X-Aurel', 'web')
        .set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0) Chrome/133.0')
      const credentials = { name, email: name.toLowerCase() + '@example.test', password: randomUUID() }
      await client.post('/api/auth/register').send(credentials).expect(201)
      const secret = '287471'
      const r = await client
        .put('/api/auth/lock')
        .send({ method: 'pin', secret, confirm: secret })
        .expect(200)
      client.set('X-Aurel-Unlock', r.body.data.grant)
      return {
        client,
        id: r.body.data.user.id as string,
        login: { email: credentials.email, password: credentials.password, secret },
      }
    }
    const admin = request.agent(app).set('X-Aurel', 'admin').set('Origin', origin)
    settings.ADMIN_USER_ID = ''
    settings.ADMIN_ORIGIN = origin
    await admin.get('/api/admin/me').expect(503)
    const a = await member('Owner'),
      b = await member('Member')
    settings.ADMIN_USER_ID = a.id
    await a.client.get('/api/admin/users').set('X-Aurel', 'admin').expect(401)
    await admin
      .post('/api/admin/login')
      .set('Origin', 'https://other.example.test')
      .send(a.login)
      .expect(403)
    await admin.post('/api/admin/login').send(b.login).expect(401)
    await admin
      .post('/api/admin/login')
      .send({ ...a.login, secret: '000000' })
      .expect(401)
    await admin.post('/api/admin/login').send(a.login).expect(200)
    const dir = (await admin.get('/api/admin/users?q=member').expect(200)).body.data
    assert.equal(dir.users, 2)
    assert.equal(dir.rows.length, 1)
    assert.equal(dir.rows[0]._id, b.id)
    const path = '/api/admin/users/' + b.id
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    )
    const file = (await b.client.post('/api/media/upload').attach('files', image, 'dot.png').expect(201))
      .body.data[0]
    const categories = (await b.client.get('/api/categories').expect(200)).body.data
    assert.equal(new Set(categories.map((c: { cover: string }) => c.cover)).size, 11)
    const group = { ...categories[0], cover: 'asset:' + file.id }
    await a.client
      .post('/api/categories')
      .send({ ...group, name: 'Other group' })
      .expect(400)
    await b.client
      .put('/api/categories/' + group.id)
      .send(group)
      .expect(200)
    await b.client.delete(file.url).expect(409)
    await b.client
      .put('/api/account/location')
      .send({ location: { latitude: 12.3456, longitude: -1.283 } })
      .expect(200)
    const profile = (await admin.get(path).expect(200)).body.data
    assert.equal(profile.sharedLocation.latitude, 12.3)
    assert.equal(profile.sharedLocation.longitude, -1.3)
    assert.equal(profile.lastDevice.browser, 'Chrome')
    assert.equal(profile.categories[0].cover, group.cover)
    assert.doesNotMatch(JSON.stringify(profile), /passwordHash|recoveryHash|lockHash|grantHash/)
    const files = (await admin.get(path + '/media').expect(200)).body.data.rows
    assert.equal(files[0].url, path + '/media/' + file.id)
    assert(!files[0].key)
    await request(app).get(files[0].url).expect(401)
    await admin.get('/api/admin/users/' + a.id + '/media/' + file.id).expect(404)
    await admin.get(files[0].url).set('Range', 'bytes=0-9').expect(206)
    await b.client.put('/api/account/location').send({ location: null }).expect(200)
    assert(!(await admin.get(path)).body.data.sharedLocation)
    assert(
      (await admin.get('/api/admin/activity').expect(200)).body.data.rows.some(
        (e: { target: string }) => e.target === b.id,
      ),
    )
    await admin.post('/api/admin/logout').send({}).expect(204)
    await admin.get(path).expect(401)
    await admin.post('/api/admin/login').send(a.login).expect(200)
    await Users.updateOne({ _id: a.id }, { $inc: { version: 1 } })
    await admin.get(path).expect(401)
  },
)
