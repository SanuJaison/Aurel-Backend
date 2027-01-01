import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { MongoMemoryServer, MongoMemoryReplSet } from 'mongodb-memory-server-core'
export async function fixture(provider: 'local' | 'cloudinary' = 'local', replica = false) {
  const storage = await mkdtemp(join(tmpdir(), 'aurel-test-'))
  const db = replica
    ? await MongoMemoryReplSet.create({
        binary: { version: '8.0.12', downloadDir: resolve('.aurel/mongodb') },
        replSet: { count: 1, ip: '127.0.0.1', storageEngine: 'wiredTiger' },
      })
    : await MongoMemoryServer.create({
        binary: { version: '8.0.12', downloadDir: resolve('.aurel/mongodb') },
        instance: { ip: '127.0.0.1', dbName: 'aurel_test' },
      })
  Object.assign(process.env, {
    NODE_ENV: 'test',
    MONGODB_URI: db.getUri('aurel_test'),
    JWT_SECRET: randomBytes(48).toString('hex'),
    STORAGE_DIR: storage,
  })
  // Regular tests stay local even when the shell has live Cloudinary credentials.
  delete process.env.MEDIA_STORAGE
  if (provider === 'local') {
    delete process.env.CLOUDINARY_CLOUD_NAME
    delete process.env.CLOUDINARY_API_KEY
    delete process.env.CLOUDINARY_API_SECRET
  }
  const { connect, disconnect } = await import('../src/config/database')
  const { makeApp } = await import('../src/app')
  await connect()
  return {
    app: makeApp(),
    stop: async () => {
      await disconnect()
      await db.stop()
      await rm(storage, { recursive: true, force: true })
    },
  }
}
