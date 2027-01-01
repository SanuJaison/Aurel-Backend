import { Receipts } from '../models/sync'
import { Conversations } from '../models/conversation'
import { Assets, Users, Items, Categories, Sessions } from '../models'
import { discard } from './storage'
import { check, HttpError } from '../middleware/http'
import { settings } from '../config'
import { z } from 'zod'

const command = z.strictObject({
  action: z.enum(['ban', 'unban', 'delete']),
  email: z.string().min(1).max(320),
})
export async function moderate(
  userId: string,
  body: unknown,
  audit: (action: string, target: string) => Promise<unknown>,
) {
  const { action, email } = command.parse(body)
  check(userId !== settings.ADMIN_USER_ID, 403, 'You cannot moderate the administrator.')
  const where = { _id: userId, email, adminOnly: { $ne: true } }
  const target = await Users.findOne(where).select('bannedAt deletingAt version').lean()
  check(target, 404, 'Account missing or email does not match.')
  const owner = { userId }
  if (action !== 'delete') {
    check(!target.deletingAt, 409, 'Deletion is in progress.')
    const ban = action === 'ban'
    check(ban !== !!target.bannedAt, 409, 'Account status already changed. Refresh the list.')
    const result = await Users.updateOne(
      { ...where, version: target.version, deletingAt: null },
      {
        $inc: { version: 1 },
        ...(ban ? { $set: { bannedAt: new Date() } } : { $unset: { bannedAt: 1 } }),
      },
    )
    check(result.modifiedCount, 409, 'Account changed. Refresh the list.')
    await Sessions.deleteMany({ ...owner, version: { $lte: target.version } })
    await audit(ban ? 'Banned account' : 'Unbanned account', userId)
    return
  }
  // Disable access first. Keep a retryable account and file references if storage fails.
  const locked = await Users.findOneAndUpdate(
    { ...where, version: target.version },
    {
      $set: { deletingAt: new Date(), bannedAt: target.bannedAt || new Date() },
      $inc: { version: 1 },
    },
    { returnDocument: 'after' },
  )
  check(locked, 409, 'Account changed. Refresh the list.')
  await Sessions.deleteMany(owner)
  await audit('Started account deletion', userId)
  try {
    while (true) {
      const files = await Assets.find(owner).limit(6).lean()
      if (!files.length) break
      const results = await Promise.allSettled(
        files.map(async (file) => {
          await discard(file)
          await Assets.deleteOne({ ...owner, _id: file._id, key: file.key })
        }),
      )
      if (results.some((r) => r.status === 'rejected')) throw Error('Storage unavailable')
    }
    await Promise.all([
      Receipts.deleteMany(owner),
      Conversations.deleteMany(owner),
      Items.deleteMany(owner),
      Categories.deleteMany(owner),
      Sessions.deleteMany(owner),
    ])
    const deleted = await Users.deleteOne({ ...where, version: locked.version })
    check(deleted.deletedCount, 409, 'Account changed during cleanup.')
  } catch {
    await audit('Account deletion interrupted', userId)
    throw new HttpError(503, 'Cleanup is incomplete. Access is blocked. Retry deletion from Users.')
  }
  await audit('Deleted account', userId)
}
