import jwt from 'jsonwebtoken'
import { createHash, randomBytes } from 'node:crypto'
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
      unlocked: boolean
    }
  }
}
const duration = 12 * 3600
const cookie = { httpOnly: true, sameSite: 'strict' as const, secure: production, path: '/api' }
export const lockedState = (user: Account) => ({ locked: true, method: user.lockMethod ?? null })
export const newGrant = () => randomBytes(32).toString('base64url')
export const digest = (grant: string) => createHash('sha256').update(grant).digest('hex')
export function grantedBy(grant: string) {
  const hash = digest(grant)
  return { $or: [{ grantHash: hash }, { 'tabs.grantHash': hash }] }
}
// Store coarse device labels, not the raw user agent, IP address or a fingerprint.
export function deviceOf(req: Request) {
  const ua = req.get('User-Agent') || ''
  const os = /iPhone|iPad|iPod/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Windows/.test(ua)
        ? 'Windows'
        : /CrOS/.test(ua)
          ? 'ChromeOS'
          : /Macintosh/.test(ua)
            ? 'macOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : 'Unknown'
  const browser = /Edg/.test(ua)
    ? 'Edge'
    : /OPR/.test(ua)
      ? 'Opera'
      : /Firefox|FxiOS/.test(ua)
        ? 'Firefox'
        : /Chrome|CriOS/.test(ua)
          ? 'Chrome'
          : /Safari/.test(ua)
            ? 'Safari'
            : 'Unknown'
  const type =
    /iPad|Tablet/.test(ua) || (os === 'Android' && !/Mobile/.test(ua))
      ? 'Tablet'
      : /Mobile|iPhone/.test(ua)
        ? 'Phone'
        : os === 'Unknown'
          ? 'Unknown'
          : 'Desktop'
  const browserVersion =
    ua.match(/(?:Edg\w*|OPR|Firefox|FxiOS|CriOS)\/([\d.]+)/)?.[1] ||
    ua.match(/(?:Chrome|Version)\/([\d.]+)/)?.[1]
  return { type, os, browser, browserVersion: browserVersion?.slice(0, 24), at: new Date() }
}
export async function issue(
  req: Request,
  res: Response,
  user: Account,
  code?: string,
  status = 200,
  unlocked = false,
) {
  check(!user.bannedAt && !user.deletingAt, 403, 'This account is suspended.')
  const grant = unlocked && user.lockHash ? newGrant() : undefined
  const reload = grant && req.get('X-Aurel') === 'web' ? newGrant() : undefined
  const device = deviceOf(req)
  await Users.updateOne({ _id: user._id }, { $set: { lastDevice: device } })
  const s = await Sessions.create({
    device,
    userId: user._id,
    version: user.version,
    grantHash: grant ? digest(grant) : undefined,
    reloadHash: reload ? digest(reload) : undefined,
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
  ok(
    res,
    {
      user: grant ? publicUser(user) : lockedState(user),
      grant,
      reload,
      recoveryCode: code,
      token: mobile ? token : undefined,
    },
    status,
  )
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
    const [session, user] = await Promise.all([
      Sessions.findOne({
        _id: token.sid,
        userId: token.sub,
        expires: { $gt: new Date() },
      })
        .select('version grantHash tabs.grantHash')
        .lean(),
      Users.findOne({
        _id: token.sub,
        adminOnly: { $ne: true },
        bannedAt: null,
        deletingAt: null,
      }).lean(),
    ])
    if (user && session && user.version === session.version) {
      req.owner = { ...user, preferences: preferencesSchema.parse(user.preferences) }
      req.sessionId = token.sid
      const grant = req.get('X-Aurel-Unlock')
      const hash = grant && digest(grant)
      req.unlocked = Boolean(
        user.lockHash &&
        hash &&
        (session.grantHash === hash || session.tabs?.some((tab) => tab.grantHash === hash)),
      )
      return next()
    }
  }
  if (req.path === '/auth/me' && req.method === 'GET') {
    clear(res)
    return ok(res, null)
  }
  check(null, 401, 'Sign in again to continue.')
}

export function requireUnlock(req: Request, res: Response, next: NextFunction) {
  if (req.unlocked) return next()
  res.status(423).json({
    error: { code: 423, message: 'Unlock your space to continue.' },
    data: lockedState(req.owner),
  })
}
