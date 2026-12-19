import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { platformPool } from '../config/database.js'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'
import { verifyGoogleIdentity, type VerifiedGoogleIdentity } from '../services/google-identity.js'

const router = Router()
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many login attempts. Try again later.' },
})

const loginSchema = z.object({
  email: z.string().trim().email().max(254).optional(),
  password: z.string().min(1).max(128).optional(),
  googleCredential: z.string().min(1).max(10_000).optional(),
}).strict().refine((value) => Boolean(value.googleCredential || (value.email && value.password)), { message: 'Provide password credentials or a Google credential.' })

router.post('/login', loginLimiter, async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }

  const parsed = loginSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Enter your registered platform administrator email and Google verification.' })
    return
  }

  try {
    let email: string
    let googleIdentity: VerifiedGoogleIdentity | null = null
    if (parsed.data.googleCredential) {
      try {
        googleIdentity = await verifyGoogleIdentity(parsed.data.googleCredential)
      } catch {
        response.status(401).json({ message: 'Verify your Google account to continue.' })
        return
      }
      email = googleIdentity.email
    } else {
      email = parsed.data.email!.toLowerCase()
    }

    const result = await platformPool.query(
      `SELECT id, email, password_hash, google_sub
       FROM platform_admins
       WHERE email = $1 AND status = 'active'
       LIMIT 1`,
      [email],
    )

    const admin = result.rows[0]
    if (!admin) {
      response.status(401).json({ message: 'Invalid platform administrator credentials.' })
      return
    }

    if (googleIdentity) {
      if (admin.google_sub && admin.google_sub !== googleIdentity.subject) {
        response.status(401).json({ message: 'This platform administrator is linked to a different Google account.' })
        return
      }
      if (!admin.google_sub) {
        let linked: { rowCount: number | null }
        try {
          linked = await platformPool.query(
            `UPDATE platform_admins SET google_sub = $1
             WHERE id = $2 AND google_sub IS NULL
             RETURNING google_sub`,
            [googleIdentity.subject, admin.id],
          )
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === '23505') {
            response.status(401).json({ message: 'This Google account is already linked to another platform administrator.' })
            return
          }
          throw error
        }
        if (linked.rowCount !== 1) {
          const current = await platformPool.query('SELECT google_sub FROM platform_admins WHERE id = $1', [admin.id])
          if (current.rows[0]?.google_sub !== googleIdentity.subject) {
            response.status(401).json({ message: 'This platform administrator is linked to a different Google account.' })
            return
          }
        }
      }
    } else {
      const passwordMatches = await bcrypt.compare(parsed.data.password!, admin.password_hash)
      if (!passwordMatches) {
        response.status(401).json({ message: 'Invalid platform administrator credentials.' })
        return
      }
    }

    if (admin.google_sub && admin.google_sub !== googleIdentity.subject) {
      response.status(401).json({ message: 'This platform administrator is linked to a different Google account.' })
      return
    }

    if (!admin.google_sub) {
      let linked: { rowCount: number | null }
      try {
        linked = await platformPool.query(
          `UPDATE platform_admins SET google_sub = $1
           WHERE id = $2 AND google_sub IS NULL
           RETURNING google_sub`,
          [googleIdentity.subject, admin.id],
        )
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === '23505') {
          response.status(401).json({ message: 'This Google account is already linked to another platform administrator.' })
          return
        }
        throw error
      }
      if (linked.rowCount !== 1) {
        const current = await platformPool.query(
          'SELECT google_sub FROM platform_admins WHERE id = $1',
          [admin.id],
        )
        if (current.rows[0]?.google_sub !== googleIdentity.subject) {
          response.status(401).json({ message: 'This platform administrator is linked to a different Google account.' })
          return
        }
      }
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


const schoolReviewSchema = z.object({
  reason: z.string().trim().max(500).optional(),
}).strict()

router.get('/school-applications', requirePlatformAdmin, async (_request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }
  try {
    const result = await platformPool.query('SELECT * FROM list_pending_school_applications()')
    response.setHeader('Cache-Control', 'no-store')
    response.json({ applications: result.rows })
  } catch (error) {
    next(error)
  }
})

router.post('/school-applications/:schoolId/approve', requirePlatformAdmin, async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }
  const schoolId = z.string().uuid().safeParse(request.params.schoolId)
  if (!schoolId.success) {
    response.status(400).json({ message: 'Invalid school identifier.' })
    return
  }
  try {
    const admin = response.locals.platformAdmin as { id: string }
    const result = await platformPool.query(
      'SELECT review_school_application($1, $2, TRUE, NULL) AS reviewed',
      [schoolId.data, admin.id],
    )
    if (!result.rows[0]?.reviewed) {
      response.status(404).json({ message: 'Pending school application not found.' })
      return
    }
    response.json({ message: 'School approved. The school administrator can now sign in.' })
  } catch (error) {
    next(error)
  }
})

router.post('/school-applications/:schoolId/reject', requirePlatformAdmin, async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }
  const schoolId = z.string().uuid().safeParse(request.params.schoolId)
  const parsed = schoolReviewSchema.safeParse(request.body ?? {})
  if (!schoolId.success || !parsed.success) {
    response.status(400).json({ message: 'Check the school identifier and rejection reason.' })
    return
  }
  try {
    const admin = response.locals.platformAdmin as { id: string }
    const result = await platformPool.query(
      'SELECT review_school_application($1, $2, FALSE, $3) AS reviewed',
      [schoolId.data, admin.id, parsed.data.reason ?? null],
    )
    if (!result.rows[0]?.reviewed) {
      response.status(404).json({ message: 'Pending school application not found.' })
      return
    }
    response.json({ message: 'School application rejected.' })
  } catch (error) {
    next(error)
  }
})


export default router
