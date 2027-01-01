import { Router, type Request } from 'express'
import { rm } from 'node:fs/promises'
import { isDeepStrictEqual as same } from 'node:util'
import mongoose from 'mongoose'
import multer from 'multer'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import {
  id,
  categorySchema,
  itemSchema,
  preferencesSchema,
  mediaSchema,
  today,
  type Prefs,
} from '@aurel/shared'
import {
  Users,
  Items,
  Categories,
  Assets,
  assetDto,
  dto,
  publicUser,
  type Cat,
  type Stored,
} from '../models'
import { Receipts } from '../models/sync'
import { check, ok, HttpError } from '../middleware/http'
import { verifyItem, requireAssets, iconId } from '../services/ownership'
import { store, discard, incoming } from '../services/storage'

export const sync = Router()
sync.use((req, _res, next) => {
  check(req.get('X-Aurel') === 'mobile', 403, 'Mobile sync only.')
  next()
})
const mutation = z.object({
  key: id,
  id,
  kind: z.enum(['items', 'categories', 'preferences', 'order', 'media']),
  before: z.unknown(),
  after: z.unknown(),
  replacement: id.or(z.literal('')).optional(),
  members: z.array(id).optional(),
})
type Mutation = z.infer<typeof mutation>
const categoryDto = (c: Cat) => {
  const data = dto(c)
  if (
    c.isDefault &&
    c.name === 'Anime to Watch' &&
    c.cover === 'tokyo' &&
    c.createdAt?.getTime() === c.updatedAt?.getTime()
  )
    data.cover = 'anime'
  return data
}
const version = (file: Stored) => file.syncVersion || file.updatedAt.toISOString()
const order = { position: -1, createdAt: -1, _id: -1 } as const

