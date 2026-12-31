import { z } from 'zod'
import { id, label, email, password, itemSchema } from '@aurel/shared'
export const login = z.object({ email, password: z.string().min(1).max(256) })
export const recovery = z.object({ email, password, code: z.string().trim().min(1).max(128) })
export const profile = z.strictObject({ name: label })
export const current = z.object({ currentPassword: z.string().min(1).max(256) })
export const renew = z
  .strictObject({ password, confirmPassword: z.string().max(256) })
  .refine((data) => data.password === data.confirmPassword, { message: 'Passwords do not match.' })
export const query = z.object({
  pending: z.enum(['true', '']).optional(),
  category: z.union([id, z.literal('')]).optional(),
  tag: z.string().max(80).optional(),
  status: z.string().max(80).optional(),
  priority: z.string().max(80).optional(),
  starred: z.enum(['true', 'false', '']).optional(),
  q: z.string().max(300).optional(),
  sort: z.string().max(40).optional(),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(24),
})
export const patch = itemSchema.partial().strict()
export const defaultsForDate = (d = new Date()) => d.toISOString().slice(0, 10)
