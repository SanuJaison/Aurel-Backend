import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import request from 'supertest'
import bcrypt from 'bcrypt'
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
        reload: r.body.data.reload,
        id: r.body.data.user.id as string,
        login: { email: credentials.email, password: credentials.password },
        secret,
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
    const first = await admin.post('/api/admin/login').send(a.login).expect(200)
    assert.equal(first.body.data.method, 'pin')
    assert.equal(first.body.data.locked, true)
    await admin.get('/api/admin/users').expect(423)
    await admin.post('/api/admin/unlock').send({ secret: '000000' }).expect(403)
    await admin.post('/api/admin/unlock').send({ secret: a.secret }).expect(200)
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
    const events = (await admin.get('/api/admin/activity').expect(200)).body.data.rows
    const viewed = events.find((e: { asset: string }) => e.asset === file.id)
    assert.equal(viewed.target, b.id)
    assert.equal(viewed.userEmail, b.login.email)
    assert.equal(viewed.userName, profile.name)
    assert.equal(viewed.fileName, 'dot.png')
    assert.doesNotMatch(JSON.stringify(events), /passwordHash|recoveryHash|lockHash|grantHash/)
    await admin.post('/api/admin/logout').send({}).expect(204)
    await admin.get(path).expect(401)
    await admin.post('/api/admin/login').send(a.login).expect(200)
    await admin.post('/api/admin/unlock').send({ secret: a.secret }).expect(200)
    await Users.updateOne({ _id: a.id }, { $inc: { version: 1 } })
    await admin.get(path).expect(401)
    const { seedAdmin, adminEmail } = await import('../src/services/seed-admin')
    await assert.rejects(seedAdmin(a.id), /already configured/)
    const seeded = await seedAdmin('')
    assert(seeded.password)
    const identity = await Users.findById(seeded.id).lean()
    assert(identity?.adminOnly && identity.temporaryPassword && !identity.lockHash)
    assert.equal(bcrypt.getRounds(identity.passwordHash), 12)
    assert(await bcrypt.compare(seeded.password, identity.passwordHash))
    assert.deepEqual(await seedAdmin(seeded.id), { id: seeded.id, password: null })
    const login = { email: adminEmail, password: seeded.password }
    settings.ADMIN_USER_ID = seeded.id
    await request(app).post('/api/auth/login').set('X-Aurel', 'web').send(login).expect(401)
    const pending = await admin.post('/api/admin/login').send(login).expect(200)
    assert.equal(pending.body.data.method, null)
    assert.equal(pending.body.data.locked, true)
    assert(Date.parse(pending.body.data.expires) <= Date.now() + 300000)
    await admin.get('/api/admin/users').expect(423)
    await admin.get(files[0].url).expect(423)
    await admin.get('/api/admin/inbox').expect(423)
    await admin.post('/api/admin/inbox/notifications').send({}).expect(423)
    await admin.post('/api/admin/security/password').send({}).expect(423)
    const pin = '191427'
    const unlocked = await admin
      .post('/api/admin/unlock')
      .send({ method: 'pin', secret: pin, confirm: pin })
      .expect(200)
    assert(unlocked.body.data.temporaryPassword && !unlocked.body.data.locked)
    await request(app)
      .get('/api/admin/users')
      .set('X-Aurel', 'admin')
      .set('Cookie', pending.get('Set-Cookie')![0].split(';')[0])
      .expect(401)
    assert.equal((await admin.get('/api/admin/users')).body.data.users, 2)
    await admin.get('/api/admin/users/' + seeded.id).expect(404)
    await admin
      .post('/api/admin/security/password')
      .send({ password: login.password, confirmPassword: login.password })
      .expect(400)
    const password = randomUUID()
    const changed = await admin
      .post('/api/admin/security/password')
      .send({ password, confirmPassword: password })
      .expect(200)
    assert.equal(changed.body.data.temporaryPassword, false)
    const phrase = randomUUID()
    await admin
      .post('/api/admin/security/lock')
      .send({ current: pin, method: 'phrase', secret: phrase, confirm: phrase })
      .expect(200)
    assert.equal((await admin.post('/api/admin/lock').send({}).expect(200)).body.data.method, 'phrase')
    await admin.get('/api/admin/activity').expect(423)
    await admin.post('/api/admin/unlock').send({ secret: phrase }).expect(200)
    const pattern = '312698'
    await admin
      .post('/api/admin/security/lock')
      .send({ current: phrase, method: 'pattern', secret: pattern, confirm: pattern })
      .expect(200)
    await admin.post('/api/admin/logout').send({}).expect(204)
    await admin.post('/api/admin/login').send(login).expect(401)
    assert.equal(
      (await admin.post('/api/admin/login').send({ email: adminEmail, password }).expect(200)).body.data
        .method,
      'pattern',
    )
    await admin.post('/api/admin/unlock').send({ secret: pattern }).expect(200)
    await admin.get('/api/admin/users').expect(200)
    const inbox = '/api/inbox'
    const desk = '/api/admin/inbox'
    const { Conversations } = await import('../src/models/conversation')
    const resumed = (await b.client.post('/api/auth/resume').send({ ticket: b.reload }).expect(200)).body
      .data
    assert(resumed.grant && resumed.reload !== b.reload)
    await b.client.get(inbox).expect(423)
    b.client.set('X-Aurel-Unlock', resumed.grant)
    const replay = (await b.client.post('/api/auth/resume').send({ ticket: b.reload }).expect(200)).body
      .data
    assert(replay.user.locked && !replay.grant)
    await b.client.post(inbox).send({ kind: 'notification', subject: 'Fake', body: 'hello' }).expect(400)
    const feedback = (
      await b.client
        .post(inbox)
        .send({ kind: 'feedback', subject: 'Wishlist', body: 'More covers' })
        .expect(201)
    ).body.data.id
    await a.client.post('/api/auth/login').send(a.login).expect(200)
    const again = await a.client.post('/api/auth/unlock').send({ secret: a.secret }).expect(200)
    a.client.set('X-Aurel-Unlock', again.body.data.grant)
    await a.client.get(inbox + '/' + feedback).expect(404)
    await a.client
      .post(inbox + '/' + feedback + '/replies')
      .send({ body: 'Hi' })
      .expect(404)
    assert.equal((await admin.get(desk + '/unread')).body.data.unread, 1)
    assert.equal((await admin.get(desk + '?filter=feedback')).body.data.rows[0].email, b.login.email)
    await admin
      .post(desk + '/' + feedback + '/read')
      .send({ count: 1 })
      .expect(204)
    await admin
      .post(desk + '/' + feedback + '/replies')
      .send({ body: 'Thanks' })
      .expect(201)
    await b.client
      .post(inbox + '/' + feedback + '/read')
      .send({ count: 1 })
      .expect(204)
    assert.equal((await b.client.get(inbox + '/unread')).body.data.unread, 1)
    await b.client
      .post(inbox + '/' + feedback + '/read')
      .send({ count: 2 })
      .expect(204)
    assert.equal((await b.client.get(inbox + '/unread')).body.data.unread, 0)
    const notice = {
      batch: randomUUID(),
      recipients: [b.id],
      allowReplies: false,
      subject: 'Update',
      body: 'No reply',
    }
    await admin
      .post(desk + '/notifications')
      .send(notice)
      .expect(201)
    await admin
      .post(desk + '/notifications')
      .send(notice)
      .expect(201)
    const announcements = (await b.client.get(inbox + '?filter=notification')).body.data
    assert.equal(announcements.total, 1)
    assert.equal((await a.client.get(inbox)).body.data.total, 0)
    const key = announcements.rows[0].id
    await b.client
      .post(inbox + '/' + key + '/replies')
      .send({ body: 'test' })
      .expect(403)
    await admin
      .post(desk + '/notifications')
      .send({ ...notice, recipients: 'all', batch: randomUUID(), allowReplies: true })
      .expect(201)
    const sent = (await a.client.get(inbox)).body.data.rows[0]
    await a.client
      .post(inbox + '/' + sent.id + '/replies')
      .send({ body: 'My reply' })
      .expect(201)
    await b.client.get(inbox + '/' + sent.id).expect(404)
    assert.equal(await Conversations.countDocuments({ userId: seeded.id }), 0)
    const target = path + '/moderate'
    const action = (action: string, email = b.login.email) => admin.post(target).send({ action, email })
    await b.client
      .post('/api/account/presence')
      .send({
        device: { platform: 'Windows', touch: false, language: 'en', zone: 'Asia/Kolkata' },
        network: { city: 'Example', country: 'IN', region: 'KL' },
      })
      .expect(204)
    const list = (await admin.get('/api/admin/users?status=online').expect(200)).body.data
    assert.equal(list.online, 1)
    assert.equal(list.rows[0].networkLocation.city, 'Example')
    assert.equal(list.rows[0].usage.uploads, 1)
    assert.equal(list.rows[0].usage.bytes, image.length)
    assert.equal(list.rows[0].lastDevice.zone, 'Asia/Kolkata')
    assert.equal((await admin.get('/api/admin/overview').expect(200)).body.data.trend.length, 14)
    await b.client
      .put('/api/account/sharing')
      .send({ shareNetwork: false, shareDevice: false })
      .expect(200)
    const redactedList = (await admin.get('/api/admin/users?q=member').expect(200)).body.data.rows[0]
    assert.equal(redactedList.shareDevice, false)
    assert.equal(redactedList.shareNetwork, false)
    assert(!redactedList.networkLocation && !redactedList.lastDevice.zone)
    const redacted = (await admin.get(path)).body.data
    assert(!redacted.networkLocation && !redacted.lastDevice.zone && !redacted.devices[0].device.zone)
    const space = path + '/space'
    for (const p of [
      'auth/me',
      'items',
      'categories',
      'dashboard/summary',
      'dashboard/recent',
      'dashboard/upcoming',
      'media',
    ]) {
      const r = await admin.get(space + '/' + p).expect(200)
      assert.doesNotMatch(JSON.stringify(r.body), /passwordHash|grantHash|recoveryHash|lockHash/)
    }
    await admin
      .put(space + '/auth/preferences')
      .send({})
      .expect(405)
    await admin
      .post(space + '/items')
      .send({})
      .expect(405)
    await admin.delete(space + '/categories/' + group.id).expect(405)
    await admin.delete(space + '/media/' + file.id).expect(405)
    await admin
      .post('/api/admin/users/' + seeded.id + '/moderate')
      .send({ email: adminEmail, action: 'ban' })
      .expect(403)
    await action('delete', 'incorrect@example.test').expect(404)
    await action('ban').expect(204)
    await b.client.get('/api/categories').expect(401)
    await b.client.post('/api/auth/login').send(b.login).expect(403)
    assert.equal((await admin.get('/api/admin/users?status=banned')).body.data.total, 1)
    await admin.get(space + '/categories').expect(200)
    await action('unban').expect(204)
    await b.client.post('/api/auth/login').send(b.login).expect(200)
    settings.localStorageReady = false
    try {
      await action('delete').expect(503)
      await action('unban').expect(409)
      await b.client.post('/api/auth/login').send(b.login).expect(403)
      assert((await admin.get(path)).body.data.bannedAt)
    } finally {
      settings.localStorageReady = true
    }
    await action('delete').expect(204)
    await admin.get(path).expect(404)
    await admin.get(files[0].url).expect(404)
    const { Categories, Assets, Items, Sessions } = await import('../src/models')
    for (const collection of [
      Categories.collection,
      Assets.collection,
      Items.collection,
      Sessions.collection,
    ])
      assert.equal(await collection.countDocuments({ userId: b.id }), 0)
    assert(await Users.exists({ _id: a.id }))
    assert(await Categories.exists({ userId: a.id }))
    assert.equal(await Conversations.countDocuments({ userId: b.id }), 0)
    assert.equal(await Conversations.countDocuments({ userId: a.id }), 1)
    const history = (await admin.get('/api/admin/activity')).body.data.rows
    assert(history.some((l: { action: string }) => l.action === 'Deleted account'))
    assert(!JSON.stringify(history).includes(b.login.email))
    assert(!JSON.stringify(history).includes('dot.png'))
  },
)
