import { randomBytes } from 'node:crypto'
import bcrypt from 'bcrypt'
import { Router, type Request } from 'express'
import { rateLimit } from 'express-rate-limit'
import {
  defaultCover,
  defaults,
  preferencesSchema,
  registration,
  emptyPrefs,
  lockSetup,
} from '@aurel/shared'
import { z } from 'zod'
import { Users, Categories, Assets, Items, Sessions, publicUser, dto, assetDto } from '../models'
import { Conversations } from '../models/conversation'
import { check, ok } from '../middleware/http'
import { clear, deviceOf, issue, lockedState, digest, grantedBy, newGrant } from '../middleware/auth'
import { current, renew, login, recovery, profile } from '../validators'
import { verifyPrefs } from '../services/ownership'
export const entry = Router(),
  session = Router(),
  account = Router()
const limited = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 24,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 429, message: 'Too many attempts. Try again later.' } },
})
const code = () => randomBytes(24).toString('base64url')
const invalid = 'The email or password is incorrect.'
const dummy = bcrypt.hashSync(code(), 12)
const attempts = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  keyGenerator: (req) => req.owner._id,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 429, message: 'Too many lock attempts. Try again in 15 minutes.' } },
})
const lockInput = z
  .string()
  .min(1)
  .max(72)
  .refine((value) => Buffer.byteLength(value) <= 72)
