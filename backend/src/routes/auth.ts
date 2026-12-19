
import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { pool, platformPool, withSchoolTransaction } from '../config/database.js'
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
  schoolId: z.string().uuid().optional(),
  role: z.enum(['student', 'teacher', 'school_admin']),
  identity: z.string().trim().min(3).max(254).optional(),
  password: z.string().min(1).max(128).optional(),
  googleCredential: z.string().max(10_000).optional(),
}).strict().refine(
  (value) => value.role === 'student'
    ? Boolean(value.schoolId && value.identity && value.password)
    : Boolean(value.googleCredential),
  { message: 'Provide the required account credentials.' },
)

router.post('/login', loginLimiter, async (request, response, next) => {
  const parsed = loginSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({
      message: 'Students must enter their school, username and password. Staff must continue with Google.',
    })
    return
  }

  const {
    schoolId: selectedSchoolId,
    role,
    identity,
    password,
    googleCredential,
  } = parsed.data

  try {
    if (role !== 'student' && !platformPool) {
      response.status(503).json({
        message: 'Staff sign-in is not configured.',
      })
      return
    }

    let googleIdentity: VerifiedGoogleIdentity | null = null

    if (role !== 'student' && googleCredential) {
      try {
        googleIdentity = await verifyGoogleIdentity(googleCredential)
      } catch (error) {
        console.error(
          '[auth] Google identity verification failed:',
          error instanceof Error
            ? { name: error.name, message: error.message }
            : { message: 'Unknown verification error' },
        )

        response.status(401).json({
          message: 'Google sign-in could not be verified. Try again.',
        })
        return
      }
    }

    const loginIdentity = googleIdentity?.email ?? identity!.trim().toLowerCase()

    let account: {
      id: string
      school_id?: string
      first_name: string
      middle_name: string | null
      last_name: string
      username: string
      email: string | null
      password_hash: string | null
      google_sub: string | null
      role: string
      status: string
    } | null = null

    let schoolId = selectedSchoolId

    // STUDENT LOGIN
    if (role === 'student') {
      const school = await pool.query(
        `SELECT id
         FROM schools
         WHERE id = $1
           AND approval_status = 'active'`,
        [selectedSchoolId],
      )

      if (school.rowCount !== 1) {
        response.status(401).json({
          message: 'Invalid school or sign-in details.',
        })
        return
      }

      const result = await withSchoolTransaction(
        selectedSchoolId!,
        async (client) => client.query(
          `SELECT id, first_name, middle_name, last_name,
                  username, email, password_hash, google_sub, role, status
           FROM users
           WHERE school_id = $1
             AND role = 'student'
             AND username = LOWER($2)
           LIMIT 1`,
          [selectedSchoolId, loginIdentity],
        ),
      )

      account = result.rows[0] ?? null

    // STAFF LOGIN
    } else {
      // Step 1: Identify the staff account through the restricted
      // SECURITY DEFINER function. No password data is exposed here.
      const lookup = await platformPool!.query(
        `SELECT user_id, school_id, account_role
         FROM find_staff_login_account($1, $2)`,
        [loginIdentity, role],
      )

      if (lookup.rows.length > 1) {
        response.status(409).json({
          message: 'More than one staff account uses this email. Contact platform support.',
        })
        return
      }

      const staffAccount = lookup.rows[0]

      // Step 2: Retrieve the complete account under the school's
      // RLS context.
      if (staffAccount) {
        schoolId = staffAccount.school_id

        const result = await withSchoolTransaction(
          schoolId!,
          async (client) => client.query(
            `SELECT id, first_name, middle_name, last_name,
                    username, email, password_hash, google_sub, role, status
             FROM users
             WHERE school_id = $1
               AND id = $2
               AND role = $3
             LIMIT 1`,
            [schoolId, staffAccount.user_id, role],
          ),
        )

        account = result.rows[0] ?? null
      }
    }

    // ACCOUNT VALIDATION
    if (!account || !schoolId) {
      response.status(401).json({
        message: 'Invalid school or sign-in details.',
      })
      return
    }

    // Students use passwords. Staff accounts must authenticate through Google.
    if (role === 'student') {
      if (!account.password_hash || !password) {
        response.status(401).json({ message: 'Invalid school or sign-in details.' })
        return
      }
      const passwordMatches = await bcrypt.compare(password, account.password_hash)
      if (!passwordMatches) {
        response.status(401).json({ message: 'Invalid school or sign-in details.' })
        return
      }
    } else if (googleIdentity) {
      // GOOGLE IDENTITY VALIDATION
      if (account.email?.toLowerCase() !== googleIdentity.email) {
        response.status(401).json({
          message: 'The selected Google account does not match your registered staff account.',
        })
        return
      }

      if (
        account.google_sub
        && account.google_sub !== googleIdentity.subject
      ) {
        response.status(401).json({
          message: 'This staff account is linked to a different Google account.',
        })
        return
      }

      // LINK GOOGLE IDENTITY IF NOT ALREADY LINKED
      if (!account.google_sub) {
        try {
          const linked = await withSchoolTransaction(
            schoolId!,
            async (client) => client.query(
              `UPDATE users
               SET google_sub = $1
               WHERE school_id = $2
                 AND id = $3
                 AND google_sub IS NULL
               RETURNING google_sub`,
              [googleIdentity!.subject, schoolId, account.id],
            ),
          )

          if (linked.rowCount !== 1) {
            const current = await withSchoolTransaction(
              schoolId,
              async (client) => client.query(
                `SELECT google_sub
                 FROM users
                 WHERE school_id = $1
                   AND id = $2`,
                [schoolId!, account.id],
              ),
            )

            if (
              current.rows[0]?.google_sub
              !== googleIdentity.subject
            ) {
              response.status(401).json({
                message: 'This staff account is linked to a different Google account.',
              })
              return
            }
          }
        } catch (error) {
          if (
            error instanceof Error
            && 'code' in error
            && error.code === '23505'
          ) {
            response.status(401).json({
              message: 'This Google account is already linked to another school account.',
            })
            return
          }

          throw error
        }
      }
    }

    // ACCOUNT STATUS VALIDATION
    if (account.status === 'pending_approval') {
      response.status(403).json({
        message: role === 'school_admin'
          ? 'Your school administrator application is awaiting Kids Tech Global approval.'
          : 'Your teacher application is awaiting school administrator approval.',
      })
      return
    }

    if (account.status === 'rejected') {
      response.status(403).json({
        message: 'Your registration application was not approved. Contact your school administrator.',
      })
      return
    }

    if (account.status !== 'active') {
      response.status(403).json({
        message: 'Your account is not currently permitted to sign in.',
      })
      return
    }

    // CREATE AUTHENTICATED SESSION
    const token = randomBytes(32).toString('base64url')
    const tokenHash = createHash('sha256')
      .update(token)
      .digest('hex')

    const session = await withSchoolTransaction(
      schoolId!,
      async (client) => {
        return client.query(
          `INSERT INTO school_user_sessions
             (school_id, user_id, token_hash, expires_at)
           VALUES ($1, $2, $3, NOW() + INTERVAL '8 hours')
           RETURNING expires_at`,
          [schoolId, account.id, tokenHash],
        )
      },
    )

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

// GET CURRENT AUTHENTICATED USER
router.get('/me', requireSchoolUser, (_request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.json({
    user: response.locals.schoolUser,
  })
})

// LOGOUT
router.post('/logout', requireSchoolUser, async (request, response, next) => {
  const authorization = request.get('authorization')!
  const token = authorization.slice('Bearer '.length)

  const tokenHash = createHash('sha256')
    .update(token)
    .digest('hex')

  const user = response.locals.schoolUser as {
    schoolId: string
  }

  try {
    await withSchoolTransaction(user.schoolId, async (client) => {
      await client.query(
        `UPDATE school_user_sessions
         SET revoked_at = NOW()
         WHERE token_hash = $1
           AND revoked_at IS NULL`,
        [tokenHash],
      )
    })

    response.status(200).json({
      message: 'You have been logged out.',
    })
  } catch (error) {
    next(error)
  }
})

export default router
