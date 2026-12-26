
import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHash, randomBytes, randomInt } from 'node:crypto'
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


const passwordResetSchema = z.object({
  schoolId: z.string().uuid(),
  username: z.string().trim().min(3).max(64),
  code: z.string().regex(/^\d{10}$/, 'Enter the 10-digit reset code.'),
  password: z.string().min(10).max(128),
}).strict()

const passwordResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many password reset attempts. Try again in 15 minutes.' },
})

const loginSchema = z.object({
  schoolId: z.string().uuid().optional(),
  role: z.enum(['student', 'teacher', 'school_admin']),
  identity: z.string().trim().min(3).max(254).optional(),
  password: z.string().min(1).max(128).optional(),
  googleCredential: z.string().max(10_000).optional(),
}).strict().refine(
  (value) => value.role === 'student'
    ? Boolean(value.schoolId && value.identity && value.password) && !value.googleCredential
    : value.role === 'teacher'
      ? Boolean(value.googleCredential) && !value.password && !value.identity
      : (Boolean(value.googleCredential) && !value.password && !value.identity)
        || (!value.googleCredential && Boolean(value.identity && value.password)),
  { message: 'Provide credentials for exactly one permitted sign-in method.' },
)


const studentPinSchema = z.object({
  schoolId: z.string().uuid(),
  challengeToken: z.string().min(32).max(128),
  pin: z.string().regex(/^\d{6}$/),
}).strict()

const studentPinLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many PIN verification attempts. Try again later.' },
})

const hashValue = (value: string) => createHash('sha256').update(value).digest('hex')
const getStudentDeviceCookie = (request: import('express').Request): string | null => {
  const entry = (request.get('cookie') ?? '').split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('kidstech_student_device='))
  return entry ? entry.slice('kidstech_student_device='.length) : null
}
const getUserAgentHash = (request: import('express').Request) => hashValue(request.get('user-agent') ?? '')
const setStudentDeviceCookie = (response: import('express').Response, token: string) => {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
  response.setHeader('Set-Cookie', `kidstech_student_device=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`)
}

