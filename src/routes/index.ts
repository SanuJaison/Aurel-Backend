import { Router } from 'express'
import { entry, account, session } from '../controllers/account'
import { inbox } from '../controllers/inbox'
import { presence } from '../controllers/presence'
import { media } from '../controllers/media'
import { sync } from '../controllers/sync'
import { journal } from '../controllers/journal'
import { authenticate, requireUnlock } from '../middleware/auth'
export const api = Router()
api.use(entry)
api.use(authenticate)
api.use(session)
api.use(requireUnlock)
api.use('/sync', sync)
api.use('/inbox', inbox('user'))
api.use(account, presence, journal, media)
