import { randomBytes } from 'node:crypto'
import bcrypt from 'bcrypt'
import { Router, type Request } from 'express'
import { rateLimit } from 'express-rate-limit'
import { defaults, preferencesSchema, registration, emptyPrefs } from '@aurel/shared'
import { Users, Categories, Assets, Items, Sessions, publicUser, dto, assetDto } from '../models'
import { check, ok } from '../middleware/http'
import { clear, issue } from '../middleware/auth'
import { current, renew, login, recovery, profile } from '../validators'
import { verifyPrefs } from '../services/ownership'
export const entry = Router(),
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
      defaults.map(([name, icon, color]) => ({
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
  const user = await Users.findOne({ email: input.email }).lean()
  const match = await bcrypt.compare(input.password, user?.passwordHash || dummy)
  check(match && user, 401, invalid)
  await issue(req, res, user!)
})
entry.post(['/auth/reset', '/auth/recover'], limited, async (req, res) => {
  const input = recovery.parse(req.body)
  const user = await Users.findOne({ email: input.email }).lean()
  const valid = await bcrypt.compare(input.code, user?.recoveryHash || dummy)
  check(valid && user, 400, 'The email or recovery code is incorrect.')
  await requireNewPassword(input.password, user!.passwordHash)
  const next = code()
  const updated = await Users.findOneAndUpdate(
    { _id: user!._id, recoveryHash: user!.recoveryHash },
    {
      $set: {
        passwordHash: await bcrypt.hash(input.password, 12),
        recoveryHash: await bcrypt.hash(next, 12),
      },
      $inc: { version: 1 },
    },
    { returnDocument: 'after' },
  )
  check(updated, 409, 'Use your latest recovery code.')
  await Sessions.deleteMany({ userId: updated._id })
  await issue(req, res, updated, next)
})
account.get('/auth/me', (req, res) => ok(res, publicUser(req.owner)))
account.post('/auth/logout', async (req, res) => {
  await Sessions.deleteOne({ _id: req.sessionId, userId: req.owner._id })
  clear(res)
  res.sendStatus(204)
})
const verify = async (req: Request, password: string) =>
  check(await bcrypt.compare(password, req.owner.passwordHash), 403, 'Check your current password.')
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
  if (change) await requireNewPassword(change.password, req.owner.passwordHash)
  else await verify(req, current.parse(req.body).currentPassword)
  const next = code()
  const updated = await Users.findOneAndUpdate(
    { _id: req.owner._id, version: req.owner.version },
    {
      $inc: { version: 1 },
      $set: {
        recoveryHash: await bcrypt.hash(next, 12),
        ...(change ? { passwordHash: await bcrypt.hash(change.password, 12) } : {}),
      },
    },
    { returnDocument: 'after' },
  )
  check(updated, 409, 'Sign in again.')
  await Sessions.deleteMany({ userId: req.owner._id })
  await issue(req, res, updated, next)
})
account.get('/account/export', async (req, res) => {
  const owner = { userId: req.owner._id }
  const [categories, items, media] = await Promise.all([
    Categories.find(owner).lean(),
    Items.find(owner).lean(),
    Assets.find(owner).lean(),
  ])
  ok(res, {
    format: 1,
    exportedAt: new Date(),
    user: publicUser(req.owner),
    categories: categories.map(dto),
    items: items.map(dto),
    media: media.map(assetDto),
  })
})
