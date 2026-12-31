import { Router } from 'express'
import { entry, account } from '../controllers/account'
import { media } from '../controllers/media'
import { journal } from '../controllers/journal'
import { authenticate } from '../middleware/auth'
export const api = Router()
api.use(entry)
api.use(authenticate)
api.use(account, journal, media)
