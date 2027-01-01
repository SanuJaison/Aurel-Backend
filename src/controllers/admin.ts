import { Router, type Request, type Response } from 'express'
import { model, Schema } from 'mongoose'
import { randomBytes } from 'node:crypto'
import { rateLimit } from 'express-rate-limit'
import bcrypt from 'bcrypt'
import { z } from 'zod'
import { id, lockSetup, preferencesSchema } from '@aurel/shared'
import { login, renew } from '../validators'
import { production, settings } from '../config'
import {
  type Account,
  Assets,
  Categories,
  Items,
  Sessions,
  Users,
  assetDto,
  dto,
  publicUser,
} from '../models'
import { check, ok, HttpError } from '../middleware/http'
import { digest } from '../middleware/auth'
import { deliver } from '../services/storage'
import { readJournal } from './journal'
import { inbox } from './inbox'
import { moderate } from '../services/moderation'

const ttl = 30 * 60 * 1000
const cookie = { httpOnly: true, secure: production, sameSite: 'strict', path: '/api/admin' } as const
const AdminSessions = model(
  'AurelAdminSession',
  new Schema({
    _id: String,
    userId: String,
    version: Number,
    verified: { type: Boolean, required: true },
    attempts: { type: Number, default: 0 },
    deadline: { type: Date, required: true },
    expires: { type: Date, expires: 0 },
  }),
)
const Access = model(
  'AurelAdminAccess',
  new Schema({
    admin: String,
    target: String,
    action: String,
    asset: String,
    at: { type: Date, default: Date.now, expires: 90 * 86400 },
  }),
)
const audit = (action: string, target?: string, asset?: string) =>
  Access.create({ admin: settings.ADMIN_USER_ID, action, target, asset })
const limited = rateLimit({
  limit: 5,
  windowMs: 15 * 60 * 1000,
  skipSuccessfulRequests: true,
  legacyHeaders: false,
  standardHeaders: true,
  message: { error: { message: 'Too many attempts. Try again in 15 minutes.' } },
})
const invalid = 'Check the administrator email and password.'
const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  q: z.string().trim().max(100).default(''),
})
const limit = 24
const fields =
  '_id name email createdAt updatedAt lastDevice lastSeenAt shareDevice shareNetwork sharedLocation networkLocation bannedAt deletingAt'
const dummy = bcrypt.hashSync(randomBytes(32).toString('hex'), 12)
export const admin = Router()

// This API has its own cookie, admin allowlist and same-origin proxy. A regular
// Aurel session or an account with the same email cannot confer admin access.
admin.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store')
  check(
    settings.ADMIN_USER_ID && (!production || settings.ADMIN_ORIGIN),
    503,
    'Admin sign-in is not configured.',
  )
  const origin = req.get('Origin')
  const allowed = settings.ADMIN_ORIGIN
    ? origin === settings.ADMIN_ORIGIN
    : /^http:\/\/(localhost|127\.0\.0\.1):5174$/.test(origin || '')
  check((!origin && req.method === 'GET') || allowed, 403, 'Admin site required.')
  check(
    !req.get('Sec-Fetch-Site') || req.get('Sec-Fetch-Site') === 'same-origin',
    403,
    'Admin site required.',
  )
  if (!(req.method === 'GET' && /^\/users\/[a-f0-9]{24}\/media\/[a-f0-9]{24}$/.test(req.path)))
    check(req.get('X-Aurel') === 'admin', 403, 'Use the admin app.')
  next()
})
type Identity = Pick<Account, '_id' | 'version' | 'email' | 'name' | 'lockMethod' | 'temporaryPassword'>
const pendingTTL = 5 * 60 * 1000
function sessionKey(req: Request) {
  const raw = req.headers.cookie?.match(/(?:^|;\s*)aurel_admin=([0-9a-f]{64})(?:;|$)/)?.[1]
  return raw ? digest(raw) : undefined
}
function state(user: Identity, verified: boolean, expires: Date) {
  return verified
    ? {
        locked: false,
        name: user.name,
        email: user.email,
        method: user.lockMethod,
        temporaryPassword: !!user.temporaryPassword,
        expires,
      }
    : { locked: true, method: user.lockMethod ?? null, expires }
}
async function issue(res: Response, user: Identity, verified: boolean, deadline = Date.now() + ttl) {
  const token = randomBytes(32).toString('hex')
  const expires = new Date(Math.min(deadline, Date.now() + (verified ? ttl : pendingTTL)))
  await AdminSessions.create({
    _id: digest(token),
    userId: user._id,
    version: user.version,
    verified,
    expires,
    deadline: new Date(deadline),
  })
  res.cookie('aurel_admin', token, { ...cookie, expires })
  ok(res, state(user, verified, expires))
}
admin.post('/login', limited, async (req, res) => {
  const { email, password } = login.strict().parse(req.body)
  const user = await Users.findById(settings.ADMIN_USER_ID).lean()
  const validPassword = await bcrypt.compare(password, user?.passwordHash || dummy)
  check(user, 401, invalid)
  check(user.email === email && validPassword && Buffer.byteLength(password) <= 72, 401, invalid)
  check(user.lockHash || user.adminOnly, 403, 'Set your app lock in Aurel before signing in here.')
  const old = sessionKey(req)
  if (old) await AdminSessions.deleteOne({ _id: old })
  await issue(res, user, false)
})

