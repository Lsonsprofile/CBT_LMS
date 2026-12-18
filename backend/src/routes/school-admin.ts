import { Router, type RequestHandler } from 'express'
import { randomBytes, createHmac } from 'node:crypto'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { pool, withSchoolTransaction } from '../config/database.js'
import { requireSchoolUser, type SchoolUserIdentity } from '../middleware/school-auth.js'

const router = Router()

const requireSchoolAdmin: RequestHandler = (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity | undefined
  if (!user || user.role !== 'school_admin') {
    response.status(403).json({ message: 'School administrator access required.' })
    return
  }
  next()
}

function hashTeacherRegistrationCode(code: string): string {
  const secret = process.env.TEACHER_REGISTRATION_HMAC_SECRET
  if (!secret || secret.length < 32) {
    throw new Error('TEACHER_REGISTRATION_HMAC_SECRET must contain at least 32 characters.')
  }
  return createHmac('sha256', secret).update(code).digest('hex')
}

const createCodeSchema = z.object({
  expiresInDays: z.number().int().min(1).max(30).default(7),
  maxUses: z.number().int().min(1).max(500).default(1),
}).strict()

router.use(requireSchoolUser, requireSchoolAdmin)

router.get('/school', async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await pool.query(
      `SELECT id, name, registration_enabled AS "registrationEnabled", created_at AS "createdAt"
       FROM schools
       WHERE id = $1
       LIMIT 1`,
      [user.schoolId],
    )

    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'School not found.' })
      return
    }

    response.setHeader('Cache-Control', 'no-store')
    response.json({ school: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

router.get('/teacher-registration-codes', async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query(
        `SELECT id, expires_at AS "expiresAt", max_uses AS "maxUses",
                uses, revoked_at AS "revokedAt", created_at AS "createdAt"
         FROM teacher_registration_codes
         WHERE school_id = $1
         ORDER BY created_at DESC
         LIMIT 100`,
        [user.schoolId],
      ),
    )

    response.setHeader('Cache-Control', 'no-store')
    response.json({ codes: result.rows })
  } catch (error) {
    next(error)
  }
})

router.post(
  '/teacher-registration-codes',
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false }),
  async (request, response, next) => {
    const user = response.locals.schoolUser as SchoolUserIdentity
    const parsed = createCodeSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      response.status(400).json({
        message: 'Choose an expiry between 1 and 30 days and a maximum use count between 1 and 500.',
        errors: parsed.error.flatten().fieldErrors,
      })
      return
    }

    try {
      const code = randomBytes(24).toString('base64url')
      const codeHash = hashTeacherRegistrationCode(code)
      const result = await withSchoolTransaction(user.schoolId, (client) =>
        client.query(
          `INSERT INTO teacher_registration_codes
             (school_id, code_hash, expires_at, max_uses, created_by)
           VALUES ($1, $2, NOW() + ($3 * INTERVAL '1 day'), $4, $5)
           RETURNING id, expires_at AS "expiresAt", max_uses AS "maxUses"`,
          [user.schoolId, codeHash, parsed.data.expiresInDays, parsed.data.maxUses, user.id],
        ),
      )

      response.setHeader('Cache-Control', 'no-store')
      response.status(201).json({
        message: 'Teacher registration code created. Copy it now; it will not be shown again.',
        code,
        registration: result.rows[0],
      })
    } catch (error) {
      next(error)
    }
  },
)

router.post('/teacher-registration-codes/:codeId/revoke', async (request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  const parsedId = z.string().uuid().safeParse(request.params.codeId)
  if (!parsedId.success) {
    response.status(400).json({ message: 'Invalid registration code identifier.' })
    return
  }

  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query(
        `UPDATE teacher_registration_codes
         SET revoked_at = NOW()
         WHERE id = $1
           AND school_id = $2
           AND revoked_at IS NULL
         RETURNING id`,
        [parsedId.data, user.schoolId],
      ),
    )

    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Active registration code not found.' })
      return
    }

    response.json({ message: 'Teacher registration code revoked.' })
  } catch (error) {
    next(error)
  }
})

export default router
