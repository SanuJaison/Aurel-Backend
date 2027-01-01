import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { categorySchema, id, itemSchema, label, today } from '@aurel/shared'
import { Items, Categories, Users, dto } from '../models'
import { check, ok } from '../middleware/http'
import { iconId, requireAssets, verifyItem } from '../services/ownership'
import { patch, query } from '../validators'
import { stats, fetchItems, upcoming } from '../services/journal'
export const journal = Router()
export const readJournal = Router()
journal.use(readJournal)
const key = (req: Request) => ({ userId: req.owner._id, _id: id.parse(req.params.id) })
readJournal.get('/categories', async (req, res) => {
  const userId = req.owner._id
  const [rows, counts] = await Promise.all([
    Categories.find({ userId }).sort({ createdAt: 1, _id: 1 }).lean(),
    Items.aggregate([
      { $match: { userId } },
      {
        $group: {
          _id: '$categoryId',
          total: { $sum: 1 },
          completed: { $sum: { $cond: [{ $eq: ['$status', 'Completed'] }, 1, 0] } },
        },
      },
    ]),
  ])
  const byCategory = new Map(counts.map((count) => [count._id, count]))
  ok(
    res,
    rows.map((row) => {
      const c = byCategory.get(row._id)
      // Old default covers were persisted at signup. Leave user edits alone.
      if (
        row.isDefault &&
        row.name === 'Anime to Watch' &&
        row.cover === 'tokyo' &&
        row.createdAt?.getTime() === row.updatedAt?.getTime()
      )
        row.cover = 'anime'
      return { ...dto(row), total: c?.total || 0, completed: c?.completed || 0 }
    }),
  )
})
async function category(req: Request, res: Response) {
  const userId = req.owner._id
  const data = categorySchema.parse(req.body)
  await requireAssets(userId, [iconId(data.icon), iconId(data.cover || '')], 'image')
  const values = { ...data, normalized: data.name.normalize('NFKC').toLowerCase() }
  const created = req.method === 'POST'
  const doc = created
    ? await Categories.create({ ...values, userId, isDefault: false })
    : await Categories.findOneAndUpdate(key(req), { $set: values }, { returnDocument: 'after' })
  check(doc)
  ok(res, dto(doc.toObject()), created ? 201 : 200)
}
journal.post('/categories', category)
journal.put('/categories/:id', category)
journal.delete('/categories/:id', async (req, res) => {
  const filter = key(req),
    { userId, _id } = filter
  check(await Categories.exists(filter))
  if (await Items.exists({ userId, categoryId: _id })) {
    const to = id.parse(req.body?.replacement)
    check(
      to !== _id && (await Categories.exists({ _id: to, userId })),
      400,
      'Select a different category in your space.',
    )
    await Items.updateMany({ userId, categoryId: _id }, { $set: { categoryId: to } })
  }
  await Categories.deleteOne(filter)
  await Users.updateOne({ _id: userId }, { $pull: { 'preferences.categories': _id } })
  res.sendStatus(204)
})
readJournal.get('/items', async (req, res) =>
  ok(res, await fetchItems(req.owner._id, query.parse(req.query))),
)
readJournal.get('/items/:id', async (req, res) => {
  const row = await Items.findOne(key(req)).lean()
  check(row)
  ok(res, dto(row))
})
async function write(req: Request, res: Response) {
  const userId = req.owner._id
  const creating = req.method === 'POST'
  const old = creating ? null : await Items.findOne(key(req)).lean()
  if (!creating) check(old)
  const changes =
    req.method === 'PATCH'
      ? (req.path.endsWith('/status')
          ? z.object({ status: label })
          : req.path.endsWith('/priority')
            ? z.object({ priority: label })
            : patch
        ).parse(req.body)
      : itemSchema.parse(req.body)
  const record = itemSchema.parse({ ...old, ...changes })
  record.completedAt = record.status === 'Completed' ? record.completedAt || today() : ''
  await verifyItem(userId, record)
  const doc = creating
    ? await Items.create({ userId, ...record })
    : await Items.findOneAndUpdate(
        key(req),
        { $set: record },
        { returnDocument: 'after', runValidators: true },
      )
  check(doc)
  ok(res, dto(doc.toObject()), creating ? 201 : 200)
}
journal.post('/items', write)
// Only the visible prefix is sent, so later pages keep their relative order.
journal.put('/items/order', async (req, res) => {
  const userId = req.owner._id
  const ids = z.array(id).min(2).max(20000).parse(req.body?.ids)
  check(new Set(ids).size === ids.length, 400, 'An item was listed twice.')
  const existing = await Items.find({ userId })
    .sort({ position: -1, createdAt: -1, _id: -1 })
    .select('_id position')
    .limit(ids.length)
    .lean()
  const allowed = new Set(existing.map((row) => row._id))
  check(
    ids.every((k) => allowed.has(k)),
    409,
    'The list changed. Reload and try again.',
  )
  const first = Math.max(Date.now(), (existing[0]?.position || 0) + ids.length)
  await Items.bulkWrite(
    ids.map((_id, i) => ({
      updateOne: {
        filter: { userId, _id },
        update: { $set: { position: first - i } },
        timestamps: false,
      },
    })),
  )
  res.sendStatus(204)
})
journal.put('/items/:id', write)
journal.patch(['/items/:id', '/items/:id/status', '/items/:id/priority'], write)
journal.delete('/items/:id', async (req, res) => {
  check((await Items.deleteOne(key(req))).deletedCount)
  res.sendStatus(204)
})
readJournal.get('/dashboard/summary', async (req, res) =>
  ok(res, await stats(req.owner._id, req.owner.preferences.days)),
)
readJournal.get('/dashboard/recent', async (req, res) => {
  const rows = await Items.find({ userId: req.owner._id })
    .sort(req.query.updated === 'true' ? { updatedAt: -1 } : { createdAt: -1 })
    .limit(6)
    .lean()
  ok(res, rows.map(dto))
})
readJournal.get('/dashboard/upcoming', async (req, res) => {
  const days = z.coerce.number().int().min(0).max(36500).default(36500).parse(req.query.days)
  const rows = await Items.find(upcoming(req.owner._id, days))
    .sort({ targetDate: 1 })
    .limit(req.query.days ? 100 : 6)
    .lean()
  ok(res, rows.map(dto))
})
