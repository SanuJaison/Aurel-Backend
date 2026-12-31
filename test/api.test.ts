import test from 'node:test'
import assert from 'node:assert/strict'
import request from 'supertest'
import { fixture } from './fixture'
import { randomUUID } from 'node:crypto'
test(
  'Account boundaries, recovery, journal, filters and file lifecycle',
  { timeout: 180000 },
  async (t) => {
    const { app, stop } = await fixture()
    t.after(stop)
    const agent = () => request.agent(app).set('X-Aurel', 'web')
    const a = agent(),
      b = agent(),
      password = randomUUID()
    const account = { name: 'Ada', email: 'ada@example.test', password }
    const signup = await a.post('/api/auth/register').send(account).expect(201)
    const recovery = signup.body.data.recoveryCode
    assert(recovery && signup.body.data.user.name === 'Ada')
    await b
      .post('/api/auth/register')
      .send({ ...account, name: 'Bea', email: 'bea@example.test' })
      .expect(201)
    await request(app).get('/api/items').expect(401)
    await request(app).post('/api/auth/login').send(account).expect(403)
    const cats = (await a.get('/api/categories').expect(200)).body.data
    assert.equal(cats.length, 11)
    const category = { name: 'New group', icon: 'Cloud', description: 'Things', color: '#f8f8f8' }
    const categoryId = (await a.post('/api/categories').send(category).expect(201)).body.data.id
    await b
      .put('/api/categories/' + categoryId)
      .send(category)
      .expect(404)
    await a
      .put('/api/categories/' + categoryId)
      .send({ ...category, name: 'Tickets' })
      .expect(200)
    const media = (
      await a
        .post('/api/media/upload?type=image')
        .attach('files', '../frontend/docs/preview/editorial.png')
        .expect(201)
    ).body.data[0]
    await b.get(media.url).expect(404)
    await b.delete(media.url).expect(404)
    await a.get(media.url).set('Range', 'bytes=0-12').expect(206)
    await a.post('/api/media/upload').attach('files', Buffer.from('invalid'), 'file.png').expect(400)
    const data = {
      categoryId,
      title: 'Night train',
      description: '[Window]',
      notes: 'Reserve',
      location: 'London',
      tags: ['test'],
      status: 'Planned',
      priority: 'Must do',
      currency: 'USD',
      estimatedBudget: 10,
      targetDate: '2031-01-01',
      completedAt: '',
      cover: 1,
      coverImage: media.id,
      media: [media.id],
      starred: true,
      referenceLinks: [
        { title: 'Maps', type: 'Map', url: 'https://example.com/', description: 'Find station' },
      ],
      fields: [{ name: 'Seat', value: '1A' }],
    }
    const item = (await a.post('/api/items').send(data).expect(201)).body.data
    const path = '/api/items/' + item.id
    await b.get(path).expect(404)
    await b.delete(path).expect(404)
    await b
      .patch(path + '/priority')
      .send({ priority: 'Low' })
      .expect(404)
    await b.post('/api/items').send(data).expect(400)
    const second = (
      await a
        .post('/api/items')
        .send({ ...data, title: 'Second' })
        .expect(201)
    ).body.data
    const order = { ids: [item.id, second.id] }
    await b.put('/api/items/order').send(order).expect(409)
    await a.put('/api/items/order').send(order).expect(204)
    assert.equal((await a.get('/api/items?sort=Custom%20order')).body.data.items[0].id, item.id)
    await a.delete('/api/items/' + second.id).expect(204)
    await a.delete(media.url).expect(409)
    await a
      .put(path)
      .send({ ...data, title: 'Night train 2' })
      .expect(200)
    await a
      .patch(path + '/status')
      .send({ status: 'Completed' })
      .expect(200)
    assert.equal(
      (await a.get('/api/items?status=Completed&q=%5BWindow%5D&tag=test&priority=Must%20do')).body.data
        .total,
      1,
    )
    assert.equal((await a.get('/api/dashboard/summary')).body.data.finished, 1)
    assert.equal((await b.get('/api/dashboard/summary')).body.data.total, 0)
    const pref = {
      mode: 'light',
      icons: { items: 'asset:' + media.id },
      categories: [categoryId],
      labels: { items: 'My ideas' },
      dark: { primary: '#112233' },
    }
    await b.put('/api/auth/preferences').send(pref).expect(400)
    await a.put('/api/auth/preferences').send(pref).expect(200)
    assert.equal((await a.get('/api/auth/me')).body.data.preferences.labels.items, 'My ideas')
    const exportData = (await a.get('/api/account/export')).body.data
    assert(!JSON.stringify(exportData).includes('passwordHash'))
    assert.equal(exportData.items.length, 1)
    assert.equal((await b.get('/api/account/export')).body.data.items.length, 0)
    await a
      .delete('/api/categories/' + categoryId)
      .send({ replacement: cats[0].id })
      .expect(204)
    assert.equal((await a.get(path)).body.data.categoryId, cats[0].id)
    await a.delete(path).expect(204)
    await a.put('/api/auth/preferences').send({}).expect(200)
    await a.delete(media.url).expect(204)
    await a.post('/api/auth/logout').expect(204)
    await a.get('/api/items').expect(401)
    await a.post('/api/auth/login').send(account).expect(200)
    await a.put('/api/auth/profile').send({ name: 'Ada', email: 'changed@example.test' }).expect(400)
    await a.put('/api/auth/profile').send({ name: 'Ada Updated' }).expect(200)
    assert.equal((await a.get('/api/auth/me')).body.data.email, account.email)
    const same = await a.put('/api/auth/password').send({ password, confirmPassword: password }).expect(400)
    assert.match(same.body.error.message, /cannot be the same/)
    await a.put('/api/auth/password').send({ password, confirmPassword: randomUUID() }).expect(400)
    await agent()
      .post('/api/auth/reset')
      .send({ email: account.email, password, code: recovery })
      .expect(400)
    const next = randomUUID(),
      reset = { email: account.email, password: next, code: recovery }
    await agent().post('/api/auth/reset').send(reset).expect(200)
    await a.get('/api/items').expect(401)
    await agent().post('/api/auth/reset').send(reset).expect(400)
    await a
      .post('/api/auth/login')
      .send({ ...account, password: next })
      .expect(200)
    const secondDevice = agent()
    await secondDevice
      .post('/api/auth/login')
      .send({ ...account, password: next })
      .expect(200)
    const fresh = randomUUID()
    const changed = await a
      .put('/api/auth/password')
      .send({ password: fresh, confirmPassword: fresh })
      .expect(200)
    assert(changed.body.data.recoveryCode)
    await secondDevice.get('/api/items').expect(401)
    await a.get('/api/items').expect(200)
    await agent()
      .post('/api/auth/login')
      .send({ ...account, password: next })
      .expect(401)
    await agent()
      .post('/api/auth/login')
      .send({ ...account, password: fresh })
      .expect(200)
  },
)
