import { z } from 'zod'

export const statuses = ['Not started', 'Planned', 'In progress', 'Completed', 'On hold']
export const priorities = ['Low', 'Medium', 'High', 'Must do']
export const links = ['Website', 'Map', 'Video', 'Social', 'Booking', 'Article']
export const sorts = [
  'Newest first',
  'Recently updated',
  'Oldest first',
  'Alphabetical',
  'Target date',
  'Recently completed',
  'Custom order',
] as const
export const routes = {
  dashboard: 'Dashboard',
  items: 'My bucket list',
  starred: 'Starred',
  completed: 'Completed',
  gallery: 'Gallery',
  categories: 'Categories',
  customize: 'Customize',
  settings: 'Settings',
}
export const widgets = [
  'Progress',
  'Coming up',
  'High priority',
  'Recently added',
  'Recently updated',
  'Categories',
]
export const keys = [
  'background',
  'surface',
  'card',
  'border',
  'text',
  'muted',
  'secondary',
  'primary',
  'on-primary',
  'accent',
  'active',
  'icon',
  'progress',
]
export const defaults = [
  ['Movies to Watch', 'Film', '#eb94b6'],
  ['TV Series to Watch', 'Tv', '#86b6ff'],
  ['Anime to Watch', 'Sparkles', '#d0a1ff'],
  ['Places to Visit', 'Plane', '#88cadd'],
  ['Places to Stay', 'BedDouble', '#a9b7ff'],
  ['Things to Do', 'ListChecks', '#a2c8ff'],
  ['Food to Try', 'Utensils', '#f1a882'],
  ['Dreams and Life Goals', 'Target', '#eed286'],
  ['Personal Experiences', 'Music2', '#b59ded'],
  ['Adventures', 'Mountain', '#9bd9b7'],
  ['Other', 'Folder', '#b4b4b4'],
]
export const id = z.string().regex(/^[a-f0-9]{24}$/)
const maybeId = z.union([id, z.literal('')])
export const label = z.string().trim().min(1).max(80)
const text = z.string().trim().max(8000)
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const safeKey = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,45}$/i)
  .refine((v) => !['constructor', 'prototype', '__proto__'].includes(v))
const dict = <T extends z.ZodType>(value: T) => z.record(safeKey, value)
const list = z
  .array(label)
  .max(200)
  .refine((a) => new Set(a).size === a.length)
const asset = z.string().trim().max(100)
export const email = z.string().trim().toLowerCase().email().max(254)
export const password = z
  .string()
  .min(10, 'Use at least 10 characters')
  .refine((v) => new TextEncoder().encode(v).length <= 72, 'Use at most 72 bytes')
export const registration = z.object({ name: label, email, password })
export const lockMethod = z.enum(['pin', 'phrase', 'pattern'])
export type LockMethod = z.infer<typeof lockMethod>
export type Locked = { locked: true; method: LockMethod | null }
export const lockSetup = z
  .object({
    method: lockMethod,
    secret: z.string().min(1).max(72),
    confirm: z.string().max(72),
  })
  .superRefine(({ method, secret, confirm }, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
    if (method === 'pin' && !/^\d{6,12}$/.test(secret)) issue('Use 6 to 12 digits.')
    if (
      method === 'phrase' &&
      (secret.trim().length < 6 || new TextEncoder().encode(secret).length > 72)
    )
      issue('Use at least 6 characters and at most 72 bytes.')
    if (method === 'pattern' && (!/^[1-9]{5,9}$/.test(secret) || new Set(secret).size !== secret.length))
      issue('Connect at least 5 different dots.')
    if (secret !== confirm) issue('The two entries don’t match.')
  })
