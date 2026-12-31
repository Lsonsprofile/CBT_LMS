import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { PoolClient, QueryResult } from 'pg'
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

const bootstrapLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many registration attempts. Try again later.' },
})

const bootstrapSchema = z.object({
  username: z.string().trim().min(3).max(64).regex(/^[A-Za-z0-9._-]+$/),
  email: z.string().trim().email().max(254).optional().or(z.literal('')),
  password: z.string().min(12).max(128),
}).strict()

router.get('/registration-status', async (_request, response) => {
  if (!platformPool) {
    response.status(503).json({ available: false, message: 'Platform administration is not configured.' })
    return
  }
  try {
    const result = await platformPool.query('SELECT EXISTS (SELECT 1 FROM platform_admins) AS exists')
    response.setHeader('Cache-Control', 'no-store')
    response.json({ available: !result.rows[0].exists })
  } catch {
    response.status(503).json({ available: false, message: 'Registration status is unavailable.' })
  }
})

router.post('/register-first-admin', bootstrapLimiter, async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }

  const parsed = bootstrapSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Enter a valid username, optional email, and a password of at least 12 characters.' })
    return
  }

  let client: PoolClient | undefined
  try {
    const passwordHash = await bcrypt.hash(parsed.data.password, Number(process.env.BCRYPT_ROUNDS ?? 12))
    client = await platformPool.connect()
    await client.query('BEGIN')
    await client.query("SELECT pg_advisory_xact_lock(hashtext('kidstech-platform-admin-bootstrap'))")
    const existing = await client.query('SELECT COUNT(*)::int AS count FROM platform_admins')
    if (existing.rows[0].count !== 0) {
      await client.query('ROLLBACK')
      response.status(409).json({ message: 'The platform administrator account has already been registered. Registration is permanently closed.' })
      return
    }

    const username = parsed.data.username.toLowerCase()
    const email = parsed.data.email?.trim().toLowerCase() || null
    const created = await client.query(
      `INSERT INTO platform_admins (username, email, password_hash, is_super_admin)
       VALUES ($1, $2, $3, TRUE)
       RETURNING id, username, email`,
      [username, email, passwordHash],
    )
    await client.query(
      `INSERT INTO admin_login_usernames (username, account_type, platform_admin_id)
       VALUES ($1, 'platform_admin', $2)`,
      [username, created.rows[0].id],
    )
    const canonicalSync = await client.query("SELECT to_regprocedure('app.sync_platform_admin_identity(uuid)') IS NOT NULL AS available")
    if (canonicalSync.rows[0].available) {
      await client.query("SELECT set_config('app.current_user_id', $1, TRUE)", [created.rows[0].id])
      await client.query('SELECT app.sync_platform_admin_identity($1)', [created.rows[0].id])
    }
    await client.query('COMMIT')
    response.setHeader('Cache-Control', 'no-store')
    response.status(201).json({ message: 'The initial platform administrator has been registered. You can now sign in.' })
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => undefined)
    next(error)
  } finally {
    client?.release()
  }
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
