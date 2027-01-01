import { Schema, model, Types } from 'mongoose'
import type { Prefs, ItemDraft, Asset, Category, LockMethod } from '@aurel/shared'
export const newId = () => new Types.ObjectId().toHexString()
const key = { type: String, default: newId }
const owner = { type: String, required: true, ref: 'AurelUser' }
const opts = { timestamps: true, versionKey: false, minimize: false } as const
type RecordBase = { _id: string; createdAt: Date; updatedAt: Date }
type Owned = RecordBase & { userId: string }
export type Account = RecordBase & {
  email: string
  name: string
  passwordHash: string
  recoveryHash: string
  adminOnly?: boolean
  temporaryPassword?: boolean
  lockHash?: string
  lockMethod?: LockMethod
  sharedLocation?: { latitude: number; longitude: number; sharedAt: Date }
  bannedAt?: Date
  deletingAt?: Date
  lastSeenAt?: Date
  shareNetwork?: boolean
  shareDevice?: boolean
  networkLocation?: { country: string; region?: string; city?: string; at: Date }
  lastDevice?: {
    browser: string
    os: string
    type: string
    at: Date
    browserVersion?: string
    scheme?: 'dark' | 'light'
    platform?: string
    model?: string
    osVersion?: string
    language?: string
    zone?: string
    display?: string
    app?: string
    touch?: boolean
  }
  preferences: Prefs
  version: number
}
const device = new Schema(
  {
    browser: String,
    os: String,
    type: String,
    at: Date,
    browserVersion: String,
    scheme: String,
    platform: String,
    model: String,
    osVersion: String,
    language: String,
    zone: String,
    display: String,
    app: String,
    touch: Boolean,
  },
  { _id: false },
)
const user = new Schema<Account>(
  {
    _id: key,
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    passwordHash: { type: String, required: true },
    recoveryHash: { type: String, required: true },
    adminOnly: Boolean,
    temporaryPassword: Boolean,
    lastDevice: device,
    bannedAt: Date,
    deletingAt: Date,
    lastSeenAt: Date,
    shareNetwork: Boolean,
    shareDevice: Boolean,
    networkLocation: new Schema(
      { country: String, region: String, city: String, at: Date },
      { _id: false },
    ),
    sharedLocation: new Schema({ latitude: Number, longitude: Number, sharedAt: Date }, { _id: false }),
    lockHash: String,
    lockMethod: { type: String, enum: ['pin', 'phrase', 'pattern'] },
    preferences: { type: Schema.Types.Mixed, required: true },
    version: { type: Number, default: 1 },
  },
  opts,
)
export const Users = model('AurelUser', user)
const session = new Schema(
  {
    _id: key,
    userId: owner,
    expires: { type: Date, required: true },
    device,
    lastSeenAt: Date,
    version: Number,
    grantHash: String,
    reloadHash: String,
    // Each independently unlocked tab rotates its own one-use reload ticket.
    tabs: [{ _id: false, grantHash: String, reloadHash: String }],
  },
  opts,
)
session.index({ expires: 1 }, { expireAfterSeconds: 0 })
session.index({ userId: 1 })
session.index({ lastSeenAt: -1, userId: 1 })
export const Sessions = model('AurelSession', session)
export type Cat = Owned & Omit<Category, 'id' | 'completed' | 'total'> & { normalized: string }
const category = new Schema<Cat>(
  {
    _id: key,
    userId: owner,
    name: { type: String, required: true },
    normalized: { type: String, required: true },
    description: String,
    icon: String,
    cover: String,
    color: String,
    isDefault: Boolean,
  },
  opts,
)
category.index({ userId: 1, normalized: 1 }, { unique: true })
export const Categories = model('AurelCategory', category)
const item = new Schema<Owned & ItemDraft & { position?: number }>(
  {
    _id: key,
    position: Number,
    userId: owner,
    title: { type: String, required: true, maxlength: 180 },
    categoryId: { type: String, ref: 'AurelCategory', required: true },
    description: String,
    notes: String,
    status: { type: String, required: true },
    priority: String,
    location: String,
    tags: [String],
    targetDate: String,
    completedAt: String,
    estimatedBudget: { type: Number, default: null, min: 0 },
    currency: String,
    cover: Number,
    coverImage: String,
    media: [String],
    starred: Boolean,
    referenceLinks: [
      { _id: false, title: String, description: String, type: { type: String }, url: String },
    ],
    fields: [{ _id: false, name: String, value: String }],
  },
  opts,
)
for (const index of [
  'position',
  'createdAt',
  'updatedAt',
  'categoryId',
  'status',
  'priority',
  'tags',
  'targetDate',
  'starred',
  'completedAt',
  'media',
  'coverImage',
])
  item.index({ userId: 1, [index]: -1 })
export const Items = model('AurelItem', item)
export type Stored = Owned &
  Omit<Asset, 'id'> & {
    syncVersion?: string
    key: string
    provider: 'local' | 'cloudinary'
    format: string
    resource: string
  }
const asset = new Schema<Stored>(
  {
    _id: key,
    userId: owner,
    kind: { type: String, enum: ['image', 'video', 'font', 'audio'] },
    name: String,
    key: String,
    syncVersion: String,
    provider: String,
    format: String,
    resource: String,
    size: Number,
    mime: String,
  },
  opts,
)
asset.index({ userId: 1, createdAt: -1 })
export const Assets = model('AurelMedia', asset)
export function dto<T extends Owned>({ _id, userId, ...data }: T) {
  return { ...data, id: _id }
}
export function assetDto(a: Stored) {
  return {
    id: a._id,
    name: a.name,
    kind: a.kind,
    mime: a.mime,
    size: a.size,
    url: '/api/media/' + a._id,
    createdAt: a.createdAt,
  }
}
export function publicUser(u: Account) {
  return {
    id: u._id,
    name: u.name,
    email: u.email,
    preferences: u.preferences,
    lockMethod: u.lockMethod,
    sharedLocation: u.sharedLocation,
    shareNetwork: u.shareNetwork !== false,
    shareDevice: u.shareDevice !== false,
  }
}
