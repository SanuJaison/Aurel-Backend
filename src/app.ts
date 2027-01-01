import express from 'express'
import { fileURLToPath } from 'node:url'
import helmet from 'helmet'
import cors from 'cors'
import { rateLimit } from 'express-rate-limit'
import { settings, production } from './config'
import { admin } from './controllers/admin'
import { api } from './routes'
import { handleError, HttpError } from './middleware/http'
const statusPage = fileURLToPath(new URL('./status.html', import.meta.url))

export function makeApp() {
  const app = express()
  if (settings.onRender) app.set('trust proxy', 1)
  const allowed = (origin: string) =>
    origin === settings.WEB_ORIGIN ||
    (!production && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
  app.disable('x-powered-by')
  app.use(helmet({ strictTransportSecurity: production ? undefined : false }))
  app.use('/api/admin', express.json({ limit: '32kb' }), admin)
  app.use(cors({ origin: (origin, done) => done(null, !origin || allowed(origin)), credentials: true }))
  app.get('/', (req, res) => {
    res.vary('Accept').set('Cache-Control', 'no-store')
    if (req.accepts('json', 'html') === 'html') return res.sendFile(statusPage)
    res.json({ data: { service: 'Aurel API', ready: true, health: '/api/health' } })
  })
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin')
    if (origin && !allowed(origin)) throw new HttpError(403, 'Origin not allowed.')
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      !['web', 'mobile'].includes(req.get('X-Aurel') || '')
    )
      throw new HttpError(403, 'Missing client header.')
    res.set('Cache-Control', 'private, no-store')
    next()
  })
  app.use(
    '/api',
    express.json({ limit: '1mb' }),
    rateLimit({
      windowMs: 60000,
      limit: 1200,
      legacyHeaders: false,
      standardHeaders: true,
      skip: (req) => req.method === 'GET' && req.path.startsWith('/media/'),
    }),
  )
  // Vercel and the local Vite server handle this at the frontend. A direct
  // API request must never be assigned the backend server's location.
  app.get('/api/network', (_req, res) => res.json(null))
  app.get('/api/health', (_req, res) => res.set('X-Aurel-Sync', '1').json({ data: { ready: true } }))
  app.use('/api', api)
  app.use((_req, _res, next) => next(new HttpError(404, 'Endpoint not found')))
  app.use(handleError)
  return app
}
