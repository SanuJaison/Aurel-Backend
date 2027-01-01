import test from 'node:test'
import assert from 'node:assert/strict'
import request from 'supertest'
import { randomBytes, randomUUID } from 'node:crypto'
import { fixture } from './fixture'

const id = () => randomBytes(12).toString('hex')
test(
  'Mobile sync commits each edit and media revision once, with conflict protection',
  { timeout: 180000 },
  async (t) => {
    const { app, stop } = await fixture('local', true)
    t.after(stop)
    const a = request.agent(app).set('X-Aurel', 'mobile')
    const signup = await a
      .post('/api/auth/register')
      .send({ email: 'sync@example.test', name: 'Test', password: randomUUID() })
      .expect(201)
    a.set('Authorization', 'Bearer ' + signup.body.data.token)
    await a.get('/api/sync/snapshot').expect(423)
    const lock = await a
      .put('/api/auth/lock')
      .send({ method: 'pin', secret: '782304', confirm: '782304' })
      .expect(200)
    a.set('Authorization', 'Bearer ' + lock.body.data.token).set('X-Aurel-Unlock', lock.body.data.grant)
    const snapshot = async () => (await a.get('/api/sync/snapshot').expect(200)).body.data
    const apply = (body: object) => a.post('/api/sync/apply').send(body)
    await a.get('/api/health').expect('X-Aurel-Sync', '1').expect(200)
    const resume = (ticket: string) => a.post('/api/auth/resume').send({ ticket }).expect(200)
    const refreshed = (await resume(lock.body.data.reload)).body.data
    assert(refreshed.grant)
    assert.equal((await resume(lock.body.data.reload)).body.data.user.locked, true)
    await a.get('/api/sync/snapshot').expect(423)
    a.set('X-Aurel-Unlock', refreshed.grant)
    await snapshot()
    await a.post('/api/auth/lock').expect(204)
    assert.equal((await resume(refreshed.reload)).body.data.user.locked, true)
    for (let i = 0; i < 2; i++) await a.post('/api/auth/unlock').send({ secret: '000000' }).expect(403)
    await a.get('/api/sync/snapshot').expect(423)
    const again = (await a.post('/api/auth/unlock').send({ secret: '782304' }).expect(200)).body.data
    const unlocked = (await resume(again.reload)).body.data
    assert(unlocked.grant)
    a.set('X-Aurel-Unlock', unlocked.grant)
    const initial = await snapshot()
    assert.equal(initial.categories.length, 11)
    assert.equal(initial.items.length, 0)
    const file = { id: id(), kind: 'image', mime: 'image/png', name: 'cover.png', size: 0 }
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    )
    file.size = png.length
    const media = { kind: 'media', key: id(), id: file.id, before: null, after: file }
    const upload = (body: object) =>
      a.post('/api/sync/apply').field('change', JSON.stringify(body)).attach('file', png, file.name)
    await Promise.all([upload(media).expect(200), upload(media).expect(200)])
    const saved = (await snapshot()).media
    assert.equal(saved.length, 1)
    assert.equal(saved[0].revision, media.key)
    assert.deepEqual((await a.get('/api/media/' + file.id).expect(200)).body, png)
    const cat = {
      kind: 'categories',
      id: id(),
      key: id(),
      before: null,
      after: {
        name: 'Trips',
        cover: 'asset:' + file.id,
        icon: 'Cloud',
        color: '#fafafa',
        description: '',
      },
    }
    await apply(cat).expect(200)
    const prefs = initial.user.preferences
    await apply({
      kind: 'preferences',
      key: id(),
      id: initial.user.id,
      before: prefs,
      after: { ...prefs, categories: [cat.id], mode: 'light' },
    }).expect(200)
    const item = {
      categoryId: cat.id,
      title: 'Night train',
      description: '',
      notes: 'Reserve',
      location: 'London',
      tags: ['trip'],
      status: 'Planned',
      priority: 'High',
      currency: 'USD',
      estimatedBudget: null,
      targetDate: '',
      completedAt: '',
      cover: 1,
      coverImage: file.id,
      media: [file.id],
      starred: true,
      referenceLinks: [],
      fields: [],
    }
    const create = { kind: 'items', key: id(), id: id(), before: null, after: item }
    await Promise.all([apply(create).expect(200), apply(create).expect(200)])
    const data = await snapshot()
    assert.equal(data.items.length, 1)
    assert.equal(data.user.preferences.mode, 'light')
    assert.equal(data.items[0].id, create.id)
    assert.equal((await a.get('/api/sync/receipt/' + create.key)).body.data.status, 'applied')
    assert.equal((await a.post('/api/sync/cancel/' + create.key)).body.data.status, 'applied')
    await a
      .put('/api/items/' + create.id)
      .send({ ...item, notes: 'Online edit' })
      .expect(200)
    const edit = { ...create, key: id(), before: data.items[0], after: { ...item, title: 'On device' } }
    await apply(edit).expect(200)
    await apply({ ...edit, key: id(), after: { ...item, notes: 'Conflicting edit' } }).expect(409)
    await apply({ ...edit, key: id(), after: null }).expect(409)
    const current = (await snapshot()).items[0]
    assert.equal(current.title, 'On device')
    assert.equal(current.notes, 'Online edit')
    const cancelled = { ...create, id: id(), key: id() }
    await a.post('/api/sync/cancel/' + cancelled.key).expect(200)
    assert.equal((await apply(cancelled).expect(200)).body.data.status, 'cancelled')
    assert.equal((await snapshot()).items.length, 1)
    await apply({ ...media, key: id(), before: saved[0], after: null }).expect(409)
    const replace = { ...media, key: id(), before: saved[0] }
    await upload(replace).expect(200)
    await upload({ ...replace, key: id() }).expect(409)
    await apply({ ...cat, key: id(), before: cat.after, after: null, members: [] }).expect(409)
    await apply({
      ...cat,
      key: id(),
      before: cat.after,
      after: null,
      members: [create.id],
      replacement: initial.categories[0].id,
    }).expect(200)
    const moved = (await snapshot()).items[0]
    assert.equal(moved.categoryId, initial.categories[0].id)
    await apply({ ...edit, key: id(), before: moved, after: null }).expect(200)
    await apply(create).expect(200)
    assert.equal((await snapshot()).items.length, 0)
    await apply({ ...media, key: id(), before: { revision: replace.key }, after: null }).expect(200)
    assert.equal((await snapshot()).media.length, 0)
  },
)
