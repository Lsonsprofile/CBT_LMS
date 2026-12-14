import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { pool } from '../config/database.js'

const router = Router()

const registrationSchema = z.object({
  fullName: z.string().trim().min(2).max(120)
    .refine((value) => !/[\\u0000-\\u001F\\u007F]/.test(value), 'Invalid name.'),
  username: z.string().trim().min(3).max(254)
    .refine((value) => /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(value) ||
      /^[A-Za-z0-9._-]{3,64}$/.test(value), 'Enter a valid email or username.'),
  invitationCode: z.string().trim().min(4).max(100),
  gradeLevel: z.enum([
    'Primary / Elementary',
    'JSS 1 / Grade 7',
    'JSS 2 / Grade 8',
    'JSS 3 / Grade 9',
    'SSS 1 / Grade 10',
    'SSS 2 / Grade 11',
    'SSS 3 / Grade 12',
  ]),
  schoolId: z.string().trim().min(1).max(100),
  password: z.string().min(10).max(128),
  confirmPassword: z.string().min(10).max(128),
  agreeTerms: z.literal(true),
}).strict().refine((data) => data.password === data.confirmPassword, {
  path: ['confirmPassword'],
  message: 'Passwords do not match.',
})

const registrationLimiter = {
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8' as const,
  legacyHeaders: false,
}

router.get('/schools/registration-options', async (_request, response, next) => {
  try {
    const result = await pool.query(
      'SELECT id, name FROM schools WHERE registration_enabled = TRUE ORDER BY name',
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ schools: result.rows })
  } catch (error) {
    next(error)
  }
})

router.post('/students', async (request, response, next) => {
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
      fullName, username, invitationCode, gradeLevel, schoolId, password,
    } = parsed.data
    const codeHash = createHash('sha256').update(invitationCode).digest('hex')
    const passwordHash = await bcrypt.hash(
      password,
      Number(process.env.BCRYPT_ROUNDS ?? 12),
    )
    const client = await pool.connect()

    try {
      await client.query('BEGIN')
      const invitation = await client.query(
        `SELECT id, school_id, expires_at, max_uses, uses
         FROM student_invitations
         WHERE code_hash = $1 AND school_id = $2
           AND revoked_at IS NULL AND expires_at > NOW()
         FOR UPDATE`,
        [codeHash, schoolId],
      )

      if (invitation.rowCount !== 1 ||
          invitation.rows[0].uses >= invitation.rows[0].max_uses) {
        await client.query('ROLLBACK')
        response.status(400).json({ message: 'The invitation code is invalid or expired.' })
        return
      }

      const userId = randomUUID()
      await client.query(
        `INSERT INTO users
          (id, school_id, full_name, username, password_hash, role, grade_level, status)
         VALUES ($1, $2, $3, LOWER($4), $5, 'student', $6, 'pending_activation')`,
        [userId, schoolId, fullName, username, passwordHash, gradeLevel],
      )
      await client.query(
        'UPDATE student_invitations SET uses = uses + 1 WHERE id = $1',
        [invitation.rows[0].id],
      )
      await client.query('COMMIT')
      response.status(201).json({
        message: 'Your registration was received. Account activation is still required.',
      })
    } catch (error) {
      await client.query('ROLLBACK')
      if (error instanceof Error && 'code' in error && error.code === '23505') {
        response.status(409).json({ message: 'That email address or username is already registered.' })
        return
      }
      throw error
    } finally {
      client.release()
    }
  } catch (error) {
    next(error)
  }
})

export { registrationLimiter }
export default router