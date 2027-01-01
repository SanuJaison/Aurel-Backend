import { resolve, dirname, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from 'dotenv'
import { z } from 'zod'
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const test = process.env.NODE_ENV === 'test'
if (!test) config({ path: resolve(root, '.env'), quiet: true })
const schema = z.object({
  MONGODB_URI: z.string().trim().default(''),
  JWT_SECRET: z.string().min(32),
  MEDIA_STORAGE: z.enum(['local', 'cloudinary']).optional(),
  CLOUDINARY_CLOUD_NAME: z.string().trim().optional(),
  CLOUDINARY_API_KEY: z.string().trim().optional(),
  CLOUDINARY_API_SECRET: z.string().trim().optional(),
  STORAGE_DIR: z.string().trim().default(''),
  PORT: z.coerce.number().int().min(1).max(65535).default(4100),
  ADMIN_USER_ID: z
    .string()
    .trim()
    .regex(/^(?:[a-f0-9]{24})?$/)
    .default(''),
  ADMIN_ORIGIN: z.string().trim().default(''),
  WEB_ORIGIN: z.string().trim().default(''),
  NODE_ENV: z.string().default('development'),
  RENDER: z.string().optional(),
})

export function readSettings(env: NodeJS.ProcessEnv) {
  const config = schema.parse(env)
  const onRender = config.RENDER === 'true'
  const production = onRender || config.NODE_ENV === 'production'
  if (production && !config.MONGODB_URI) throw Error('Set MONGODB_URI in production.')
  if (onRender && config.STORAGE_DIR && !isAbsolute(config.STORAGE_DIR))
    throw Error('STORAGE_DIR must be an absolute disk mount path on Render.')
  if (config.WEB_ORIGIN) {
    const url = new URL(config.WEB_ORIGIN)
    if (!['https:', 'http:'].includes(url.protocol) || url.href !== url.origin + '/')
      throw Error('WEB_ORIGIN must contain only the frontend origin.')
    config.WEB_ORIGIN = url.origin
  }
  if (config.ADMIN_ORIGIN) {
    const url = new URL(config.ADMIN_ORIGIN)
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.href !== url.origin + '/' ||
      (production && url.protocol !== 'https:') ||
      url.origin === config.WEB_ORIGIN
    )
      throw Error('ADMIN_ORIGIN must be a separate admin site origin, using HTTPS in production.')
    config.ADMIN_ORIGIN = url.origin
  }
  const credentials = [
    config.CLOUDINARY_CLOUD_NAME,
    config.CLOUDINARY_API_KEY,
    config.CLOUDINARY_API_SECRET,
  ]
  const cloudinaryReady = credentials.every(Boolean)
  // A partial configuration should never silently send new uploads to disk.
  if (!cloudinaryReady && (credentials.some(Boolean) || config.MEDIA_STORAGE === 'cloudinary'))
    throw Error('Missing Cloudinary settings. Set the cloud name, API key and API secret together.')
  const provider: 'cloudinary' | 'local' =
    config.MEDIA_STORAGE ?? (cloudinaryReady ? 'cloudinary' : 'local')
  return {
    ...config,
    MEDIA_STORAGE: provider,
    production,
    onRender,
    host: onRender ? '0.0.0.0' : '127.0.0.1',
    localStorageReady: !onRender || Boolean(config.STORAGE_DIR),
    cloudinaryReady,
  }
}
export const settings = readSettings(process.env)
export const { production } = settings
export const mediaRoot = resolve(root, settings.STORAGE_DIR || '.aurel/uploads')