admin.use(async (req, res, next) => {
  const key = sessionKey(req)
  const session =
    key &&
    (await AdminSessions.findOne({
      _id: key,
      userId: settings.ADMIN_USER_ID,
      expires: { $gt: new Date() },
      verified: { $in: [true, false] },
    }).lean())
  const user =
    session &&
    (await Users.findOne({
      _id: settings.ADMIN_USER_ID,
      version: session.version,
    })
      .select('email name lockMethod version temporaryPassword adminOnly')
      .lean())
  if (!session || !user || (session.verified && !user.lockMethod)) {
    res.clearCookie('aurel_admin', cookie)
    if (req.path === '/me') return ok(res, null)
    throw new HttpError(401, 'Admin sign-in required.')
  }
  res.locals.session = session
  res.locals.identity = user
  next()
})
admin.get('/me', (_req, res) => {
  const session = res.locals.session
  ok(res, state(res.locals.identity, session.verified, session.expires))
})
admin.post('/logout', async (_req, res) => {
  await AdminSessions.deleteOne({ _id: res.locals.session._id })
  res.clearCookie('aurel_admin', cookie)
  if (res.locals.session.verified) await audit('Signed out')
  res.sendStatus(204)
})
const lockInput = z
  .string()
  .min(1)
  .max(72)
  .refine((value) => Buffer.byteLength(value) <= 72)
