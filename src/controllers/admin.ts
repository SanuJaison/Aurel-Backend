import { Router } from 'express'
import { model, Schema } from 'mongoose'
import { randomBytes } from 'node:crypto'
import { rateLimit } from 'express-rate-limit'
import bcrypt from 'bcrypt'
import { z } from 'zod'
import { id } from '@aurel/shared'
import { login } from '../validators'
import { production, settings } from '../config'
import { Assets, Categories, Items, Sessions, Users, assetDto, dto, publicUser } from '../models'
import { check, ok, HttpError } from '../middleware/http'
import { digest } from '../middleware/auth'
import { deliver } from '../services/storage'

const ttl = 30 * 60 * 1000
const cookie = { httpOnly: true, secure: production, sameSite: 'strict', path: '/api/admin' } as const
const AdminSessions = model(
  'AurelAdminSession',
  new Schema({
    _id: String,
    userId: String,
    version: Number,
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
const credentials = login.extend({ secret: z.string().min(1).max(72) }).strict()
const invalid = 'Check your administrator credentials and app lock.'
const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  q: z.string().trim().max(100).default(''),
})
const limit = 24
const fields = '_id name email createdAt updatedAt lastDevice sharedLocation'
const dummy = bcrypt.hashSync(randomBytes(32).toString('hex'), 12)
export const admin = Router()

// This API has its own cookie, admin allowlist and same-origin proxy. A regular
// Aurel session or an account with the same email cannot confer admin access.
admin.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store')
  check(
    settings.ADMIN_USER_ID && (!production || settings.ADMIN_ORIGIN),
    503,
    'Admin access is not configured.',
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
admin.post('/login', limited, async (req, res) => {
  const { email, password, secret } = credentials.parse(req.body)
  const user = await Users.findById(settings.ADMIN_USER_ID).lean()
  const [signedIn, unlocked] = await Promise.all([
    bcrypt.compare(password, user?.passwordHash || dummy),
    bcrypt.compare(secret, user?.lockHash || dummy),
  ])
  check(user, 401, invalid)
  check(user.email === email && user.lockHash && signedIn && unlocked, 401, invalid)
  const token = randomBytes(32).toString('hex')
  const expires = new Date(Date.now() + ttl)
  await audit('Signed in')
  await AdminSessions.create({ _id: digest(token), userId: user._id, version: user.version, expires })
  res.cookie('aurel_admin', token, { ...cookie, maxAge: ttl })
  ok(res, { name: user.name, email: user.email, expires })
})

admin.use(async (req, res, next) => {
  const raw = req.headers.cookie?.match(/(?:^|;\s*)aurel_admin=([0-9a-f]{64})(?:;|$)/)?.[1]
  const session = raw
    ? await AdminSessions.findOne({
        _id: digest(raw),
        userId: settings.ADMIN_USER_ID,
        expires: { $gt: new Date() },
      }).lean()
    : null
  const admin =
    session &&
    (await Users.findOne({
      _id: settings.ADMIN_USER_ID,
      version: session.version,
      lockHash: { $exists: true },
    })
      .select('email name')
      .lean())
  if (!session || !admin) {
    res.clearCookie('aurel_admin', cookie)
    if (req.path === '/me') return ok(res, null)
    throw new HttpError(401, 'Admin sign-in required.')
  }
  res.locals.session = session._id
  res.locals.identity = { name: admin.name, email: admin.email, expires: session.expires }
  next()
})
admin.get('/me', (_req, res) => ok(res, res.locals.identity))
admin.post('/logout', async (_req, res) => {
  await AdminSessions.deleteOne({ _id: res.locals.session })
  res.clearCookie('aurel_admin', cookie)
  await audit('Signed out')
  res.sendStatus(204)
})
admin.get('/users', async (req, res) => {
  const { page, q } = pageQuery.parse(req.query)
  const term = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const filter = q
    ? { $or: ['name', 'email', '_id'].map((key) => ({ [key]: { $regex: term, $options: 'i' } })) }
    : {}
  const [rows, total, users, items, media] = await Promise.all([
    Users.find(filter)
      .select(fields)
      .sort({ _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Users.countDocuments(filter),
    Users.countDocuments(),
    Items.countDocuments(),
    Assets.countDocuments(),
  ])
  await audit('Viewed directory')
  ok(res, { rows, total, limit, users, items, media })
})
admin.get('/users/:id', async (req, res) => {
  const userId = id.parse(req.params.id)
  const user = await Users.findById(userId)
    .select(fields + ' preferences lockMethod')
    .lean()
  check(user)
  const [categories, devices, items, media] = await Promise.all([
    Categories.find({ userId }).sort({ _id: 1 }).lean(),
    Sessions.find({ userId, expires: { $gt: new Date() } })
      .select('device createdAt -_id')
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
  ok(res, { rows, total, limit })
})
admin.use(() => {
  throw new HttpError(404, 'Admin endpoint not found.')
})
