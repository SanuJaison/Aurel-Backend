import type { z } from 'zod'
import { today } from '@aurel/shared'
import { Items, dto } from '../models'
import type { query } from '../validators'

export function upcoming(userId: string, days: number) {
  const start = today(),
    end = new Date(start + 'T00:00:00Z')
  end.setUTCDate(end.getUTCDate() + days)
  return {
    userId,
    status: { $ne: 'Completed' },
    targetDate: { $gte: start, $lte: end.toISOString().slice(0, 10) },
  }
}
export async function stats(userId: string, days: number) {
  const base = { userId }
  const { targetDate } = upcoming(userId, days)
  // Derive related counts in a single pass over this user's list.
  const [counts, high, tags] = await Promise.all([
    Items.aggregate<{
      total: number
      finished: number
      active: number
      stars: number
      due: number
      statuses: string[]
      priorities: string[]
    }>([
      { $match: base },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          finished: { $sum: { $cond: [{ $eq: ['$status', 'Completed'] }, 1, 0] } },
          active: { $sum: { $cond: [{ $eq: ['$status', 'In progress'] }, 1, 0] } },
          stars: { $sum: { $cond: [{ $eq: ['$starred', true] }, 1, 0] } },
          due: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $ne: ['$status', 'Completed'] },
                    { $gte: ['$targetDate', targetDate.$gte] },
                    { $lte: ['$targetDate', targetDate.$lte] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          statuses: { $addToSet: '$status' },
          priorities: { $addToSet: '$priority' },
        },
      },
    ]),
    Items.find({ ...base, status: { $ne: 'Completed' }, priority: { $in: ['High', 'Must do'] } })
      .sort({ updatedAt: -1 })
      .limit(6)
      .lean(),
    Items.distinct('tags', base),
  ])
  const {
    total = 0,
    finished = 0,
    active = 0,
    stars = 0,
    due = 0,
    statuses = [],
    priorities = [],
  } = counts[0] || {}
  statuses.sort()
  priorities.sort()
  return {
    total,
    finished,
    active,
    pending: total - finished - active,
    stars,
    high: high.map(dto),
    due,
    tags,
    statuses,
    priorities,
  }
}

export async function fetchItems(userId: string, q: z.infer<typeof query>) {
  const search = q.q?.trim()
  const regex = search ? new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : undefined
  const base = {
    userId,
    ...(q.pending === 'true' ? { status: { $nin: ['In progress', 'Completed'] } } : {}),
    ...(q.category ? { categoryId: q.category } : {}),
    ...(q.tag ? { tags: q.tag } : {}),
    ...(q.priority ? { priority: q.priority } : {}),
    ...(q.starred ? { starred: q.starred === 'true' } : {}),
    ...(regex
      ? {
          $or: ['title', 'tags', 'location', 'notes', 'description', 'referenceLinks.title'].map(
            (field) => ({ [field]: regex }),
          ),
        }
      : {}),
  }
  const match = { ...base, ...(q.status ? { status: q.status } : {}) }
  const sorts: Record<string, Record<string, 1 | -1>> = {
    'Custom order': { position: -1, createdAt: -1 },
    'Recently updated': { updatedAt: -1 },
    'Oldest first': { createdAt: 1 },
    Alphabetical: { title: 1 },
    'Target date': { targetDate: 1 },
    'Recently completed': { completedAt: -1 },
  }
  const order = Object.hasOwn(sorts, q.sort || '') ? sorts[q.sort!] : { createdAt: -1 as const }
  const [groups, rows] = await Promise.all([
    Items.aggregate([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Items.find(match)
      .collation({ locale: 'en', strength: 2 })
      .sort({ ...order, _id: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean(),
  ])
  const counts: Record<string, number> = Object.create(null)
  counts[''] = 0
  for (const group of groups) {
    counts[group._id] = group.n
    counts[''] += group.n
  }
  const total = counts[q.status || ''] || 0
  return { items: rows.map(dto), total, counts, more: q.page * q.limit < total }
}
