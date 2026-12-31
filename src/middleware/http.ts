import type { Request, Response, NextFunction } from 'express'
import { ZodError } from 'zod'
import { MulterError } from 'multer'
export class HttpError extends Error {
  constructor(
    public status: number,
    msg: string,
  ) {
    super(msg)
  }
}
export function check<T>(value: T, status = 404, msg = 'Not found'): asserts value is NonNullable<T> {
  if (!value) throw new HttpError(status, msg)
}
export function ok(res: Response, data: unknown, status = 200) {
  res.status(status).json({ data })
}
export function handleError(err: unknown, _req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(err)
  let status = 500,
    message = 'Unable to complete the request.'
  if (err instanceof HttpError) {
    status = err.status
    message = err.message
  } else if (err instanceof ZodError) {
    status = 400
    message = err.issues
      .slice(0, 3)
      .map((i) => i.path.join(' ') + ' ' + i.message)
      .join(' · ')
      .trim()
  } else if (err instanceof MulterError) {
    status = 413
    message = 'Unsupported upload or file too large. Maximum 100 MB per file.'
  } else if ((err as { code?: number })?.code === 11000) {
    status = 409
    message = 'An account or category with that name already exists.'
  } else if ((err as { status?: number })?.status === 413) {
    status = 413
    message = 'Input too large.'
  } else if (err instanceof SyntaxError) {
    status = 400
    message = 'Invalid input.'
  } else console.error('Request failed', err instanceof Error ? err.name : 'Unknown')
  res.status(status).json({ error: { code: status, message } })
}
