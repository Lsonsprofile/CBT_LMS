import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { platformPool } from '../config/database.js'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'

const router = Router()
const dummyPasswordHash = bcrypt.hash('invalid-login-placeholder', 12)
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
    const comparisonHash = admin?.password_hash ?? await dummyPasswordHash
    const passwordMatches = await bcrypt.compare(parsed.data.password, comparisonHash)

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


const schoolCreationCodeSchema = z.object({
  expiresInDays: z.number().int().min(1).max(30).default(7),
}).strict()

function hashSchoolCreationCode(code: string): string {
  const secret = process.env.SCHOOL_CREATION_HMAC_SECRET
  if (!secret || secret.length < 32) {
    throw new Error('SCHOOL_CREATION_HMAC_SECRET must contain at least 32 characters.')
  }
  return createHmac('sha256', secret).update(code).digest('hex')
}

router.post(
  '/school-creation-codes',
  requirePlatformAdmin,
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false }),
  async (request, response, next) => {
    if (!platformPool) {
      response.status(503).json({ message: 'Platform administration is not configured.' })
      return
    }

    const parsed = schoolCreationCodeSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      response.status(400).json({
        message: 'Choose a code expiry between 1 and 30 days.',
        errors: parsed.error.flatten().fieldErrors,
      })
      return
    }

    try {
      let code = ''
      let inserted = false

      for (let attempt = 0; attempt < 5 && !inserted; attempt += 1) {
        code = randomInt(0, 10_000_000).toString().padStart(7, '0')
        const codeHash = hashSchoolCreationCode(code)
        const result = await platformPool.query(
          `INSERT INTO school_creation_codes (code_hash, created_by, expires_at)
           VALUES ($1, $2, NOW() + ($3 * INTERVAL '1 day'))
           ON CONFLICT (code_hash) DO NOTHING
           RETURNING id`,
          [codeHash, response.locals.platformAdmin.id, parsed.data.expiresInDays],
        )
        inserted = result.rowCount === 1
      }

      if (!inserted) {
        response.status(503).json({ message: 'Could not generate a unique code. Please try again.' })
        return
      }

      response.setHeader('Cache-Control', 'no-store')
      response.status(201).json({
        message: 'School creation code generated. Copy it now; it will not be shown again.',
        code,
        expiresInDays: parsed.data.expiresInDays,
      })
    } catch (error) {
      next(error)
    }
  },
)


export default router
