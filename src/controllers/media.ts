import { rm } from 'node:fs/promises'
import { Router, type Request, type RequestHandler } from 'express'
import { rateLimit } from 'express-rate-limit'
import multer from 'multer'
import { z } from 'zod'
import { id } from '@aurel/shared'
import { Assets, Items, Categories, Users, assetDto } from '../models'
import { check, ok, HttpError } from '../middleware/http'
import { settings } from '../config'
import { store, incoming, discard, deliver, requireStorage } from '../services/storage'

export const media = Router()
const filter = (req: Request) => ({ _id: id.parse(req.params.id), userId: req.owner._id })
const upload = multer({
  dest: incoming,
  limits: { fileSize: 100 * 1024 * 1024, files: 15, parts: 18, fields: 2, fieldSize: 1024 },
})
const limited = rateLimit({ limit: 80, windowMs: 60000, standardHeaders: true, legacyHeaders: false })
const canUpload: RequestHandler = (_req, _res, next) => {
  requireStorage(settings.MEDIA_STORAGE)
  next()
}
const clearTemp = async (files: Express.Multer.File[]) =>
  Promise.allSettled(files.map((file) => rm(file.path, { force: true })))
media.get('/media', async (req, res) =>
  ok(res, (await Assets.find({ userId: req.owner._id }).sort({ createdAt: -1 }).lean()).map(assetDto)),
)
media.post('/media/upload', limited, canUpload, upload.array('files', 15), async (req, res) => {
  const files = req.files as Express.Multer.File[]
  check(files?.length, 400, 'Select at least one file.')
  const uploaded: Awaited<ReturnType<typeof store>>[] = []
  try {
    const type = z.enum(['media', 'image', 'font', 'audio']).default('media').parse(req.query.type)
    const userId = req.owner._id
    for (const f of files) uploaded.push(await store(f, type, userId))
    const docs = await Assets.insertMany(uploaded.map((a) => ({ ...a, userId })))
    // A long upload may finish after access was revoked.
    if (!(await Users.exists({ _id: userId, bannedAt: null, deletingAt: null }))) {
      await Assets.deleteMany({ userId, _id: { $in: docs.map((d) => d._id) } })
      throw new HttpError(403, 'Account unavailable.')
    }
    ok(res, docs.map(assetDto), 201)
  } catch (e) {
    await Promise.allSettled(uploaded.map(discard))
    throw e
  } finally {
    await clearTemp(files)
  }
})
media.get('/media/:id', async (req, res) => {
  const a = await Assets.findOne(filter(req)).lean()
  check(a)
  await deliver(req, res, a)
})
media.put('/media/:id', limited, canUpload, upload.single('file'), async (req, res) => {
  const f = req.file
  check(f, 400, 'Select a replacement file.')
  try {
    const where = filter(req),
      old = await Assets.findOne(where).lean()
    check(old)
    requireStorage(old.provider)
    const replacement = await store(f, old.kind, where.userId)
    const updated = await Assets.findOneAndUpdate(
      { ...where, key: old.key },
      { $set: replacement, $unset: { syncVersion: 1 } },
      { returnDocument: 'after' },
    )
    if (!updated) await discard(replacement)
    check(updated, 409, 'File was changed. Try again.')
    await discard(old)
    ok(res, assetDto(updated))
  } finally {
    await clearTemp([f])
  }
})
media.delete('/media/:id', async (req, res) => {
  const where = filter(req),
    { userId, _id } = where
  const file = await Assets.findOne(where).lean()
  check(file)
  const p = req.owner.preferences,
    ref = 'asset:' + _id
  const used =
    [p.logo, p.avatar, p.wallpaper, p.feedback.clip].includes(_id) ||
    Object.values(p.icons).includes(ref) ||
    Object.values(p.fonts).includes(ref) ||
    (await Categories.exists({ userId, $or: [{ icon: ref }, { cover: ref }] })) ||
    (await Items.exists({ userId, $or: [{ coverImage: _id }, { media: _id }] }))
  check(!used, 409, 'Remove this file from items, categories and appearance settings first.')
  await discard(file)
  await Assets.deleteOne({ ...where, key: file.key })
  res.sendStatus(204)
})