// On Atlas a mutation and its receipt commit together. Local, standalone
// MongoDB has no multi-document transactions. Serialize those requests and
// still use stable ids, conditional updates and replay checks.
mongoose.set('transactionAsyncLocalStorage', true)
let transactional: Promise<boolean> | undefined
async function atomic<T>(fn: () => Promise<T>) {
  transactional ??= mongoose.connection
    .db!.admin()
    .command({ hello: 1 })
    .then((r) => Boolean(r.setName || r.msg === 'isdbgrid'))
    .catch((err) => {
      transactional = undefined
      throw err
    })
  return (await transactional) ? mongoose.connection.transaction(fn) : fn()
}
const pending = new Map<string, Promise<void>>()
async function serial<T>(userId: string, work: () => Promise<T>) {
  const last = pending.get(userId)
  let release!: () => void
  const next = new Promise<void>((r) => {
    release = r
  })
  pending.set(userId, next)
  try {
    await last
    return await work()
  } finally {
    release()
    if (pending.get(userId) === next) pending.delete(userId)
  }
}
sync.get('/snapshot', async (req, res) => {
  const owner = { userId: req.owner._id }
  const [items, categories, media] = await Promise.all([
    Items.find(owner).sort(order).lean(),
    Categories.find(owner).sort({ createdAt: 1, _id: 1 }).lean(),
    Assets.find(owner).sort({ createdAt: -1 }).lean(),
  ])
  ok(res, {
    user: publicUser(req.owner),
    items: items.map(dto),
    categories: categories.map(categoryDto),
    media: media.map((a) => ({ ...assetDto(a), revision: version(a) })),
  })
})
const changed = 'Changed on another device. Review both versions before syncing.'
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
// Only fields changed locally participate in the merge. Collections such
// as tags, ordered lists and attachments are intentionally indivisible.
function merge(base: unknown, local: unknown, remote: unknown): unknown {
  if (same(base, local)) return remote
  if (same(base, remote) || same(local, remote)) return local
  if (record(base) && record(local) && record(remote)) {
    return Object.fromEntries(
      [...new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])].flatMap(
        (k) => {
          const val = merge(base[k], local[k], remote[k])
          return val === undefined ? [] : [[k, val]]
        },
      ),
    )
  }
  throw new HttpError(409, changed)
}
function resolve<T>(schema: z.ZodType<T>, m: Mutation, current: unknown | null): T | null {
  const remote = current === null ? null : schema.parse(current)
  const before = m.before === null ? null : schema.parse(m.before)
  const after = m.after === null ? null : schema.parse(m.after)
  check(after !== null || before !== null, 400, 'Missing change.')
  return schema.nullable().parse(merge(before, after, remote))
}
async function verifyDesign(userId: string, p: Prefs) {
  await requireAssets(
    userId,
    [p.logo, p.avatar, p.wallpaper, ...Object.values(p.icons).map(iconId)],
    'image',
  )
  await requireAssets(userId, Object.values(p.fonts).map(iconId), 'font')
  await requireAssets(userId, [p.feedback.clip], 'audio')
  if (p.categories.length)
    check(
      (await Categories.countDocuments({ userId, _id: { $in: p.categories } })) === p.categories.length,
      409,
      'Category order changed.',
    )
}
async function apply(req: Request, m: Mutation, incomingFile?: Awaited<ReturnType<typeof store>>) {
  const userId = req.owner._id,
    owner = { userId },
    where = { ...owner, _id: m.id }
  const account = await Users.findOne({
    _id: userId,
    version: req.owner.version,
    bannedAt: null,
    deletingAt: null,
    adminOnly: { $ne: true },
  }).lean()
  check(account, 401, 'Sign in again.')
  if (m.kind === 'preferences') {
    const prefs = resolve(preferencesSchema, m, account.preferences)
    check(prefs, 400, 'Preferences cannot be removed.')
    await verifyDesign(userId, prefs)
    const result = await Users.updateOne(
      { _id: userId, version: account.version, updatedAt: account.updatedAt },
      { $set: { preferences: prefs } },
    )
    check(result.matchedCount, 409, changed)
  } else if (m.kind === 'items') {
    const old = await Items.findOne(where).lean()
    const next = resolve(itemSchema, m, old)
    if (next) {
      next.completedAt = next.status === 'Completed' ? next.completedAt || today() : ''
      await verifyItem(userId, next)
      if (!old) await Items.create({ ...where, ...next, position: Date.now() })
      else
        check(
          (await Items.updateOne({ ...where, updatedAt: old.updatedAt }, { $set: next })).matchedCount,
          409,
          changed,
        )
    } else if (old)
      check((await Items.deleteOne({ ...where, updatedAt: old.updatedAt })).deletedCount, 409, changed)
  } else if (m.kind === 'categories') {
    const old = await Categories.findOne(where).lean()
    const next = resolve(categorySchema, m, old ? categoryDto(old) : null)
    if (next) {
      await requireAssets(userId, [iconId(next.icon), iconId(next.cover || '')], 'image')
      const data = { ...next, normalized: next.name.normalize('NFKC').toLowerCase() }
      if (!old) await Categories.create({ ...where, ...data, isDefault: false })
      else
        check(
          (await Categories.updateOne({ ...where, updatedAt: old.updatedAt }, { $set: data }))
            .matchedCount,
          409,
          changed,
        )
    } else if (old) {
      const ids = await Items.distinct('_id', { ...owner, categoryId: m.id })
      check(same(ids.sort(), (m.members || []).sort()), 409, changed)
      if (ids.length) {
        check(
          m.replacement &&
            m.replacement !== m.id &&
            (await Categories.exists({ ...owner, _id: m.replacement })),
          409,
          'Choose another category first.',
        )
        await Items.updateMany(
          { ...owner, _id: { $in: ids }, categoryId: m.id },
          { $set: { categoryId: m.replacement } },
        )
      }
      check(
        (await Categories.deleteOne({ ...where, updatedAt: old.updatedAt })).deletedCount,
        409,
        changed,
      )
      await Users.updateOne({ _id: userId }, { $pull: { 'preferences.categories': m.id } })
    }
  } else if (m.kind === 'order') {
    const list = z.array(id).min(2).max(20000)
    const ids = list.parse(m.after),
      before = list.parse(m.before)
    const rows = await Items.find(owner).sort(order).select('_id position').lean()
    const current = rows.map((i) => i._id)
    check(same(current, ids) || same(current, before), 409, changed)
    check(new Set(ids).size === ids.length && same([...ids].sort(), current.sort()), 409, changed)
    const first = Math.max(Date.now(), (rows[0]?.position || 0) + ids.length)
    await Items.bulkWrite(
      ids.map((_id, i) => ({
        updateOne: {
          filter: { ...owner, _id },
          update: { $set: { position: first - i } },
          timestamps: false,
        },
      })),
    )
  } else {
    const old = await Assets.findOne(where).lean()
    const expected =
      m.before === null ? null : z.object({ revision: z.string() }).parse(m.before).revision
    if (old?.syncVersion === m.key || (!old && m.after === null)) return
    check((old ? version(old) : null) === expected, 409, changed)
    if (m.after !== null) {
      const data = mediaSchema.parse(m.after)
      check(
        incomingFile &&
          data.id === m.id &&
          data.size === incomingFile.size &&
          data.kind === incomingFile.kind &&
          (!old || old.kind === incomingFile.kind),
        400,
        'File details do not match.',
      )
      const file = { ...incomingFile, syncVersion: m.key }
      if (!old) await Assets.create({ ...where, ...file })
      else
        check(
          (await Assets.updateOne({ ...where, key: old.key }, { $set: file })).matchedCount,
          409,
          changed,
        )
    } else if (old) {
      const p = preferencesSchema.parse(account.preferences),
        ref = 'asset:' + m.id
      const used =
        [p.logo, p.avatar, p.wallpaper, p.feedback.clip].includes(m.id) ||
        Object.values(p.icons).includes(ref) ||
        Object.values(p.fonts).includes(ref) ||
        (await Categories.exists({ ...owner, $or: [{ icon: ref }, { cover: ref }] })) ||
        (await Items.exists({ ...owner, $or: [{ coverImage: m.id }, { media: m.id }] }))
      check(!used, 409, 'Remove this file from items and appearance settings first.')
      check((await Assets.deleteOne({ ...where, key: old.key })).deletedCount, 409, changed)
    }
    return old || undefined
  }
}
const receipt = (req: Request, key: string) => ({
  _id: req.owner._id + ':' + key,
  userId: req.owner._id,
})
sync.get('/receipt/:key', async (req, res) => {
  const r = await Receipts.findOne(receipt(req, id.parse(req.params.key))).lean()
  ok(res, { status: r ? (r.cancelled ? 'cancelled' : 'applied') : 'waiting' })
})
sync.post('/cancel/:key', async (req, res) => {
  const filter = receipt(req, id.parse(req.params.key))
  const row = await serial(req.owner._id, () =>
    Receipts.findOneAndUpdate(
      filter,
      { $setOnInsert: { cancelled: true } },
      { upsert: true, returnDocument: 'after' },
    )
      .lean()
      .exec(),
  )
  ok(res, { status: row?.cancelled ? 'cancelled' : 'applied' })
})
const upload = multer({
  dest: incoming,
  limits: { files: 1, fields: 1, fileSize: 100 * 1024 * 1024, fieldSize: 8192 },
})
sync.post(
  '/apply',
  rateLimit({ limit: 180, windowMs: 60000, standardHeaders: true, legacyHeaders: false }),
  upload.single('file'),
  async (req, res) => {
    let staged: Awaited<ReturnType<typeof store>> | undefined
    try {
      let body = req.body
      if (req.file) {
        try {
          body = JSON.parse(req.body.change)
        } catch {
          throw new HttpError(400, 'Invalid upload details.')
        }
      }
      const m = mutation.parse(body)
      const filter = receipt(req, m.key)
      const done = await Receipts.findOne(filter).lean()
      if (done) return ok(res, { status: done.cancelled ? 'cancelled' : 'applied' })
      if (req.file) {
        check(m.kind === 'media', 400, 'Unexpected file.')
        const data = mediaSchema.parse(m.after)
        req.file.originalname = data.name
        staged = await store(req.file, data.kind, req.owner._id)
      }
      const result = await serial(req.owner._id, () =>
        atomic(async () => {
          const exists = await Receipts.findOne(filter).lean()
          if (exists) return { status: exists.cancelled ? 'cancelled' : 'applied' }
          const previous = await apply(req, m, staged)
          await Receipts.create(filter)
          return { status: 'applied', previous }
        }),
      )
      if (result.previous)
        await discard(result.previous).catch(() => console.warn('Previous sync asset pending cleanup'))
      ok(res, { status: result.status })
    } finally {
      if (req.file) await rm(req.file.path, { force: true })
      if (staged) {
        // A lost commit acknowledgement must never remove a referenced object.
        const saved = await Assets.exists({ userId: req.owner._id, key: staged.key })
        if (!saved) await discard(staged).catch(() => {})
      }
    }
  },
)