const expired = 'Sign in again to continue.'
async function createLock(data: unknown, passwordHash: string) {
  const { method, secret } = lockSetup.parse(data)
  check(
    !(await bcrypt.compare(secret, passwordHash)),
    400,
    'Choose a lock different from the sign-in password.',
  )
  return { lockMethod: method, lockHash: await bcrypt.hash(secret, 12) }
}
async function consumeSession(session: { _id: string; verified: boolean }) {
  const used = await AdminSessions.deleteOne({
    _id: session._id,
    verified: session.verified,
    expires: { $gt: new Date() },
  })
  check(used.deletedCount, 401, expired)
}
async function rotateCredentials(
  session: { _id: string; verified: boolean },
  user: Identity,
  patch: Partial<Pick<Account, 'lockHash' | 'lockMethod' | 'passwordHash' | 'temporaryPassword'>>,
  action: string,
) {
  await consumeSession(session)
  const changed = await Users.findOneAndUpdate(
    { _id: user._id, version: user.version },
    { $set: patch, $inc: { version: 1 } },
    { returnDocument: 'after' },
  ).lean()
  check(changed, 401, expired)
  await Promise.all([
    AdminSessions.deleteMany({ userId: user._id, version: { $ne: changed.version } }),
    Sessions.deleteMany({ userId: user._id, version: { $ne: changed.version } }),
    audit(action),
  ])
  return changed
}
admin.post('/unlock', limited, async (req, res) => {
  const session = res.locals.session
  check(!session.verified, 409, 'Already unlocked.')
  const pending = await AdminSessions.findOneAndUpdate(
    { _id: session._id, verified: false, attempts: { $lt: 5 }, expires: { $gt: new Date() } },
    { $inc: { attempts: 1 } },
  )
  check(pending, 401, expired)
  const user = await Users.findOne({ _id: settings.ADMIN_USER_ID, version: session.version }).lean()
  check(user, 401, expired)
  let identity = user
  if (!user.lockHash) {
    check(user.adminOnly, 403, expired)
    const lock = await createLock(req.body, user.passwordHash)
    identity = await rotateCredentials(session, user, lock, 'Set up app lock')
  } else {
    const { secret } = z.strictObject({ secret: lockInput }).parse(req.body)
    check(await bcrypt.compare(secret, user.lockHash), 403, 'Incorrect app lock. Try again.')
    await consumeSession(session)
  }
  await audit('Signed in')
  await issue(res, identity, true, session.deadline.getTime())
})
// A password-only cookie is restricted to setup, verification and sign-out.
admin.use((_req, res, next) => {
  check(res.locals.session.verified, 423, 'Complete your app lock first.')
  next()
})
admin.use('/inbox', inbox('admin', audit))
admin.post('/lock', async (_req, res) => {
  const current = res.locals.session
  await consumeSession(current)
  await issue(res, res.locals.identity, false, current.deadline.getTime())
})
admin.post('/security/password', limited, async (req, res) => {
  const { password } = renew.parse(req.body)
  const user = await Users.findOne({
    _id: settings.ADMIN_USER_ID,
    version: res.locals.session.version,
  }).lean()
  check(user, 401, expired)
  check(
    !(await bcrypt.compare(password, user.passwordHash)),
    400,
    'New password cannot be the same as the current password.',
  )
  check(
    user.lockHash && !(await bcrypt.compare(password, user.lockHash)),
    400,
    'Choose a password different from your app lock.',
  )
  const changed = await rotateCredentials(
    res.locals.session,
    user,
    { passwordHash: await bcrypt.hash(password, 12), temporaryPassword: false },
    'Changed password',
  )
  await issue(res, changed, true, res.locals.session.deadline.getTime())
})
admin.post('/security/lock', limited, async (req, res) => {
  const current = lockInput.parse(req.body?.current)
  const user = await Users.findOne({
    _id: settings.ADMIN_USER_ID,
    version: res.locals.session.version,
  }).lean()
  check(user, 401, expired)
  check(
    user.lockHash && (await bcrypt.compare(current, user.lockHash)),
    403,
    'Incorrect current app lock.',
  )
  const lock = await createLock(req.body, user.passwordHash)
  const changed = await rotateCredentials(res.locals.session, user, lock, 'Changed app lock')
  await issue(res, changed, true, res.locals.session.deadline.getTime())
})
// Only visible, unlocked sessions with a recent heartbeat count as online.
const activeUsers = () =>
  Sessions.distinct('userId', {
    expires: { $gt: new Date() },
    $or: [{ grantHash: { $exists: true } }, { 'tabs.grantHash': { $exists: true } }],
    lastSeenAt: { $gte: new Date(Date.now() - 75000) },
  })
