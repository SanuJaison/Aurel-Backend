import { Receipts } from '../models/sync'
import mongoose from 'mongoose'
import { resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { root, settings } from './index'
import { Conversations } from '../models/conversation'
import { Users, Items, Categories, Assets, Sessions } from '../models'
import { prepareStorage } from '../services/storage'
let stopLocal: (() => Promise<unknown>) | undefined
export async function connect() {
  let uri = settings.MONGODB_URI
  if (!uri) {
    const { MongoMemoryServer } = await import('mongodb-memory-server-core')
    const path = resolve(root, '.aurel/data')
    await mkdir(path, { recursive: true })
    const local = await MongoMemoryServer.create({
      binary: { downloadDir: resolve(root, '.aurel/mongodb'), version: '8.0.12' },
      instance: { dbPath: path, storageEngine: 'wiredTiger', dbName: 'aurel', ip: '127.0.0.1' },
    })
    // On Windows the standalone process can exit before its next journal flush.
    uri = local.getUri('aurel') + '?journal=true'
    stopLocal = () => local.stop({ doCleanup: false })
  }
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 12000 })
  await Promise.all([
    Receipts.init(),
    Users.init(),
    Conversations.init(),
    Sessions.init(),
    Categories.init(),
    Items.init(),
    Assets.init(),
    prepareStorage(),
  ])
}
export async function disconnect() {
  await mongoose.disconnect()
  await stopLocal?.()
}
