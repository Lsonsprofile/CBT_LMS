
import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { pool, platformPool, withSchoolTransaction, createAuthSession, withMembershipTransaction, isV2DatabaseNotReady } from '../config/database.js'
import { requireSchoolUser } from '../middleware/school-auth.js'
import { getUserPermissions } from '../middleware/user-permissions.js'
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


router.post('/login', loginLimiter, async (request, response, next) => {
  const parsed = loginSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({
      message: 'Students use their school username and password. Teachers use Google. School Admins use their registered Google account or Keystech username and password.',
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
      auth_method: string
      role: string
      status: string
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

      try {
        const result = await pool.query(
          'SELECT * FROM app.find_student_login_account($1, $2)',
          [selectedSchoolId, loginIdentity],
        )
        account = result.rows[0] ?? null
      } catch (error) {
        if (!isV2DatabaseNotReady(error)) throw error
        // Pre-v2 compatibility: the old tenant-scoped lookup remains active
        // only until the canonical login function is installed.
        const legacy = await withSchoolTransaction(
          selectedSchoolId!,
          async (client) => client.query(
            `SELECT id, first_name, middle_name, last_name,
                    username, email, password_hash, google_sub, auth_method, role, status
             FROM users
             WHERE school_id = $1
               AND role = 'student'
               AND username = LOWER($2)
             LIMIT 1`,
            [selectedSchoolId, loginIdentity],
          ),
        )
        account = legacy.rows[0] ?? null
      }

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

      // Step 2: retrieve credentials for only the exact account returned
      // by the restricted staff identity lookup.
      if (staffAccount) {
        schoolId = staffAccount.school_id ?? null
        if (schoolId) {
          try {
            const result = await pool.query(
              'SELECT * FROM app.get_staff_login_account($1, $2, $3)',
              [staffAccount.user_id, schoolId, role],
            )
            account = result.rows[0] ?? null
          } catch (error) {
            if (!isV2DatabaseNotReady(error)) throw error
            const legacy = await withSchoolTransaction(
              schoolId,
              (client) => client.query(
                `SELECT id, first_name, middle_name, last_name,
                        username, email, password_hash, google_sub, auth_method, role, status
                 FROM users
                 WHERE school_id = $1 AND id = $2 AND role = $3
                 LIMIT 1`,
                [schoolId, staffAccount.user_id, role],
              ),
            )
            account = legacy.rows[0] ?? null
          }
        } else if (role === 'school_admin') {
          try {
            const result = await pool.query(
              'SELECT * FROM app.get_unassigned_school_admin_login_account($1)',
              [staffAccount.user_id],
            )
            account = result.rows[0] ?? null
          } catch (error) {
            if (!isV2DatabaseNotReady(error)) throw error
            const legacy = await platformPool!.query(
              `SELECT id, first_name, middle_name, last_name,
                      username, email, password_hash, google_sub, auth_method, role, status
               FROM users
               WHERE school_id IS NULL AND id = $1 AND role = 'school_admin'
               LIMIT 1`,
              [staffAccount.user_id],
            )
            account = legacy.rows[0] ?? null
          }
        }
      }
    }

    // ACCOUNT VALIDATION
    if (!account || (role === 'student' && !schoolId)) {
      response.status(401).json({
        message: 'Invalid school or sign-in details.',
      })
      return
    }

    if (role === 'school_admin') {
      const requestedMethod = password ? 'kids_tech' : 'google'
      if (account.auth_method !== requestedMethod) {
        response.status(401).json({
          message: account.auth_method === 'google'
            ? 'This School Admin account was registered with Google. Continue with Google to sign in.'
            : 'This School Admin account was registered with Keystech authentication. Use your Keystech username and password.',
        })
        return
      }
    }

    // Students and Keystech School Admin accounts use password authentication.
    if (role === 'student' || (role === 'school_admin' && password)) {
      if (!account.password_hash || !password || (role === 'school_admin' && account.auth_method !== 'kids_tech')) {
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
      if (role === 'school_admin' && account.auth_method !== 'google') {
        response.status(401).json({
          message: 'This School Admin account uses Keystech username and password sign-in.',
        })
        return
      }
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

    }

    if (role === 'school_admin') {
      const canonicalIdentity = await platformPool!.query<{ auth_method: string }>(
        `SELECT auth_method
         FROM school_admin_identity_registry
         WHERE user_id = $1
         LIMIT 1`,
        [account.id],
      )
      if (canonicalIdentity.rowCount !== 1 || canonicalIdentity.rows[0].auth_method !== account.auth_method) {
        response.status(409).json({
          message: 'Your School Admin identity needs account verification. Please contact Kids Tech Global support before continuing.',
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


    // CREATE AUTHENTICATED SESSION
    const token = randomBytes(32).toString('base64url')
    const tokenHash = createHash('sha256')
      .update(token)
      .digest('hex')

    const session = await createAuthSession(
      account.id,
      schoolId ?? null,
      role,
      tokenHash,
    )

    response.setHeader('Cache-Control', 'no-store')
    if (role === 'student') {
      response.setHeader('Set-Cookie', 'kidstech_student_device=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0')
    }

    response.json({
      token,
      tokenType: 'Bearer',
      expiresAt: session.expiresAt,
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
    let completed = false
    try {
      const result = await pool.query<{ reset: boolean }>(
        'SELECT app.reset_student_password($1, $2, $3, $4) AS reset',
        [schoolId, username, codeHash, passwordHash],
      )
      completed = result.rows[0]?.reset === true
    } catch (error) {
      if (!isV2DatabaseNotReady(error)) throw error
      // Pre-v2 compatibility: claim the code and revoke legacy sessions using
      // the existing school transaction until the canonical reset function exists.
      const legacy = await withSchoolTransaction(schoolId, async (client) => {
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
           WHERE school_id = $2 AND id = $3 AND role = 'student' AND status = 'active'`,
          [passwordHash, schoolId, claimed.rows[0].user_id],
        )
        if (updated.rowCount !== 1) throw new Error('Student password update failed.')
        await client.query(
          `UPDATE school_user_sessions
           SET revoked_at = NOW()
           WHERE school_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
          [schoolId, claimed.rows[0].user_id],
        )
        return true
      })
      completed = legacy
    }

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

// Return the current user's explicit grants. Missing records are deny-all.
router.get('/memberships', async (request, response, next) => {
  const match = request.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)
  if (!match) {
    response.status(401).json({ message: 'Authentication required.' })
    return
  }
  const tokenHash = createHash('sha256').update(match[1]).digest('hex')
  try {
    const resolved = await pool.query<{
      session_id: string
      user_id: string
      membership_id: string
    }>('SELECT * FROM app.resolve_auth_session($1)', [tokenHash])
    if (resolved.rowCount !== 1) {
      response.status(401).json({ message: 'Invalid or expired session.' })
      return
    }

    const memberships = await withMembershipTransaction(
      resolved.rows[0].user_id,
      resolved.rows[0].membership_id,
      async (client) => {
        const result = await client.query(
          `SELECT membership.id AS "membershipId",
                  membership.school_id AS "schoolId",
                  role.key AS role,
                  (membership.id = $2) AS "isCurrent",
                  school.name AS "schoolName"
           FROM public.school_memberships AS membership
           JOIN public.roles AS role ON role.id = membership.role_id
           LEFT JOIN public.schools AS school ON school.id = membership.school_id
           WHERE membership.user_id = $1
             AND membership.status = 'active'
             AND (membership.school_id IS NULL OR school.status = 'active')
           ORDER BY (membership.id = $2) DESC, role.key, school.name NULLS FIRST`,
          [resolved.rows[0].user_id, resolved.rows[0].membership_id],
        )
        return result.rows
      },
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ memberships })
  } catch (error) {
    if (isV2DatabaseNotReady(error)) {
      response.status(409).json({ message: 'Membership switching becomes available after the v2 identity migration.' })
      return
    }
    next(error)
  }
})

router.post('/switch-membership', async (request, response, next) => {
  const parsed = z.object({ membershipId: z.string().uuid() }).strict().safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Provide a valid membershipId.' })
    return
  }
  const match = request.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)
  if (!match) {
    response.status(401).json({ message: 'Authentication required.' })
    return
  }
  const tokenHash = createHash('sha256').update(match[1]).digest('hex')
  try {
    const resolved = await pool.query<{
      session_id: string
      user_id: string
      membership_id: string
    }>('SELECT * FROM app.resolve_auth_session($1)', [tokenHash])
    if (resolved.rowCount !== 1) {
      response.status(401).json({ message: 'Invalid or expired session.' })
      return
    }

    const switched = await withMembershipTransaction(
      resolved.rows[0].user_id,
      resolved.rows[0].membership_id,
      async (client) => {
        const target = await client.query<{
          membershipId: string
          schoolId: string | null
          role: string
          schoolName: string | null
        }>(
          `SELECT membership.id AS "membershipId",
                  membership.school_id AS "schoolId",
                  role.key AS role,
                  school.name AS "schoolName"
           FROM public.school_memberships AS membership
           JOIN public.roles AS role ON role.id = membership.role_id
           LEFT JOIN public.schools AS school ON school.id = membership.school_id
           WHERE membership.id = $1
             AND membership.user_id = $2
             AND membership.status = 'active'
             AND (membership.school_id IS NULL OR school.status = 'active')
           LIMIT 1`,
          [parsed.data.membershipId, resolved.rows[0].user_id],
        )
        if (target.rowCount !== 1) return null

        const updated = await client.query(
          `UPDATE public.auth_sessions
           SET membership_id = $1, last_used_at = NOW()
           WHERE id = $2 AND user_id = $3
             AND revoked_at IS NULL AND expires_at > NOW()
           RETURNING id`,
          [parsed.data.membershipId, resolved.rows[0].session_id, resolved.rows[0].user_id],
        )
        return updated.rowCount === 1 ? target.rows[0] : null
      },
    )

    if (!switched) {
      response.status(403).json({ message: 'That membership is not active or does not belong to this account.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({ membership: switched })
  } catch (error) {
    if (isV2DatabaseNotReady(error)) {
      response.status(409).json({ message: 'Membership switching becomes available after the v2 identity migration.' })
      return
    }
    next(error)
  }
})

router.get('/permissions', requireSchoolUser, async (_request, response, next) => {
  const user = response.locals.schoolUser as { id: string; role: 'school_admin' | 'teacher' | 'student' }
  const session = response.locals.schoolSession as { membershipId?: string } | undefined
  try {
    const permissions = await getUserPermissions(user.id, user.role, session?.membershipId)
    response.setHeader('Cache-Control', 'no-store')
    response.json({ permissions })
  } catch (error) { next(error) }
})

// GET CURRENT AUTHENTICATED USER
router.get('/me', requireSchoolUser, async (_request, response, next) => {
  const user = response.locals.schoolUser as {
    id: string
    role: 'school_admin' | 'teacher' | 'student'
    username: string
    email: string | null
  }
  const session = response.locals.schoolSession as { membershipId?: string } | undefined
  try {
    const permissions = await getUserPermissions(user.id, user.role, session?.membershipId)
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      user: {
        ...user,
        username: permissions['profile.view'] === true ? user.username : '',
        email: permissions['profile.view'] === true ? user.email : null,
      },
    })
  } catch (error) { next(error) }
})

// LOGOUT
router.post('/logout', requireSchoolUser, async (request, response, next) => {
  const authorization = request.get('authorization')!
  const token = authorization.slice('Bearer '.length)

  const tokenHash = createHash('sha256')
    .update(token)
    .digest('hex')

  const user = response.locals.schoolUser as {
    id: string
    schoolId: string
  }
  const sessionInfo = response.locals.schoolSession as {
    canonical: boolean
    sessionId: string
    membershipId?: string
  }

  try {
    if (sessionInfo?.canonical && sessionInfo.membershipId) {
      await withMembershipTransaction(user.id, sessionInfo.membershipId, async (client) => {
        await client.query(
          `UPDATE public.auth_sessions
           SET revoked_at = NOW()
           WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
          [sessionInfo.sessionId, user.id],
        )
      })
    } else {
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
    }

    response.status(200).json({
      message: 'You have been logged out.',
    })
  } catch (error) {
    next(error)
  }
})

export default router
