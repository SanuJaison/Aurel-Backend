import { randomBytes } from 'node:crypto'
import bcrypt from 'bcrypt'
import { emptyPrefs } from '@aurel/shared'
import { Users } from '../models'

export const adminEmail = 'admin@aurel.com'

// Invoked only by the explicit seed command, never at server startup or by the web API.
export async function seedAdmin(configuredId: string) {
  const existing = await Users.findOne({ email: adminEmail }).select('adminOnly').lean()
  if (existing) {
    if (!existing.adminOnly) throw Error('The address belongs to a regular account. No changes made.')
    return { id: existing._id, password: null }
  }
  if (configuredId) throw Error('An administrator is already configured. No changes made.')
  const password = randomBytes(21).toString('base64url')
  const passwordHash = await bcrypt.hash(password, 12)
  const account = await Users.create({
    name: 'Aurel Admin',
    email: adminEmail,
    adminOnly: true,
    temporaryPassword: true,
    passwordHash,
    recoveryHash: await bcrypt.hash(randomBytes(32).toString('hex'), 12),
    preferences: emptyPrefs(),
  })
  return { id: account._id, password }
}
