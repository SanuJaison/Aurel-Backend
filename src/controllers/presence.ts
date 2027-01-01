import { Router } from 'express'
import { z } from 'zod'
import { Users, Sessions, publicUser } from '../models'
import { check, ok } from '../middleware/http'
import { deviceOf, digest } from '../middleware/auth'

export const presence = Router()
const text = z
  .string()
  .trim()
  .max(96)
  .regex(/^[^\p{C}]*$/u)
  .optional()
const ping = z.strictObject({
  device: z
    .strictObject({
      scheme: z.enum(['dark', 'light']).optional(),
      platform: text,
      model: text,
      osVersion: text,
      language: text,
      zone: text,
      display: text,
      app: text,
      touch: z.boolean(),
    })
    .optional(),
  network: z
    .strictObject({ country: z.string().regex(/^[A-Z]{2}$/), region: text, city: text })
    .nullable()
    .optional(),
})
const sharing = z.strictObject({ shareNetwork: z.boolean(), shareDevice: z.boolean() })

presence.post('/account/presence', async (req, res) => {
  const { device, network } = ping.parse(req.body)
  const now = new Date()
  const userId = req.owner._id
  const details = device && req.owner.shareDevice !== false ? { ...deviceOf(req), ...device } : undefined
  const where = { _id: req.sessionId, userId, grantHash: digest(req.get('X-Aurel-Unlock')!) }
  const result = await Sessions.updateOne(
    where,
    { $set: { lastSeenAt: now, ...(details ? { device: details } : {}) } },
    { timestamps: false },
  )
  check(result.matchedCount, 401, 'Sign in again.')
  const owner = { _id: userId, version: req.owner.version, bannedAt: null, deletingAt: null }
  // Older sessions can predate device reporting. Fill in a missing basic
  // sign-in label without overwriting details from a concurrent device report.
  if (!details && !req.owner.lastDevice)
    await Users.updateOne(
      { ...owner, lastDevice: null },
      { $set: { lastDevice: deviceOf(req) } },
      { timestamps: false },
    )
  await Users.updateOne(owner, { $set: { lastSeenAt: now } }, { timestamps: false })
  if (details)
    await Users.updateOne(
      { ...owner, shareDevice: { $ne: false } },
      { $set: { lastDevice: details } },
      { timestamps: false },
    )
  if (network && req.owner.shareNetwork !== false)
    await Users.updateOne(
      { ...owner, shareNetwork: { $ne: false } },
      { $set: { networkLocation: { ...network, at: now } } },
      { timestamps: false },
    )
  res.sendStatus(204)
})
presence.put('/account/sharing', async (req, res) => {
  const prefs = sharing.parse(req.body)
  const user = await Users.findOneAndUpdate(
    { _id: req.owner._id, version: req.owner.version },
    {
      $set: { ...prefs, ...(!prefs.shareDevice ? { lastDevice: deviceOf(req) } : {}) },
      ...(!prefs.shareNetwork ? { $unset: { networkLocation: 1 } } : {}),
    },
    { returnDocument: 'after' },
  )
  check(user)
  if (!prefs.shareDevice) {
    const extra = [
      'scheme',
      'platform',
      'model',
      'osVersion',
      'language',
      'zone',
      'display',
      'app',
      'touch',
    ]
    await Sessions.updateMany(
      { userId: user._id },
      { $unset: Object.fromEntries(extra.map((k) => ['device.' + k, 1])) },
    )
  }
  ok(res, publicUser(user))
})
