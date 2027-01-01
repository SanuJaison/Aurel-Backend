import { Router } from 'express'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { id } from '@aurel/shared'
import { Users, newId } from '../models'
import { Conversations } from '../models/conversation'
import { check, ok } from '../middleware/http'

type Audit = (action: string, target?: string) => Promise<unknown>
const text = z.string().trim().min(1).max(3000)
const subject = z.string().trim().min(1).max(120)
const reply = z.strictObject({ body: text })
const contact = reply.extend({ subject, kind: z.enum(['feedback', 'problem']) })
const announcement = reply.extend({
  subject,
  allowReplies: z.boolean(),
  recipients: z.union([z.literal('all'), z.array(id).min(1).max(200)]),
  batch: z.uuid(),
})
const query = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  filter: z.enum(['all', 'unread', 'feedback', 'problem', 'notification']).default('all'),
  q: z.string().trim().max(100).default(''),
})
const limit = 20
const eligible = { adminOnly: { $ne: true }, bannedAt: null, deletingAt: null }
const protect = rateLimit({
  limit: 30,
  windowMs: 60000,
  keyGenerator: (req) => req.owner._id,
  message: { error: { message: 'Please wait a minute before sending more messages.' } },
})
const noAudit: Audit = async () => {}
export function inbox(side: 'user' | 'admin', audit: Audit = noAudit) {
  const router = Router()
  const admin = side === 'admin'
  const unreadKey = admin ? 'adminUnread' : 'userUnread'
  const scope = (userId?: string) => (admin ? {} : { userId })
  router.get('/unread', async (req, res) => {
    const unread = await Conversations.countDocuments({ ...scope(req.owner?._id), [unreadKey]: true })
    ok(res, { unread })
  })

  if (admin) {
    router.get('/recipients', async (req, res) => {
      const { q, page } = query.parse(req.query)
      const term = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const where = {
        ...eligible,
        ...(term
          ? { $or: ['name', 'email'].map((k) => ({ [k]: { $regex: term, $options: 'i' } })) }
          : {}),
      }
      const [rows, total] = await Promise.all([
        Users.find(where)
          .select('name email')
          .sort({ name: 1, _id: 1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        Users.countDocuments(where),
      ])
      ok(res, { rows, total, limit })
    })
    router.post('/notifications', async (req, res) => {
      const { subject, body, allowReplies, recipients, batch } = announcement.parse(req.body)
      const selected = recipients === 'all' ? null : [...new Set(recipients)]
      const targets = await Users.find({ ...eligible, ...(selected ? { _id: { $in: selected } } : {}) })
        .select('_id')
        .lean()
      check(
        targets.length && (!selected || targets.length === selected.length),
        409,
        'Check the recipients. One or more accounts are no longer available.',
      )
      const at = new Date()
      // Keep retries safe if the connection drops during a broadcast.
      for (let i = 0; i < targets.length; i += 250) {
        await Conversations.bulkWrite(
          targets.slice(i, i + 250).map(({ _id: userId }) => ({
            updateOne: {
              filter: { userId, batch },
              update: {
                $setOnInsert: {
                  _id: newId(),
                  userId,
                  batch,
                  subject,
                  kind: 'notification',
                  userUnread: true,
                  adminUnread: false,
                  allowReplies,
                  messages: [{ body, from: 'admin', at }],
                  count: 1,
                  createdAt: at,
                  updatedAt: at,
                },
              },
              timestamps: false,
              upsert: true,
            },
          })),
        )
      }
      await audit(
        recipients === 'all'
          ? 'Sent a notification to all users'
          : targets.length > 1
            ? 'Sent a notification to selected users'
            : 'Sent a notification',
        targets.length === 1 ? targets[0]._id : undefined,
      )
      ok(res, { sent: targets.length }, 201)
    })
  } else {
    router.post('/', protect, async (req, res) => {
      const { kind, subject, body } = contact.parse(req.body)
      const thread = await Conversations.create({
        userId: req.owner._id,
        kind,
        subject,
        allowReplies: true,
        messages: [{ from: 'user', body, at: new Date() }],
        adminUnread: true,
      })
      ok(res, { id: thread._id }, 201)
    })
  }

  router.get('/', async (req, res) => {
    const { page, filter } = query.parse(req.query)
    const where = {
      ...scope(req.owner?._id),
      ...(filter === 'all' ? {} : filter === 'unread' ? { [unreadKey]: true } : { kind: filter }),
    }
    const [threads, total] = await Promise.all([
      Conversations.find(where)
        .slice('messages', -1)
        .sort({ updatedAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Conversations.countDocuments(where),
    ])
    const senders =
      admin && threads.length
        ? await Users.find({ _id: { $in: threads.map((t) => t.userId) } })
            .select('name email')
            .lean()
        : []
    const rows = threads.map((t) => {
      const owner = senders.find((u) => u._id === t.userId)
      return {
        id: t._id,
        kind: t.kind,
        subject: t.subject,
        allowReplies: t.allowReplies,
        unread: t[unreadKey],
        updatedAt: t.updatedAt,
        preview: t.messages[0].body.slice(0, 128),
        name: owner?.name,
        email: owner?.email,
      }
    })
    ok(res, { rows, total, limit })
  })
  router.get('/:id', async (req, res) => {
    const t = await Conversations.findOne({
      ...scope(req.owner?._id),
      _id: id.parse(req.params.id),
    }).lean()
    check(t)
    const owner = admin ? await Users.findById(t.userId).select('name email').lean() : null
    ok(res, {
      id: t._id,
      kind: t.kind,
      subject: t.subject,
      allowReplies: t.allowReplies,
      unread: t[unreadKey],
      count: t.count,
      messages: t.messages,
      name: owner?.name,
      email: owner?.email,
    })
  })
  router.post('/:id/read', async (req, res) => {
    const { count } = z.strictObject({ count: z.number().int().positive() }).parse(req.body)
    // Mark only the version the reader actually saw.
    const result = await Conversations.updateOne(
      { ...scope(req.owner?._id), _id: id.parse(req.params.id), count, [unreadKey]: true },
      { $set: { [unreadKey]: false } },
      { timestamps: false },
    )
    if (admin && result.modifiedCount) {
      const thread = await Conversations.findById(req.params.id).select('userId').lean()
      if (thread) await audit('Read an inbox message', thread.userId)
    }
    res.sendStatus(204)
  })
  router.post('/:id/replies', ...(admin ? [] : [protect]), async (req, res) => {
    const { body } = reply.parse(req.body)
    const where = { ...scope(req.owner?._id), _id: id.parse(req.params.id) }
    // Keep each document within MongoDB limits even with multi-byte text.
    const thread = await Conversations.findOneAndUpdate(
      { ...where, allowReplies: true, count: { $lt: 500 } },
      {
        $push: { messages: { from: side, body, at: new Date() } },
        $inc: { count: 1 },
        $set: { adminUnread: !admin, userUnread: admin },
      },
      { returnDocument: 'after' },
    )
      .select('userId count')
      .lean()
    if (!thread) {
      const current = await Conversations.findOne(where).select('allowReplies').lean()
      check(current)
      check(current.allowReplies, 403, 'Replies are disabled for this notification.')
      return check(false, 409, 'This conversation is full. Start a new one.')
    }
    if (admin) await audit('Replied to a message', thread.userId)
    ok(res, { count: thread.count }, 201)
  })
  return router
}