async function requireNewPassword(value: string, hash: string) {
  check(
    !(await bcrypt.compare(value, hash)),
    400,
    'New password cannot be the same as the current password.',
  )
}
entry.post('/auth/register', limited, async (req, res) => {
  const input = registration.parse(req.body)
  const recoveryCode = code()
  const [passwordHash, recoveryHash] = await Promise.all([
    bcrypt.hash(input.password, 12),
    bcrypt.hash(recoveryCode, 12),
  ])
  const user = await Users.create({
    email: input.email,
    name: input.name,
    passwordHash,
    recoveryHash,
    preferences: emptyPrefs(),
  })
  try {
    await Categories.insertMany(
      defaults.map(([name, icon, color], i) => ({
        cover: defaultCover(i),
        name,
        icon,
        color,
        userId: user._id,
        description: '',
        normalized: name.toLowerCase(),
        isDefault: true,
      })),
    )
  } catch (error) {
    await Categories.deleteMany({ userId: user._id })
    await Users.deleteOne({ _id: user._id })
    throw error
  }
  await issue(req, res, user, recoveryCode, 201)
})
entry.post('/auth/login', limited, async (req, res) => {
  const input = login.parse(req.body)
  const user = await Users.findOne({ email: input.email, adminOnly: { $ne: true } }).lean()
  const match = await bcrypt.compare(input.password, user?.passwordHash || dummy)
  check(match && user, 401, invalid)
  await issue(req, res, user!)
})
entry.post(['/auth/reset', '/auth/recover'], limited, async (req, res) => {
  const input = recovery.parse(req.body)
  const user = await Users.findOne({ email: input.email, adminOnly: { $ne: true } }).lean()
  const valid = await bcrypt.compare(input.code, user?.recoveryHash || dummy)
  check(valid && user, 400, 'The email or recovery code is incorrect.')
  check(!user!.bannedAt && !user!.deletingAt, 403, 'This account is suspended.')
  await requireNewPassword(input.password, user!.passwordHash)
  const next = code()
  const [passwordHash, recoveryHash] = await Promise.all([
    bcrypt.hash(input.password, 12),
    bcrypt.hash(next, 12),
  ])
  const updated = await Users.findOneAndUpdate(
    { _id: user!._id, recoveryHash: user!.recoveryHash, bannedAt: null, deletingAt: null },
    {
      $set: {
        passwordHash,
        recoveryHash,
      },
      $unset: { lockHash: 1, lockMethod: 1 },
      $inc: { version: 1 },
    },
    { returnDocument: 'after' },
  )
  check(updated, 409, 'Use your latest recovery code.')
  await Sessions.deleteMany({ userId: updated._id })
  await issue(req, res, updated, next)
})
// The session identifies an account. A separate in-memory grant opens its private data.
session.get('/auth/me', (req, res) =>
  ok(res, req.unlocked ? publicUser(req.owner) : lockedState(req.owner)),
)
session.post('/auth/logout', async (req, res) => {
  await Sessions.deleteOne({ _id: req.sessionId, userId: req.owner._id })
  clear(res)
  res.sendStatus(204)
})
session.post('/auth/lock', async (req, res) => {
  const grant = req.get('X-Aurel-Unlock')
  if (grant)
    await Sessions.updateOne(
      { _id: req.sessionId, userId: req.owner._id, ...grantedBy(grant) },
      { $unset: { grantHash: 1, reloadHash: 1, tabs: 1 } },
    )
  res.sendStatus(204)
})
// A reload ticket only works once, with the same authenticated session. Redeeming
// it replaces both secrets without extending the session deadline.
session.post('/auth/resume', async (req, res) => {
  const { ticket } = z.strictObject({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).parse(req.body)
  const eligible =
    req.get('X-Aurel') === 'web' ||
    (req.get('X-Aurel') === 'mobile' && req.get('authorization')?.startsWith('Bearer '))
  check(req.owner.lockHash && eligible, 403, 'Unlock your space again.')
  const grant = newGrant()
  const reload = newGrant()
  const current = {
    _id: req.sessionId,
    userId: req.owner._id,
    version: req.owner.version,
    expires: { $gt: new Date() },
  }
  const rotated = { grantHash: digest(grant), reloadHash: digest(reload) }
  const reloadHash = digest(ticket)
  // The initial grant (and pre-upgrade sessions) still uses the top-level pair.
  const first = await Sessions.updateOne(
    { ...current, grantHash: { $exists: true }, reloadHash },
    { $set: rotated },
  )
  if (!first.matchedCount) {
    const tab = await Sessions.updateOne(
      { ...current, 'tabs.reloadHash': reloadHash },
      { $set: { 'tabs.$': rotated } },
    )
    if (!tab.matchedCount) return ok(res, { user: lockedState(req.owner) })
  }
  ok(res, { user: publicUser(req.owner), grant, reload })
})
session.post('/auth/unlock', attempts, async (req, res) => {
  const { secret } = z.strictObject({ secret: lockInput }).parse(req.body)
  check(req.owner.lockHash, 409, 'Set up your app lock first.')
  check(await bcrypt.compare(secret, req.owner.lockHash), 403, 'Incorrect app lock. Try again.')
  await attempts.resetKey(req.owner._id)
  const grant = newGrant()
  const reload = newGrant()
  const device = deviceOf(req)
  const [result] = await Promise.all([
    Sessions.updateOne(
      {
        _id: req.sessionId,
        userId: req.owner._id,
        version: req.owner.version,
        expires: { $gt: new Date() },
      },
      {
        $set: { device },
        $push: {
          tabs: { $each: [{ grantHash: digest(grant), reloadHash: digest(reload) }], $slice: -12 },
        },
      },
    ),
    Users.updateOne(
      { _id: req.owner._id, version: req.owner.version },
      { $set: { lastDevice: device } },
    ),
  ])
  check(result.matchedCount, 401, 'Sign in again to continue.')
  ok(res, { user: publicUser(req.owner), grant, reload })
})
session.put('/auth/lock', attempts, async (req, res) => {
  const { method, secret } = lockSetup.parse(req.body)
  const previous = req.owner.lockHash
  if (previous) {
    check(req.unlocked, 403, 'Unlock your space first.')
    const value = lockInput.parse(req.body.current)
    check(await bcrypt.compare(value, previous), 403, 'Incorrect current app lock.')
  }
  check(
    !(await bcrypt.compare(secret, req.owner.passwordHash)),
    400,
    'Use a different lock from your sign-in password.',
  )
  const updated = await Users.findOneAndUpdate(
    { _id: req.owner._id, version: req.owner.version, lockHash: previous ?? { $exists: false } },
    { $set: { lockMethod: method, lockHash: await bcrypt.hash(secret, 12) }, $inc: { version: 1 } },
    { returnDocument: 'after' },
  )
  check(updated, 409, 'Your lock changed. Sign in again.')
  await attempts.resetKey(updated._id)
  await Sessions.deleteMany({ userId: updated._id, version: { $ne: updated.version } })
  await issue(req, res, updated, undefined, 200, true)
})
const verify = async (req: Request, password: string) =>
  check(await bcrypt.compare(password, req.owner.passwordHash), 403, 'Check your current password.')
account.put('/account/location', async (req, res) => {
  const coarse = (max: number) =>
    z
      .number()
      .min(-max)
      .max(max)
      .transform((n) => Math.round(n * 10) / 10)
  const { location } = z
    .strictObject({
      location: z.strictObject({ latitude: coarse(90), longitude: coarse(180) }).nullable(),
    })
    .parse(req.body)
  const user = await Users.findByIdAndUpdate(
    req.owner._id,
    location
      ? { $set: { sharedLocation: { ...location, sharedAt: new Date() } } }
      : { $unset: { sharedLocation: 1 } },
    { returnDocument: 'after' },
  )
  check(user)
  ok(res, publicUser(user))
})
account.put('/auth/profile', limited, async (req, res) => {
  const data = profile.parse(req.body)
  const user = await Users.findByIdAndUpdate(
    req.owner._id,
    { $set: { name: data.name } },
    { returnDocument: 'after' },
  )
  check(user)
  ok(res, publicUser(user))
})
account.put('/auth/preferences', async (req, res) => {
  const p = preferencesSchema.parse(req.body)
  await verifyPrefs(req.owner._id, p)
  const user = await Users.findByIdAndUpdate(
    req.owner._id,
    { $set: { preferences: p } },
    { returnDocument: 'after' },
  )
  check(user)
  ok(res, publicUser(user))
})
account.put(['/auth/password', '/auth/code'], limited, async (req, res) => {
  const changing = req.path === '/auth/password'
  const change = changing ? renew.parse(req.body) : null
  if (change) {
    await requireNewPassword(change.password, req.owner.passwordHash)
    if (req.owner.lockHash)
      check(
        !(await bcrypt.compare(change.password, req.owner.lockHash)),
        400,
        'Use a different password from your app lock.',
      )
  } else await verify(req, current.parse(req.body).currentPassword)
  const next = code()
  const [recoveryHash, passwordHash] = await Promise.all([
    bcrypt.hash(next, 12),
    change ? bcrypt.hash(change.password, 12) : undefined,
  ])
  const updated = await Users.findOneAndUpdate(
    { _id: req.owner._id, version: req.owner.version },
    {
      $inc: { version: 1 },
      $set: {
        recoveryHash,
        ...(change ? { passwordHash } : {}),
      },
    },
    { returnDocument: 'after' },
  )
  check(updated, 409, 'Sign in again.')
  await Sessions.deleteMany({ userId: req.owner._id })
  await issue(req, res, updated, next, 200, true)
})
account.get('/account/export', async (req, res) => {
  const owner = { userId: req.owner._id }
  const [categories, items, media, conversations] = await Promise.all([
    Categories.find(owner).lean(),
    Items.find(owner).lean(),
    Assets.find(owner).lean(),
    Conversations.find(owner)
      .select('kind subject messages allowReplies createdAt updatedAt -_id')
      .lean(),
  ])
  ok(res, {
    format: 1,
    conversations,
    exportedAt: new Date(),
    user: publicUser(req.owner),
    categories: categories.map(dto),
    items: items.map(dto),
    media: media.map(assetDto),
  })
})