export const coverPhotos = [
  'cinema',
  'television',
  'tokyo',
  'travel',
  'stay',
  'craft',
  'dining',
  'goals',
  'concert',
  'summit',
  'misc',
  'forest',
  'anime',
] as const
// Item covers are stored by index. Keep the old Tokyo slot for saved items.
export const defaultCover = (index: number) => (index === 2 ? 'anime' : coverPhotos[index])
export const categorySchema = z.object({
  name: label,
  description: text,
  icon: asset,
  color,
  cover: z
    .union([z.enum(coverPhotos), z.literal('none'), z.string().regex(/^asset:[a-f0-9]{24}$/)])
    .optional(),
})
export const mediaSchema = z.object({
  name: label.or(z.string().min(1).max(255)),
  kind: z.enum(['image', 'video', 'font', 'audio']),
  mime: z.string(),
  size: z.number(),
  id,
})
export const feedbackSchema = z.object({
  alerts: z.boolean().default(true),
  position: z
    .enum(['Top right', 'Top center', 'Bottom right', 'Bottom center', 'Bottom left', 'Top left'])
    .default('Bottom center'),
  style: z.enum(['Glass', 'Solid', 'Outline']).default('Glass'),
  duration: z.number().int().min(2).max(12).default(4),
  sound: z.boolean().default(true),
  volume: z.number().int().min(0).max(100).default(28),
  tone: z.enum(['Glass', 'Drop', 'Click', 'Chime', 'Custom']).default('Glass'),
  clip: maybeId.default(''),
  soundEvents: z
    .array(z.enum(['success', 'info', 'warning', 'error']))
    .default(['success', 'warning', 'error']),
  confirmDesign: z.boolean().default(true),
  confirmOrder: z.boolean().default(false),
  confirmStatus: z.boolean().default(false),
  confirmStar: z.boolean().default(false),
  confirmStyle: z.enum(['Standard', 'Compact']).default('Standard'),
  loading: z.enum(['Orbit', 'Ripple', 'Float', 'Still']).default('Orbit'),
  offline: z.enum(['Orbit', 'Ripple', 'Float', 'Still']).default('Ripple'),
  missing: z.enum(['Orbit', 'Ripple', 'Float', 'Still']).default('Float'),
  speed: z.number().min(50).max(180).default(100),
})
export type Feedback = z.infer<typeof feedbackSchema>
export const designStyles = [
  'Glass',
  'Classic',
  'Liquid',
  'Neumorphic',
  'Clay',
  'Flat',
  'Outline',
  'Brutalist',
] as const
export type DesignStyle = (typeof designStyles)[number]
export const designParts = {
  background: 'Background',
  navigation: 'Navigation',
  cards: 'Cards & panels',
  buttons: 'Buttons',
  inputs: 'Fields & dropdowns',
  tabs: 'Tabs & switches',
  dialogs: 'Dialogs & menus',
} as const
export type DesignPart = keyof typeof designParts
export const partKeys = Object.keys(designParts) as DesignPart[]
const designStyle = z.enum(designStyles)
export const preferencesSchema = z.object({
  design: designStyle.default('Glass'),
  parts: z.partialRecord(z.enum(partKeys), designStyle).default({}),
  feedback: feedbackSchema.prefault({}),
  mode: z.enum(['dark', 'light', 'system']).default('system'),
  dark: dict(color).default({}),
  light: dict(color).default({}),
  palettes: z
    .array(z.object({ name: label, colors: dict(color) }))
    .max(100)
    .default([]),
  name: z.string().trim().max(40).default(''),
  logo: maybeId.default(''),
  avatar: maybeId.default(''),
  wallpaper: maybeId.default(''),
  glassBlur: z.number().int().min(0).max(48).default(30),
  glassOpacity: z.number().int().min(0).max(100).default(34),
  backdropOpacity: z.number().int().min(0).max(100).default(82),
  fonts: dict(asset).default({}),
  labels: dict(label).default({}),
  icons: dict(asset).default({}),
  nav: list.default([]),
  widgets: list.default([]),
  hidden: list.default([]),
  categories: z.array(id).max(2000).default([]),
  statuses: list.default([]),
  priorities: list.default([]),
  linkTypes: list.default([]),
  currency: label.default('USD'),
  radius: z.number().int().min(0).max(38).default(16),
  buttonRadius: z.number().int().min(0).max(40).default(11),
  scale: z.number().min(85).max(130).default(100),
  gap: z.number().min(8).max(40).default(20),
  columns: z.number().int().min(0).max(6).default(0),
  opacity: z.number().min(0).max(100).default(20),
  motion: z.enum(['System', 'Reduced', 'Full']).default('System'),
  smooth: z.boolean().default(true),
  sort: z.enum(sorts).default('Newest first'),
  layout: z.enum(['Grid', 'List']).default('Grid'),
  home: z.enum(['dashboard', 'items', 'gallery', 'starred', 'completed', 'categories']).default('items'),
  reminders: z.boolean().default(true),
  days: z.number().int().min(0).max(365).default(7),
  cards: z.enum(['Photo', 'Framed', 'Compact']).default('Photo'),
  showMeta: z.boolean().default(true),
  showProgress: z.boolean().default(true),
  timeFormat: z.enum(['Medium', 'Short', 'Long']).default('Medium'),
})
export const emptyPrefs = () => preferencesSchema.parse({})
export const linkSchema = z.object({
  title: z.string().trim().max(160),
  description: text,
  type: label,
  url: z
    .string()
    .trim()
    .url()
    .max(2048)
    .refine((v) => /^https?:\/\//i.test(v), 'Enter a web address starting with https://'),
})
export const itemSchema = z.object({
  title: z.string().trim().min(1, 'Enter a title').max(180),
  categoryId: id,
  description: text,
  notes: text,
  location: z.string().trim().max(180),
  tags: z.array(label).max(100),
  status: label,
  priority: label,
  starred: z.boolean(),
  targetDate: z.union([z.iso.date(), z.literal('')]),
  completedAt: z.union([z.iso.date(), z.literal('')]),
  estimatedBudget: z.number().nonnegative().max(1e15).nullable(),
  currency: label,
  media: z.array(id).max(200),
  coverImage: maybeId,
  cover: z
    .number()
    .int()
    .min(-2)
    .max(7 + coverPhotos.length),
  referenceLinks: z.array(linkSchema).max(100),
  fields: z.array(z.object({ name: label, value: text })).max(100),
})
export type Asset = z.infer<typeof mediaSchema>
export type Prefs = z.infer<typeof preferencesSchema>
export type ItemDraft = z.infer<typeof itemSchema>
export type Item = ItemDraft & { id: string; createdAt: string; updatedAt: string }
export type Category = z.infer<typeof categorySchema> & {
  id: string
  total: number
  completed: number
  isDefault: boolean
}
export type User = {
  shareNetwork?: boolean
  shareDevice?: boolean
  id: string
  name: string
  email: string
  preferences: Prefs
  lockMethod: LockMethod
  sharedLocation?: { latitude: number; longitude: number; sharedAt: string }
}
export type Summary = {
  total: number
  finished: number
  active: number
  pending: number
  stars: number
  tags: string[]
  statuses: string[]
  priorities: string[]
  high: Item[]
  due: number
}
export type Page<T> = { items: T[]; total: number; more: boolean; counts: Record<string, number> }
export const today = () => {
  const d = new Date()
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}
export const percent = (done: number, total: number) => Math.round((100 * done) / (total || 1))
