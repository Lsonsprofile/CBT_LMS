import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { QueryResult } from 'pg'
import { rateLimit } from 'express-rate-limit'
import { platformPool, createAuthSession, withMembershipTransaction } from '../config/database.js'
import { requirePlatformAdmin, type PlatformAdminIdentity } from '../middleware/platform-auth.js'
import { verifyGoogleIdentity, type VerifiedGoogleIdentity } from '../services/google-identity.js'

const router = Router()

type PlatformAdminRecord = {
  id: string
  username: string
  email: string | null
  password_hash: string
  google_sub: string | null
}
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many login attempts. Try again later.' },
})

const loginSchema = z.object({
  username: z.string().trim().min(3).max(64).regex(/^[A-Za-z0-9._-]+$/).optional(),
  password: z.string().min(1).max(128).optional(),
  googleCredential: z.string().min(1).max(10_000).optional(),
}).strict().refine((value) => Boolean(value.googleCredential) !== Boolean(value.username && value.password), { message: 'Provide either username and password or a Google credential.' })

router.post('/login', loginLimiter, async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }

  const parsed = loginSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Enter your platform administrator username and password or verify your linked Google account.' })
    return
  }

  try {
    let googleIdentity: VerifiedGoogleIdentity | null = null
    let result: QueryResult<PlatformAdminRecord>
    if (parsed.data.googleCredential) {
      try {
        googleIdentity = await verifyGoogleIdentity(parsed.data.googleCredential)
      } catch {
        response.status(401).json({ message: 'Verify your Google account to continue.' })
        return
      }
      result = await platformPool.query(
        `SELECT id, username, email, password_hash, google_sub
         FROM platform_admins
         WHERE email = $1 AND status = 'active'
         LIMIT 1`,
        [googleIdentity.email],
      )
    } else {
      result = await platformPool.query(
        `SELECT id, username, email, password_hash, google_sub
         FROM platform_admins
         WHERE username = $1 AND status = 'active'
         LIMIT 1`,
        [parsed.data.username!.toLowerCase()],
      )
    }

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


    const token = randomBytes(32).toString('base64url')
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const session = await createAuthSession(
      admin.id,
      null,
      'platform_admin',
      tokenHash,
    )

    response.setHeader('Cache-Control', 'no-store')
    response.json({
      token,
      tokenType: 'Bearer',
      expiresAt: session.expiresAt,
      admin: { id: admin.id, username: admin.username, email: admin.email },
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

  const admin = response.locals.platformAdmin as PlatformAdminIdentity
  const sessionInfo = response.locals.platformSession as {
    canonical: boolean
    sessionId?: string
    membershipId?: string
  }

  try {
    if (sessionInfo?.canonical && sessionInfo.membershipId && sessionInfo.sessionId) {
      await withMembershipTransaction(admin.id, sessionInfo.membershipId, async (client) => {
        await client.query(
          `UPDATE public.auth_sessions
           SET revoked_at = NOW()
           WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
          [sessionInfo.sessionId, admin.id],
        )
      })
    } else {
      const authorization = request.get('authorization')!
      const token = authorization.slice('Bearer '.length)
      const tokenHash = createHash('sha256').update(token).digest('hex')
      await platformPool.query(
        'UPDATE platform_admin_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL',
        [tokenHash],
      )
    }
    response.status(200).json({ message: 'You have been logged out.' })
  } catch (error) {
    next(error)
  }
})




export default router
