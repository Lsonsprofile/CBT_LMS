import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHmac } from 'node:crypto'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { pool } from '../config/database.js'

const router = Router()

const registrationSchema = z.object({
  fullName: z.string().trim().min(2).max(120)
    .refine((value) => !/[\\u0000-\\u001F\\u007F]/.test(value), 'Invalid name.'),
  username: z.string().trim().min(3).max(64)
    .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, numbers, dots, underscores or hyphens.'),
  email: z.string().trim().email().max(254).optional().or(z.literal('')),
  invitationCode: z.string().trim().min(20).max(100),
  gradeLevel: z.enum([
    'Primary / Elementary',
    'JSS 1 / Grade 7',
    'JSS 2 / Grade 8',
    'JSS 3 / Grade 9',
    'SSS 1 / Grade 10',
    'SSS 2 / Grade 11',
    'SSS 3 / Grade 12',
  ]),
  schoolId: z.string().uuid().optional(),
  password: z.string().min(10).max(128),
  confirmPassword: z.string().min(10).max(128),
  agreeTerms: z.literal(true),
}).strict().refine((data) => data.password === data.confirmPassword, {
  path: ['confirmPassword'],
  message: 'Passwords do not match.',
})

function hashInvitationCode(code: string): string {
  const secret = process.env.INVITATION_HMAC_SECRET
  if (!secret || secret.length < 32) {
    throw new Error('INVITATION_HMAC_SECRET must contain at least 32 characters.')
  }

  return createHmac('sha256', secret).update(code).digest('hex')
}

router.get('/schools/registration-options', async (_request, response, next) => {
  try {
    const result = await pool.query(
      'SELECT id, slug, name FROM schools WHERE registration_enabled = TRUE ORDER BY name',
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ schools: result.rows })
  } catch (error) {
    next(error)
  }
})

router.post(
  '/students',
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false }),
  async (request, response, next) => {
    try {
      const parsed = registrationSchema.safeParse(request.body)
      if (!parsed.success) {
        response.status(400).json({
          message: 'Please check the registration details.',
          errors: parsed.error.flatten().fieldErrors,
        })
        return
      }

      const {
        fullName, username, email, invitationCode, gradeLevel, schoolId, password,
      } = parsed.data
      const codeHash = hashInvitationCode(invitationCode)
      const passwordHash = await bcrypt.hash(
        password,
        Number(process.env.BCRYPT_ROUNDS ?? 12),
      )
      const client = await pool.connect()

      try {
        await client.query('BEGIN')

        // This privileged function atomically claims one available invitation.
        // The school is derived from the invitation, never trusted from the request.
        const claim = await client.query(
          'SELECT invitation_id, school_id FROM claim_student_invitation($1)',
          [codeHash],
        )

        if (claim.rowCount !== 1 ||
            (schoolId && claim.rows[0].school_id !== schoolId)) {
          await client.query('ROLLBACK')
          response.status(400).json({ message: 'The invitation code is invalid or unavailable.' })
          return
        }

        const { invitation_id: invitationId, school_id: claimedSchoolId } = claim.rows[0]
        await client.query(
          "SELECT set_config('app.current_school_id', $1, TRUE)",
          [claimedSchoolId],
        )

        await client.query(
          `INSERT INTO users
            (school_id, full_name, username, email, password_hash, role,
             grade_level, status, invitation_id, password_changed_at)
           VALUES ($1, $2, $3, NULLIF($4, ''), $5, 'student',
                   $6, 'pending_activation', $7, NOW())`,
          [
            claimedSchoolId,
            fullName,
            username.toLowerCase(),
            email ?? '',
            passwordHash,
            gradeLevel,
            invitationId,
          ],
        )

        await client.query('COMMIT')
        response.status(201).json({
          message: 'Your registration was received. Account activation is still required.',
        })
      } catch (error) {
        await client.query('ROLLBACK')
        if (error instanceof Error && 'code' in error && error.code === '23505') {
          response.status(409).json({ message: 'That username or email is already registered in this school.' })
          return
        }
        throw error
      } finally {
        client.release()
      }
    } catch (error) {
      next(error)
    }
  },
)

export default router
