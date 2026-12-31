import jwt from 'jsonwebtoken'
import { preferencesSchema } from '@aurel/shared'
import type { Request, Response, NextFunction } from 'express'
import { Users, Sessions, publicUser, type Account } from '../models'
import { settings, production } from '../config'
import { check, ok } from './http'
declare global {
  namespace Express {
    interface Request {
      owner: Account
      sessionId: string
    }
  }
}
const duration = 12 * 3600
const cookie = { httpOnly: true, sameSite: 'strict' as const, secure: production, path: '/api' }
export async function issue(req: Request, res: Response, user: Account, code?: string, status = 200) {
  const s = await Sessions.create({
    userId: user._id,
    version: user.version,
    expires: new Date(Date.now() + duration * 1000),
  })
  const token = jwt.sign({ sid: s._id }, settings.JWT_SECRET, {
    subject: user._id,
    algorithm: 'HS256',
    issuer: 'aurel',
    expiresIn: duration,
  })
  const mobile = req.get('X-Aurel') === 'mobile'
  if (!mobile) res.cookie('aurel', token, { ...cookie, maxAge: duration * 1000 })
  ok(res, { user: publicUser(user), recoveryCode: code, token: mobile ? token : undefined }, status)
}
export function clear(res: Response) {
  res.clearCookie('aurel', cookie)
}
export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const bearer = req.get('authorization')?.match(/^Bearer (.+)$/i)?.[1]
  const raw = bearer || req.headers.cookie?.match(/(?:^|;\s*)aurel=([^;]+)/)?.[1]
  let token: jwt.JwtPayload | undefined
  if (raw) {
    try {
      token = jwt.verify(raw, settings.JWT_SECRET, {
        issuer: 'aurel',
        algorithms: ['HS256'],
      }) as jwt.JwtPayload
    } catch {
      /* expired */
    }
  }
  if (token?.sub && typeof token.sid === 'string') {
    const session = await Sessions.findOne({
      _id: token.sid,
      userId: token.sub,
      expires: { $gt: new Date() },
    }).lean()
    if (session) {
      const user = await Users.findOne({ _id: token.sub, version: session.version }).lean()
      if (user) {
        req.owner = { ...user, preferences: preferencesSchema.parse(user.preferences) }
        req.sessionId = token.sid
        return next()
      }
    }
  }
  if (req.path === '/auth/me' && req.method === 'GET') {
    clear(res)
    return ok(res, null)
  }
  check(null, 401, 'Sign in again to continue.')
}
