import mongoose from 'mongoose'
import { settings } from '../config'
import { Users } from '../models'
import { adminEmail, seedAdmin } from '../services/seed-admin'

try {
  if (!settings.MONGODB_URI) throw Error('Set MONGODB_URI before seeding the admin account.')
  await mongoose.connect(settings.MONGODB_URI, { serverSelectionTimeoutMS: 15000 })
  await Users.init()
  const result = await seedAdmin(settings.ADMIN_USER_ID)
  console.log('Email', adminEmail)
  console.log('ADMIN_USER_ID=' + result.id)
  if (result.password) console.log('Temporary password', result.password)
  else console.log('Admin already exists. The password and app lock are unchanged.')
} catch (err) {
  console.error(
    'Admin seed failed.',
    err instanceof Error &&
      err.constructor === Error &&
      /^(Set MONGODB_URI|An administrator|The address)/.test(err.message)
      ? err.message
      : 'Check the database and unique account settings.',
  )
  process.exitCode = 1
} finally {
  await mongoose.disconnect()
}
