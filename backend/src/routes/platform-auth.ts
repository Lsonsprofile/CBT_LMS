import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { platformPool } from '../config/database.js'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'

const router = Router()
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many login attempts. Try again later.' },
})

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
}).strict()

router.post('/login', loginLimiter, async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }

  const parsed = loginSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Enter a valid email and password.' })
    return
  }

  try {
    const email = parsed.data.email.toLowerCase()
    const result = await platformPool.query(
      `SELECT id, email, password_hash
       FROM platform_admins
       WHERE email = $1 AND status = 'active'
       LIMIT 1`,
      [email],
    )

    const admin = result.rows[0]
    const passwordMatches = admin
      ? await bcrypt.compare(parsed.data.password, admin.password_hash)
      : await bcrypt.compare(
          parsed.data.password,
          '$2b$12$C6UzMDM.H6dfI/f/IKcEe.2e6V4qR3xq4Jw2F5zX8WQY8p8J5Yw6K',
        )

    if (!admin || !passwordMatches) {
      response.status(401).json({ message: 'Invalid email or password.' })
      return
    }

    const token = randomBytes(32).toString('base64url')
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const session = await platformPool.query(
      `INSERT INTO platform_admin_sessions
         (platform_admin_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '8 hours')
       RETURNING expires_at`,
      [admin.id, tokenHash],
    )

    response.setHeader('Cache-Control', 'no-store')
    response.json({
      token,
      tokenType: 'Bearer',
      expiresAt: session.rows[0].expires_at,
      admin: { id: admin.id, email: admin.email },
    })
  } catch (error) {
    next(error)
  }
})

router.get('/me', requirePlatformAdmin, (_request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.json({ admin: response.locals.platformAdmin })
})

router.post('/logout', requirePlatformAdmin, async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }

  const authorization = request.get('authorization')!
  const token = authorization.slice('Bearer '.length)
  const tokenHash = createHash('sha256').update(token).digest('hex')

  try {
    await platformPool.query(
      'UPDATE platform_admin_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL',
      [tokenHash],
    )
    response.status(200).json({ message: 'You have been logged out.' })
  } catch (error) {
    next(error)
  }
})

export default router
