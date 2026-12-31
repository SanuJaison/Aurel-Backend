import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from 'dotenv'
import { z } from 'zod'
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const test = process.env.NODE_ENV === 'test'
if (!test) config({ path: resolve(root, '.env'), quiet: true })
export const settings = z
  .object({
    MONGODB_URI: z.string().default(''),
    JWT_SECRET: z.string().min(32),
    MEDIA_STORAGE: z.enum(['local', 'cloudinary']).default('local'),
    CLOUDINARY_CLOUD_NAME: z.string().optional(),
    CLOUDINARY_API_KEY: z.string().optional(),
    CLOUDINARY_API_SECRET: z.string().optional(),
    STORAGE_DIR: z.string().default(resolve(root, '.aurel/uploads')),
    PORT: z.coerce.number().int().positive().default(4100),
    WEB_ORIGIN: z.string().default(''),
    NODE_ENV: z.string().default('development'),
  })
  .parse(process.env)
if (
  settings.MEDIA_STORAGE === 'cloudinary' &&
  !(settings.CLOUDINARY_CLOUD_NAME && settings.CLOUDINARY_API_KEY && settings.CLOUDINARY_API_SECRET)
)
  throw Error('Missing Cloudinary settings.')
export const production = settings.NODE_ENV === 'production'
export const mediaRoot = resolve(root, settings.STORAGE_DIR)
