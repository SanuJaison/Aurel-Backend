import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { MongoMemoryServer } from 'mongodb-memory-server-core'
export async function fixture(provider: 'local' | 'cloudinary' = 'local') {
  const storage = await mkdtemp(join(tmpdir(), 'aurel-test-'))
  const db = await MongoMemoryServer.create({
    binary: { version: '8.0.12', downloadDir: resolve('.aurel/mongodb') },
    instance: { ip: '127.0.0.1', dbName: 'aurel_test' },
  })
  Object.assign(process.env, {
    NODE_ENV: 'test',
    MONGODB_URI: db.getUri('aurel_test'),
    JWT_SECRET: randomBytes(48).toString('hex'),
    STORAGE_DIR: storage,
    MEDIA_STORAGE: provider,
  })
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