router.post('/login', loginLimiter, async (request, response, next) => {
  const parsed = loginSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({
      message: 'Students use their school username and password. Teachers use Google. School Admins use their registered Google account or Kids Tech username and password.',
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

  if (role === 'teacher') {
    response.status(400).json({ message: 'Teachers must accept a Platform Admin invitation and use the teacher Google sign-in route.' })
    return
  }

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
      school_id?: string | null
      first_name: string
      middle_name: string | null
      last_name: string
      username: string
      email: string | null
      password_hash: string | null
      google_sub: string | null
      role: string
      status: string
      student_pin_hash?: string | null
    } | null = null

    let schoolId: string | null | undefined = selectedSchoolId

    // STUDENT LOGIN
    if (role === 'student') {
      const school = await pool.query(
        `SELECT id
         FROM schools
         WHERE id = $1
           AND status = 'active'`,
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
                  username, email, password_hash, google_sub, role, status, student_pin_hash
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
      const lookup = role === 'school_admin' && password
        ? await platformPool!.query(
          `SELECT user_id, school_id, account_role
           FROM find_school_admin_login_account($1)`,
          [loginIdentity],
        )
        : await platformPool!.query(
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
        schoolId = staffAccount.school_id ?? null
        const result = schoolId
          ? await withSchoolTransaction(
            schoolId,
            async (client) => client.query(
              `SELECT id, first_name, middle_name, last_name,
                      username, email, password_hash, google_sub, role, status
               FROM users
               WHERE school_id = $1 AND id = $2 AND role = $3
               LIMIT 1`,
              [schoolId, staffAccount.user_id, role],
            ),
          )
          : await platformPool!.query(
            `SELECT id, first_name, middle_name, last_name,
                    username, email, password_hash, google_sub, role, status
             FROM users
             WHERE school_id IS NULL AND id = $1 AND role = $2
             LIMIT 1`,
            [staffAccount.user_id, role],
          )
        account = result.rows[0] ?? null
      }
    }

    // ACCOUNT VALIDATION
    if (!account || (role === 'student' && !schoolId)) {
      response.status(401).json({
        message: 'Invalid school or sign-in details.',
      })
      return
    }

    // Students and Kids Tech School Admin accounts use password authentication.
    if (role === 'student' || (role === 'school_admin' && password)) {
      if (!account.password_hash || !password || (role === 'school_admin' && account.google_sub)) {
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

      // School Admin Google identities must already be linked at registration;
      // do not allow switching a Kids Tech password account to Google.
      if (!account.google_sub && role === 'school_admin') {
        response.status(401).json({
          message: 'This School Admin account uses Kids Tech username and password sign-in.',
        })
        return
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


    // Provision a PIN for older student accounts after their password has
    // already been verified. The PIN is returned once and is never readable
    // from the profile API.
    let newlyIssuedStudentPin: string | null = null
    if (role === 'student' && !account.student_pin_hash) {
      newlyIssuedStudentPin = String(randomInt(100000, 1000000))
      const pinHash = await bcrypt.hash(newlyIssuedStudentPin, Number(process.env.BCRYPT_ROUNDS ?? 12))
      await withSchoolTransaction(schoolId!, async (client) => {
        await client.query(
          `UPDATE users SET student_pin_hash = $1, updated_at = NOW()
           WHERE school_id = $2 AND id = $3 AND role = 'student' AND student_pin_hash IS NULL`,
          [pinHash, schoolId, account!.id],
        )
      })
    }

    // A known device is recognised by a random HttpOnly cookie bound to this
    // student and browser user-agent. New devices must complete PIN verification.
    if (role === 'student') {
      const deviceToken = getStudentDeviceCookie(request)
      const userAgentHash = getUserAgentHash(request)
      let trusted = false

      if (deviceToken) {
        const device = await withSchoolTransaction(schoolId!, async (client) => client.query(
          `SELECT id FROM student_trusted_devices
           WHERE school_id = $1 AND user_id = $2 AND token_hash = $3
             AND user_agent_hash = $4 AND revoked_at IS NULL AND expires_at > NOW()
           LIMIT 1`,
          [schoolId, account!.id, hashValue(deviceToken), userAgentHash],
        ))
        trusted = device.rowCount === 1
        if (trusted) {
          await withSchoolTransaction(schoolId!, async (client) => {
            await client.query(
              'UPDATE student_trusted_devices SET last_used_at = NOW() WHERE token_hash = $1',
              [hashValue(deviceToken)],
            )
          })
        }
      }

      if (newlyIssuedStudentPin) {
        const newDeviceToken = randomBytes(32).toString('base64url')
        await withSchoolTransaction(schoolId!, async (client) => {
          await client.query(
            `INSERT INTO student_trusted_devices
              (school_id, user_id, token_hash, user_agent_hash, expires_at, last_used_at)
             VALUES ($1, $2, $3, $4, NOW() + INTERVAL '30 days', NOW())`,
            [schoolId, account!.id, hashValue(newDeviceToken), userAgentHash],
          )
        })
        setStudentDeviceCookie(response, newDeviceToken)
      } else if (!trusted) {
        const challengeToken = randomBytes(32).toString('base64url')
        await withSchoolTransaction(schoolId!, async (client) => {
          await client.query(
            `INSERT INTO student_login_challenges
              (school_id, user_id, challenge_hash, expires_at)
             VALUES ($1, $2, $3, NOW() + INTERVAL '10 minutes')`,
            [schoolId, account!.id, hashValue(challengeToken)],
          )
        })
        response.setHeader('Cache-Control', 'no-store')
        response.status(202).json({
          requiresStudentPin: true,
          challengeToken,
          message: 'For your security, verify this device with your Student PIN.',
        })
        return
      }
    }

    // CREATE AUTHENTICATED SESSION
    const token = randomBytes(32).toString('base64url')
    const tokenHash = createHash('sha256')
      .update(token)
      .digest('hex')

    const session = schoolId
      ? await withSchoolTransaction(
        schoolId,
        async (client) => client.query(
          `INSERT INTO school_user_sessions
             (school_id, user_id, token_hash, expires_at)
           VALUES ($1, $2, $3, NOW() + INTERVAL '8 hours')
           RETURNING expires_at`,
          [schoolId, account.id, tokenHash],
        ),
      )
      : await platformPool!.query(
        `INSERT INTO school_user_sessions
           (school_id, user_id, token_hash, expires_at)
         VALUES (NULL, $1, $2, NOW() + INTERVAL '8 hours')
         RETURNING expires_at`,
        [account.id, tokenHash],
      )

    response.setHeader('Cache-Control', 'no-store')

    response.json({
      token,
      tokenType: 'Bearer',
      expiresAt: session.rows[0].expires_at,
      ...(newlyIssuedStudentPin ? { studentPin: newlyIssuedStudentPin } : {}),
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


 

router.post('/student-pin/verify', studentPinLimiter, async (request, response, next) => {
  const parsed = studentPinSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Enter the six-digit Student PIN.' })
    return
  }

  const { schoolId, challengeToken, pin } = parsed.data
  const challengeHash = hashValue(challengeToken)
  const userAgentHash = getUserAgentHash(request)

  try {
    const challenge = await withSchoolTransaction(schoolId, async (client) => client.query(
      `UPDATE student_login_challenges AS challenge
       SET attempts = attempts + 1
       FROM users AS account
       WHERE challenge.school_id = $1
         AND challenge.challenge_hash = $2
         AND challenge.user_id = account.id
         AND account.school_id = $1
         AND account.role = 'student'
         AND account.status = 'active'
         AND EXISTS (SELECT 1 FROM schools WHERE id = $1 AND status = 'active')
         AND challenge.used_at IS NULL
         AND challenge.expires_at > NOW()
         AND challenge.attempts < 5
       RETURNING challenge.user_id, challenge.attempts, account.student_pin_hash,
                 account.first_name, account.middle_name, account.last_name,
                 account.username, account.email, account.role`,
      [schoolId, challengeHash],
    ))

    if (challenge.rowCount !== 1 || !challenge.rows[0].student_pin_hash) {
      response.status(401).json({ message: 'The verification request is invalid or expired. Sign in again.' })
      return
    }

    const record = challenge.rows[0]
    const pinMatches = await bcrypt.compare(pin, record.student_pin_hash)
    if (!pinMatches) {
      if (record.attempts >= 5) {
        await withSchoolTransaction(schoolId, async (client) => {
          await client.query(
            'UPDATE student_login_challenges SET used_at = NOW() WHERE challenge_hash = $1 AND used_at IS NULL',
            [challengeHash],
          )
        })
      }
      response.status(401).json({ message: 'The Student PIN is incorrect or the verification request has expired.' })
      return
    }

    const consumed = await withSchoolTransaction(schoolId, async (client) => client.query(
      `UPDATE student_login_challenges SET used_at = NOW()
       WHERE school_id = $1 AND challenge_hash = $2 AND used_at IS NULL
       RETURNING user_id`,
      [schoolId, challengeHash],
    ))
    if (consumed.rowCount !== 1) {
      response.status(401).json({ message: 'The verification request has already been used. Sign in again.' })
      return
    }

    const deviceToken = randomBytes(32).toString('base64url')
    const sessionToken = randomBytes(32).toString('base64url')
    await withSchoolTransaction(schoolId, async (client) => {
      await client.query(
        `INSERT INTO student_trusted_devices
          (school_id, user_id, token_hash, user_agent_hash, expires_at, last_used_at)
         VALUES ($1, $2, $3, $4, NOW() + INTERVAL '30 days', NOW())`,
        [schoolId, record.user_id, hashValue(deviceToken), userAgentHash],
      )
      await client.query(
        `INSERT INTO school_user_sessions (school_id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, NOW() + INTERVAL '8 hours')`,
        [schoolId, record.user_id, hashValue(sessionToken)],
      )
    })

    setStudentDeviceCookie(response, deviceToken)
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      token: sessionToken,
      tokenType: 'Bearer',
      expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
      message: 'Student verified. This device is trusted for 30 days.',
      user: {
        id: record.user_id,
        schoolId,
        firstName: record.first_name,
        middleName: record.middle_name,
        lastName: record.last_name,
        username: record.username,
        email: record.email,
        role: record.role,
      },
    })
  } catch (error) {
    next(error)
  }
})

// COMPLETE STUDENT PASSWORD RESET
router.post('/password-reset', passwordResetLimiter, async (request, response, next) => {
  const parsed = passwordResetSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Enter your school, username, 10-digit reset code and a valid new password.' })
    return
  }

  const { schoolId, username, code, password } = parsed.data
  const codeHash = createHash('sha256').update(code).digest('hex')

  try {
    const school = await pool.query(
      `SELECT id FROM schools WHERE id = $1 AND status = 'active'`,
      [schoolId],
    )
    if (school.rowCount !== 1) {
      response.status(400).json({ message: 'The reset code or student details are invalid or expired.' })
      return
    }

    const passwordHash = await bcrypt.hash(password, Number(process.env.BCRYPT_ROUNDS ?? 12))
    const completed = await withSchoolTransaction(schoolId, async (client) => {
      const claimed = await client.query(
        `UPDATE student_password_reset_codes
         SET used_at = NOW()
         WHERE school_id = $1
           AND user_id = (
             SELECT id FROM users
             WHERE school_id = $1 AND username = LOWER($2)
               AND role = 'student' AND status = 'active'
             LIMIT 1
           )
           AND code_hash = $3
           AND used_at IS NULL
           AND expires_at > NOW()
         RETURNING user_id`,
        [schoolId, username, codeHash],
      )

      if (claimed.rowCount !== 1) return false

      const updated = await client.query(
        `UPDATE users
         SET password_hash = $1,
             must_change_password = FALSE,
             password_changed_at = NOW(),
             updated_at = NOW()
         WHERE school_id = $2 AND id = $3 AND role = 'student' AND status = 'active'
         RETURNING id`,
        [passwordHash, schoolId, claimed.rows[0].user_id],
      )
      if (updated.rowCount !== 1) throw new Error('Student password update failed.')

      await client.query(
        `UPDATE school_user_sessions
         SET revoked_at = NOW()
         WHERE school_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [schoolId, claimed.rows[0].user_id],
      )
      await client.query(
        `UPDATE student_trusted_devices
         SET revoked_at = NOW()
         WHERE school_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [schoolId, claimed.rows[0].user_id],
      )
      return true
    })

    if (!completed) {
      response.status(400).json({ message: 'The reset code or student details are invalid, expired, or already used.' })
      return
    }

    response.setHeader('Cache-Control', 'no-store')
    response.json({ message: 'Your password has been reset. You can now sign in with your new password.' })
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
    const revokeSession = async (client: import('pg').PoolClient) => client.query(
      `UPDATE school_user_sessions
       SET revoked_at = NOW()
       WHERE token_hash = $1 AND revoked_at IS NULL`,
      [tokenHash],
    )
    if (user.schoolId) {
      await withSchoolTransaction(user.schoolId, revokeSession)
    } else {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await revokeSession(client)
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      } finally {
        client.release()
      }
    }

    response.status(200).json({
      message: 'You have been logged out.',
    })
  } catch (error) {
    next(error)
  }
})

export default router
