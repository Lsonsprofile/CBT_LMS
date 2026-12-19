import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { pool, withSchoolTransaction } from '../config/database.js'
import { requireSchoolUser } from '../middleware/school-auth.js'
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
  schoolId: z.string().uuid(),
  role: z.enum(['student', 'teacher', 'school_admin']),
  identity: z.string().trim().min(3).max(254).optional(),
  password: z.string().min(1).max(128).optional(),
  googleCredential: z.string().max(10_000).optional(),
}).strict()

router.post('/login', loginLimiter, async (request, response, next) => {
  const parsed = loginSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Check your school, account details and password.' })
    return
  }

  const { schoolId, role, password } = parsed.data
  if (role === 'student' && (!parsed.data.identity || !password)) {
    response.status(400).json({ message: 'Enter your school username and password.' })
    return
  }
  try {
    const school = await pool.query(
      `SELECT id FROM schools WHERE id = $1 AND approval_status = 'active'`,
      [schoolId],
    )
    if (school.rowCount !== 1) {
      response.status(401).json({ message: 'Invalid school or sign-in details.' })
      return
    }

    let googleIdentity: VerifiedGoogleIdentity | null = null
    if (role !== 'student') {
      if (!parsed.data.googleCredential) {
        response.status(400).json({ message: 'Select your registered Google account to sign in.' })
        return
      }
      try {
        googleIdentity = await verifyGoogleIdentity(parsed.data.googleCredential)
      } catch {
        response.status(401).json({ message: 'Google sign-in could not be verified. Try again.' })
        return
      }
    }

    const loginIdentity = role === 'student' ? parsed.data.identity! : googleIdentity!.email
    const account = await withSchoolTransaction(schoolId, async (client) => {
      const result = await client.query(
        `SELECT id, first_name, middle_name, last_name, username, email, password_hash, google_sub, role, status
         FROM users
         WHERE school_id = $1
           AND role = $2
           AND (
             ($2 = 'student' AND username = LOWER($3))
             OR ($2 IN ('teacher', 'school_admin') AND email = LOWER($3))
           )
         LIMIT 1`,
        [schoolId, role, loginIdentity],
      )
      return result.rows[0] ?? null
    })

    if (!account) {
      response.status(401).json({ message: 'Invalid school or sign-in details.' })
      return
    }

    if (role === 'student') {
      const passwordMatches = await bcrypt.compare(password!, account.password_hash)
      if (!passwordMatches) {
        response.status(401).json({ message: 'Invalid school or sign-in details.' })
        return
      }
    }

    if (role !== 'student') {
      if (account.email?.toLowerCase() !== googleIdentity!.email) {
        response.status(401).json({ message: 'The selected Google account does not match a staff account at this school.' })
        return
      }

      if (account.google_sub && account.google_sub !== googleIdentity!.subject) {
        response.status(401).json({ message: 'This staff account is linked to a different Google account.' })
        return
      }

      if (!account.google_sub) {
        try {
          const linked = await withSchoolTransaction(schoolId, async (client) => {
            return client.query(
              `UPDATE users SET google_sub = $1
               WHERE school_id = $2 AND id = $3 AND google_sub IS NULL
               RETURNING google_sub`,
              [googleIdentity!.subject, schoolId, account.id],
            )
          })

          if (linked.rowCount !== 1) {
            const current = await withSchoolTransaction(schoolId, async (client) => {
              return client.query(
                'SELECT google_sub FROM users WHERE school_id = $1 AND id = $2',
                [schoolId, account.id],
              )
            })
            if (current.rows[0]?.google_sub !== googleIdentity!.subject) {
              response.status(401).json({ message: 'This staff account is linked to a different Google account.' })
              return
            }
          }
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === '23505') {
            response.status(401).json({ message: 'This Google account is already linked to another school account.' })
            return
          }
          throw error
        }
      }
    }

    if (role !== 'student') {
      if (!parsed.data.googleCredential) {
        response.status(400).json({ message: 'Continue with your linked Google account to sign in.' })
        return
      }
      let googleIdentity: VerifiedGoogleIdentity
      try {
        googleIdentity = await verifyGoogleIdentity(parsed.data.googleCredential)
      } catch {
        response.status(401).json({ message: 'Google sign-in could not be verified. Try again.' })
        return
      }
      if (account.email?.toLowerCase() !== googleIdentity.email) {
        response.status(401).json({ message: 'The Google account email must match your staff account email.' })
        return
      }

      if (account.google_sub && account.google_sub !== googleIdentity.subject) {
        response.status(401).json({ message: 'This staff account is linked to a different Google account.' })
        return
      }

      if (!account.google_sub) {
        try {
          const linked = await withSchoolTransaction(schoolId, async (client) => {
            return client.query(
              `UPDATE users SET google_sub = $1
               WHERE school_id = $2 AND id = $3 AND google_sub IS NULL
               RETURNING google_sub`,
              [googleIdentity.subject, schoolId, account.id],
            )
          })

          if (linked.rowCount !== 1) {
            const current = await withSchoolTransaction(schoolId, async (client) => {
              return client.query(
                'SELECT google_sub FROM users WHERE school_id = $1 AND id = $2',
                [schoolId, account.id],
              )
            })
            if (current.rows[0]?.google_sub !== googleIdentity.subject) {
              response.status(401).json({ message: 'This staff account is linked to a different Google account.' })
              return
            }
          }
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === '23505') {
            response.status(401).json({ message: 'This Google account is already linked to another school account.' })
            return
          }
          throw error
        }
      }
    }

    if (account.status === 'pending_approval') {
      response.status(403).json({ message: 'Your account is awaiting school administrator approval.' })
      return
    }
    if (account.status === 'rejected') {
      response.status(403).json({ message: 'Your registration application was not approved. Contact your school administrator.' })
      return
    }
    if (account.status !== 'active') {
      response.status(403).json({ message: 'Your account is not currently permitted to sign in.' })
      return
    }

    const token = randomBytes(32).toString('base64url')
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const session = await withSchoolTransaction(schoolId, async (client) => {
      return client.query(
        `INSERT INTO school_user_sessions
           (school_id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, NOW() + INTERVAL '8 hours')
         RETURNING expires_at`,
        [schoolId, account.id, tokenHash],
      )
    })

    response.setHeader('Cache-Control', 'no-store')
    response.json({
      token,
      tokenType: 'Bearer',
      expiresAt: session.rows[0].expires_at,
      user: {
        id: account.id,
        schoolId,
        firstName: account.first_name,
        middleName: account.middle_name,
        lastName: account.last_name,
        username: account.username,
        email: account.email,
        role: account.role,
      },
    })
  } catch (error) {
    next(error)
  }
})

router.get('/me', requireSchoolUser, (_request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.json({ user: response.locals.schoolUser })
})

router.post('/logout', requireSchoolUser, async (request, response, next) => {
  const authorization = request.get('authorization')!
  const token = authorization.slice('Bearer '.length)
  const tokenHash = createHash('sha256').update(token).digest('hex')
  const user = response.locals.schoolUser as { schoolId: string }

  try {
    await withSchoolTransaction(user.schoolId, async (client) => {
      await client.query(
        'UPDATE school_user_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL',
        [tokenHash],
      )
    })
    response.status(200).json({ message: 'You have been logged out.' })
  } catch (error) {
    next(error)
  }
})

export default router