admin.post('/users/:id/moderate', async (req, res) => {
  await moderate(id.parse(req.params.id), req.body, audit)
  res.sendStatus(204)
})
admin.use(
  '/users/:id/space',
  async (req, res, next) => {
    check(req.method === 'GET', 405, 'This workspace is read-only.')
    const userId = id.parse(req.params.id)
    const user = await Users.findOne({ _id: userId, adminOnly: { $ne: true } })
      .select('name email preferences lastDevice.scheme')
      .lean()
    check(user)
    req.owner = { ...user, preferences: preferencesSchema.parse(user.preferences) }
    if (req.path === '/auth/me') {
      await audit('Opened workspace', userId)
      if (req.owner.preferences.mode === 'system' && user.lastDevice?.scheme)
        req.owner.preferences.mode = user.lastDevice.scheme
      return ok(res, publicUser(req.owner))
    }
    if (req.path === '/media') {
      await audit('Viewed media', userId)
      const rows = await Assets.find({ userId }).sort({ createdAt: -1 }).lean()
      return ok(
        res,
        rows.map((a) => ({ ...assetDto(a), url: '/api/admin/users/' + userId + '/media/' + a._id })),
      )
    }
    if (req.path === '/items') await audit('Viewed items', userId)
    next()
  },
  readJournal,
)
admin.get('/overview', async (_req, res) => {
  const members = { adminOnly: { $ne: true } }
  const active = await activeUsers()
  const start = new Date()
  start.setUTCHours(0, 0, 0, 0)
  start.setUTCDate(start.getUTCDate() - 13)
  const [users, online, banned, items, media, devices, days, rows] = await Promise.all([
    Users.countDocuments(members),
    Users.countDocuments({ ...members, _id: { $in: active }, bannedAt: null }),
    Users.countDocuments({ ...members, bannedAt: { $ne: null } }),
    Items.countDocuments(),
    Assets.countDocuments(),
    Users.aggregate([
      { $match: members },
      { $group: { _id: { $ifNull: ['$lastDevice.type', 'Unknown'] }, n: { $sum: 1 } } },
    ]),
    Users.aggregate([
      { $match: { ...members, createdAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d' } }, n: { $sum: 1 } } },
    ]),
    Users.find(members).select(fields).sort({ _id: -1 }).limit(5).lean(),
  ])
  const trend = Array.from({ length: 14 }, (_, i) => {
    const day = new Date(+start + 86400000 * i).toISOString().slice(0, 10)
    return { day, n: days.find((d) => d._id === day)?.n || 0 }
  })
  await audit('Viewed overview')
  ok(res, {
    users,
    online,
    banned,
    items,
    media,
    devices,
    trend,
    rows: rows.map((u) => ({ ...u, online: !u.bannedAt && active.includes(u._id) })),
  })
})
admin.get('/users', async (req, res) => {
  const { page, q } = pageQuery.parse(req.query)
  const term = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const members = { adminOnly: { $ne: true } }
  const active = await activeUsers()
  const status = z.enum(['all', 'online', 'offline', 'banned']).default('all').parse(req.query.status)
  const scope =
    status === 'banned'
      ? { bannedAt: { $ne: null } }
      : status === 'all'
        ? {}
        : { bannedAt: null, _id: status === 'online' ? { $in: active } : { $nin: active } }
  const filter = {
    ...members,
    ...scope,
    ...(q
      ? {
          $or: ['name', 'email', '_id'].map((key) => ({ [key]: { $regex: term, $options: 'i' } })),
        }
      : {}),
  }
  const [rows, total, users, items, media, online, banned] = await Promise.all([
    Users.find(filter)
      .select(fields)
      .sort({ _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Users.countDocuments(filter),
    Users.countDocuments(members),
    Items.countDocuments(),
    Assets.countDocuments(),
    Users.countDocuments({ ...members, _id: { $in: active }, bannedAt: null }),
    Users.countDocuments({ ...members, bannedAt: { $ne: null } }),
  ])
  const pageUsers = { userId: { $in: rows.map((u) => u._id) } }
  const [journal, uploads] = await Promise.all([
    Items.aggregate([
      { $match: pageUsers },
      {
        $group: {
          _id: '$userId',
          count: { $sum: 1 },
          completed: { $sum: { $cond: [{ $eq: ['$status', 'Completed'] }, 1, 0] } },
        },
      },
    ]),
    Assets.aggregate([
      { $match: pageUsers },
      { $group: { _id: '$userId', count: { $sum: 1 }, bytes: { $sum: '$size' } } },
    ]),
    audit('Viewed directory'),
  ])
  const ids = new Set(active)
  ok(res, {
    rows: rows.map((u) => {
      const list = journal.find((entry) => entry._id === u._id)
      const files = uploads.find((entry) => entry._id === u._id)
      const usage = {
        items: list?.count ?? 0,
        completed: list?.completed ?? 0,
        uploads: files?.count ?? 0,
        bytes: files?.bytes ?? 0,
      }
      return { ...u, online: !u.bannedAt && ids.has(u._id), usage }
    }),
    total,
    limit,
    users,
    items,
    media,
    online,
    banned,
  })
})
admin.get('/users/:id', async (req, res) => {
  const userId = id.parse(req.params.id)
  const user = await Users.findOne({ _id: userId, adminOnly: { $ne: true } })
    .select(fields + ' preferences lockMethod')
    .lean()
  check(user)
  const [categories, devices, items, media] = await Promise.all([
    Categories.find({ userId }).sort({ _id: 1 }).lean(),
    Sessions.find({ userId, expires: { $gt: new Date() } })
      .select('device createdAt lastSeenAt -_id')
      .sort({ _id: -1 })
      .lean(),
    Items.countDocuments({ userId }),
    Assets.countDocuments({ userId }),
  ])
  await audit('Viewed profile', userId)
  ok(res, {
    ...publicUser(user),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastDevice: user.lastDevice,
    bannedAt: user.bannedAt,
    lastSeenAt: user.lastSeenAt,
    networkLocation: user.networkLocation,
    devices,
    categories: categories.map(dto),
    items,
    media,
  })
})
admin.get('/users/:id/:section', async (req, res) => {
  const userId = id.parse(req.params.id)
  const section = z.enum(['items', 'media']).parse(req.params.section)
  const { page } = pageQuery.parse(req.query)
  await audit('Viewed ' + section, userId)
  const offset = (page - 1) * limit
  const rows =
    section === 'items'
      ? (await Items.find({ userId }).sort({ _id: -1 }).skip(offset).limit(limit).lean()).map(dto)
      : (await Assets.find({ userId }).sort({ _id: -1 }).skip(offset).limit(limit).lean()).map(
          (file) => ({
            ...assetDto(file),
            url: '/api/admin/users/' + userId + '/media/' + file._id,
          }),
        )
  ok(res, { rows, limit })
})
admin.get('/users/:id/media/:file', async (req, res) => {
  const userId = id.parse(req.params.id)
  const file = await Assets.findOne({ userId, _id: id.parse(req.params.file) }).lean()
  check(file)
  await audit('Opened file', userId, file._id)
  await deliver(req, res, file)
})
admin.get('/activity', async (req, res) => {
  const { page } = pageQuery.parse(req.query)
  const [rows, total] = await Promise.all([
    Access.find()
      .select('action target asset at')
      .sort({ _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Access.countDocuments(),
  ])
  // Resolve labels from current records in two bounded queries. Deleted accounts
  // and files leave audit events, without copies of personal data in the log.
  const targets = [...new Set(rows.flatMap((row) => (row.target ? [row.target] : [])))]
  const assets = [...new Set(rows.flatMap((row) => (row.asset ? [row.asset] : [])))]
  const [people, files] = await Promise.all([
    targets.length
      ? Users.find({ _id: { $in: targets } })
          .select('name email')
          .lean()
      : [],
    assets.length
      ? Assets.find({ _id: { $in: assets }, userId: { $in: targets } })
          .select('name userId')
          .lean()
      : [],
  ])
  const events = rows.map((row) => {
    const person = people.find((u) => u._id === row.target)
    const file = files.find((a) => a._id === row.asset && a.userId === row.target)
    return {
      ...row,
      userName: person?.name,
      userEmail: person?.email,
      fileName: file?.name,
    }
  })
  ok(res, { rows: events, total, limit })
})
admin.use(() => {
  throw new HttpError(404, 'Admin endpoint not found.')
})
