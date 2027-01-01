import { Assets, Categories } from '../models'
import { check } from '../middleware/http'
import type { ItemDraft, Prefs } from '@aurel/shared'
export const iconId = (v: string) => (v?.startsWith('asset:') ? v.slice(6) : '')
export async function requireAssets(userId: string, ids: string[], kind?: 'font' | 'image' | 'audio') {
  const list = [...new Set(ids.filter(Boolean))]
  if (!list.length) return
  const count = await Assets.countDocuments({
    _id: { $in: list },
    userId,
    kind: kind || { $in: ['image', 'video'] },
  })
  check(count === list.length, 400, 'Choose a file from your own library.')
}
export async function verifyItem(userId: string, item: ItemDraft) {
  check(await Categories.exists({ userId, _id: item.categoryId }), 400, 'Choose a valid category.')
  await requireAssets(userId, [item.coverImage], 'image')
  await requireAssets(userId, item.media)
}
export async function verifyPrefs(userId: string, p: Prefs) {
  await Promise.all([
    requireAssets(
      userId,
      [p.logo, p.wallpaper, p.avatar, ...Object.values(p.icons).map(iconId)],
      'image',
    ),
    requireAssets(userId, Object.values(p.fonts).map(iconId), 'font'),
    requireAssets(userId, [p.feedback.clip], 'audio'),
    p.categories.length
      ? Categories.countDocuments({ userId, _id: { $in: p.categories } }).then((count) =>
          check(count === p.categories.length, 400, 'Refresh your category order and try again.'),
        )
      : undefined,
  ])
}
