import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { pool, withSchoolTransaction } from '../config/database.js'
import { requireSchoolUser } from '../middleware/school-auth.js'

const router = Router()
const dummyPasswordHash = bcrypt.hash('invalid-school-login-placeholder', 12)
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
  identity: z.string().trim().min(3).max(254),
  password: z.string().min(1).max(128),
}).strict()

router.post('/login', loginLimiter, async (request, response, next) => {
  const parsed = loginSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Check your school, account details and password.' })
    return
  }

  const { schoolId, role, identity, password } = parsed.data
  try {
    const school = await pool.query(
      `SELECT id FROM schools WHERE id = $1 AND approval_status = 'active'`,
      [schoolId],
    )
    if (school.rowCount !== 1) {
      response.status(401).json({ message: 'Invalid school or sign-in details.' })
      return
    }

    const account = await withSchoolTransaction(schoolId, async (client) => {
      const result = await client.query(
        `SELECT id, first_name, middle_name, last_name, username, email, password_hash, role, status
         FROM users
         WHERE school_id = $1
           AND role = $2
           AND (
             ($2 = 'student' AND username = LOWER($3))
             OR ($2 IN ('teacher', 'school_admin') AND email = LOWER($3))
           )
         LIMIT 1`,
        [schoolId, role, identity],
      )
      return result.rows[0] ?? null
    })

    const passwordHash = account?.password_hash ?? await dummyPasswordHash
    const passwordMatches = await bcrypt.compare(password, passwordHash)
    if (!account || !passwordMatches) {
      response.status(401).json({ message: 'Invalid school or sign-in details.' })
      return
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
