import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { v2 as cloudinary, type UploadApiOptions } from 'cloudinary'
import request from 'supertest'
import { fixture } from './fixture'

test('Render origins, storage safeguards and private media', { timeout: 180000 }, async (t) => {
  const origin = 'https://web.example.test'
  Object.assign(process.env, {
    RENDER: 'true',
    WEB_ORIGIN: origin + '/',
    PORT: '10789',
    CLOUDINARY_CLOUD_NAME: 'aurel-test',
    CLOUDINARY_API_KEY: 'example',
    CLOUDINARY_API_SECRET: 'example',
  })
  const { app, stop } = await fixture('cloudinary')
  t.after(stop)
  const { readSettings, settings, mediaRoot } = await import('../src/config')
  const { requireStorage } = await import('../src/services/storage')
  assert.equal(settings.host, '0.0.0.0')
  assert.equal(settings.PORT, 10789)
  assert.equal(settings.production, true)
  assert.equal(settings.MEDIA_STORAGE, 'cloudinary')
  assert.equal(app.get('trust proxy'), 1)
  const local = { JWT_SECRET: randomUUID(), PORT: '3000' }
  assert.equal(readSettings(local).host, '127.0.0.1')
  assert.equal(readSettings(local).PORT, 3000)
  assert.equal(readSettings(local).MEDIA_STORAGE, 'local')
  assert.equal(readSettings({ ...local, CLOUDINARY_API_KEY: ' ' }).MEDIA_STORAGE, 'local')
  assert.throws(() => readSettings({ ...local, CLOUDINARY_API_KEY: 'partial' }), /Cloudinary/)
  assert.throws(() => readSettings({ ...local, PORT: '65536' }))
  assert.throws(() => readSettings({ ...local, RENDER: 'true' }), /MONGODB_URI/)
  assert.throws(() => readSettings({ ...local, MEDIA_STORAGE: 'cloudinary' }), /Cloudinary/)
  const render = readSettings({ ...local, RENDER: 'true', MONGODB_URI: settings.MONGODB_URI })
  assert.equal(render.localStorageReady, false)
  assert.equal(settings.localStorageReady, true)
  const { localStorageReady } = settings
  try {
    settings.localStorageReady = false
    assert.throws(() => requireStorage('local'), /unavailable/)
  } finally {
    settings.localStorageReady = localStorageReady
  }
  const browser = await request(app).get('/').set('Accept', 'text/html').expect('Content-Type', /html/).expect(200)
  assert.match(browser.text, /API is online/)
  assert.match(browser.text, /href="\/api\/health"/)
  await request(app).get('/').set('Accept', 'application/json').expect(200, {
    data: { service: 'Aurel API', ready: true, health: '/api/health' },
  })
  await request(app).head('/').expect(200)
  await request(app).get('/unknown').expect(404, { error: { code: 404, message: 'Endpoint not found' } })
  await request(app)
    .get('/api/health')
    .set('Origin', origin)
    .expect('Access-Control-Allow-Origin', origin)
    .expect(200)
  await request(app).get('/api/health').set('Origin', 'https://other.example.test').expect(403)

  // Mock the provider boundary, retaining the real SDK for URL signing.
  const upload = t.mock.method(
    cloudinary.uploader,
    'upload',
    async (_path: string, options: UploadApiOptions) => ({ public_id: options.public_id }),
  )
  const destroy = t.mock.method(cloudinary.uploader, 'destroy', async () => ({ result: 'ok' }))
  const delivery = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('test', { status: 206, headers: { 'Content-Range': 'bytes 0-3/20' } }),
  )
  const signup = await request(app)
    .post('/api/auth/register')
    .set('X-Aurel', 'mobile')
    .send({ name: 'Ada', email: 'media@example.test', password: randomUUID() })
    .expect(201)
  const setup = await request(app)
    .put('/api/auth/lock')
    .set('Authorization', 'Bearer ' + signup.body.data.token)
    .set('X-Aurel', 'mobile')
    .send({ method: 'pin', secret: '214358', confirm: '214358' })
    .expect(200)
  const client = request
    .agent(app)
    .set('Authorization', 'Bearer ' + setup.body.data.token)
    .set('X-Aurel', 'mobile')
    .set('X-Aurel-Unlock', setup.body.data.grant)
  const cases = [
    ['image', 'image', 'gif', 'GIF89a'],
    ['media', 'video', 'mp4', '\x00\x00\x00\x18ftypisom'],
    ['audio', 'video', 'wav', 'RIFF\x00\x00\x00\x00WAVE'],
    ['font', 'raw', 'woff2', 'wOF2OTTO'],
  ]
  for (const [kind, resource, ext, signature] of cases) {
    const bytes = Buffer.from(signature.padEnd(64, '\x00'))
    const saved = await client
      .post('/api/media/upload?type=' + kind)
      .attach('files', bytes, 'asset.' + ext)
      .expect(201)
    const asset = saved.body.data[0]
    const options = upload.mock.calls.at(-1)!.arguments[1]
    assert(options && typeof options !== 'function' && options.public_id)
    assert.equal(options.type, 'authenticated')
    assert.equal(options.resource_type, resource)
    assert.equal(options.public_id.endsWith('.' + ext), resource === 'raw')
    assert.match(asset.url, /^\/api\/media\//)
    assert(!('key' in asset))
    const requests = delivery.mock.callCount()
    await request(app).get(asset.url).expect(401)
    assert.equal(delivery.mock.callCount(), requests)
    await client
      .get(asset.url)
      .set('Range', 'bytes=0-3')
      .expect('Content-Range', 'bytes 0-3/20')
      .expect(206)
    const [url, init] = delivery.mock.calls.at(-1)!.arguments
    const path = new URL(String(url)).pathname
    assert(path.startsWith('/aurel-test/' + resource + '/authenticated/s--'))
    assert(path.endsWith('.' + ext) && !path.endsWith('.woff2.woff2'))
    assert.equal(new Headers(init?.headers).get('range'), 'bytes=0-3')
    await client.delete(asset.url).expect(204)
    assert.equal(destroy.mock.calls.at(-1)!.arguments[0], options.public_id)
  }

  // Exercise the actual multipart parser with a file on disk, without buffering 100 MiB.
  const max = 100 * 1024 * 1024
  const path = join(mediaRoot, 'boundary.mp4')
  await writeFile(path, Buffer.from('\x00\x00\x00\x18ftypisom'))
  await truncate(path, max)
  let bytes = 0
  let fail = false
  const chunks = t.mock.method(
    cloudinary.uploader,
    'upload_chunked_stream',
    (options: UploadApiOptions, done: (error: Error | null, result?: { public_id?: string }) => void) =>
      new Writable({
        write(chunk, _encoding, next) {
          bytes += chunk.length
          next()
        },
        final(next) {
          next()
          setImmediate(() => {
            if (fail) done(new Error('provider rejected the upload'))
            else done(null, { public_id: options.public_id })
          })
        },
      }),
  )
  const large = await client.post('/api/media/upload').attach('files', path).expect(201)
  const video = large.body.data[0]
  assert.equal(bytes, max)
  assert.equal(video.size, max)
  const options = chunks.mock.calls[0].arguments[0]
  assert(options && typeof options !== 'function')
  assert.equal(options.resource_type, 'video')
  assert.equal(options.type, 'authenticated')
  assert.equal(options.overwrite, false)
  assert(options.chunk_size && options.chunk_size < max)
  assert.equal(upload.mock.callCount(), cases.length)
  await truncate(path, max + 1)
  await client.post('/api/media/upload').attach('files', path).expect(413)
  assert.equal(chunks.mock.callCount(), 1)

  // A failed replacement must leave the original video available for download.
  fail = true
  await truncate(path, 21 * 1024 * 1024)
  await client.put(video.url).attach('file', path).expect(502)
  assert.equal(chunks.mock.callCount(), 2)
  assert.equal(destroy.mock.callCount(), cases.length)
  const list = await client.get('/api/media').expect(200)
  assert.deepEqual(list.body.data, [video])
  await client.delete(video.url).expect(204)
  assert.equal(destroy.mock.calls.at(-1)!.arguments[0], options.public_id)
})
