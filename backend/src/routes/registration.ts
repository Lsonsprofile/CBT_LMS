import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHmac } from 'node:crypto'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { pool } from '../config/database.js'

const router = Router()

const studentRegistrationSchema = z.object({
  schoolId: z.string().uuid(),
  username: z.string().trim().min(3).max(64)
    .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, numbers, dots, underscores or hyphens.'),
  password: z.string().min(10).max(128),
  confirmPassword: z.string().min(10).max(128),
  agreeTerms: z.literal(true),
}).strict().refine((data) => data.password === data.confirmPassword, {
  path: ['confirmPassword'],
  message: 'Passwords do not match.',
})

const teacherRegistrationSchema = z.object({
  schoolId: z.string().uuid(),
  fullName: z.string().trim().min(2).max(120)
    .refine((value) => !/[\\u0000-\\u001F\\u007F]/.test(value), 'Invalid name.'),
  email: z.string().trim().email().max(254),
  phoneNumber: z.string().trim().min(7).max(32)
    .regex(/^\\+?[0-9 ()-]{7,32}$/, 'Enter a valid phone number.')
    .refine((value) => (value.match(/[0-9]/g) ?? []).length >= 7, 'Enter at least 7 digits.'),
  registrationCode: z.string().trim().min(12).max(100),
  password: z.string().min(10).max(128),
  confirmPassword: z.string().min(10).max(128),
  agreeTerms: z.literal(true),
}).strict().refine((data) => data.password === data.confirmPassword, {
  path: ['confirmPassword'],
  message: 'Passwords do not match.',
})

function hashTeacherRegistrationCode(code: string): string {
  const secret = process.env.TEACHER_REGISTRATION_HMAC_SECRET
  if (!secret || secret.length < 32) {
    throw new Error('TEACHER_REGISTRATION_HMAC_SECRET must contain at least 32 characters.')
  }
  return createHmac('sha256', secret).update(code).digest('hex')
}

router.get('/schools/registration-options', async (_request, response, next) => {
  try {
    const result = await pool.query(
      'SELECT id, slug, name, registration_enabled AS "registrationEnabled" FROM schools ORDER BY name',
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
      const parsed = studentRegistrationSchema.safeParse(request.body)
      if (!parsed.success) {
        response.status(400).json({
          message: 'Please check the registration details.',
          errors: parsed.error.flatten().fieldErrors,
        })
        return
      }

      const { schoolId, username, password } = parsed.data
      const school = await pool.query(
        'SELECT id FROM schools WHERE id = $1 AND registration_enabled = TRUE',
        [schoolId],
      )
      if (school.rowCount !== 1) {
        response.status(400).json({ message: 'This school is not currently accepting student registrations.' })
        return
      }

      const passwordHash = await bcrypt.hash(password, Number(process.env.BCRYPT_ROUNDS ?? 12))
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query("SELECT set_config('app.current_school_id', $1, TRUE)", [schoolId])
        await client.query(
          `INSERT INTO users
            (school_id, username, password_hash, role, status, password_changed_at)
           VALUES ($1, $2, $3, 'student', 'active', NOW())`,
          [schoolId, username.toLowerCase(), passwordHash],
        )
        await client.query('COMMIT')
        response.status(201).json({ message: 'Your student account has been created. You can now sign in.' })
      } catch (error) {
        await client.query('ROLLBACK')
        if (error instanceof Error && 'code' in error && error.code === '23505') {
          response.status(409).json({ message: 'That username is already registered in this school.' })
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

router.post(
  '/teachers',
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false }),
  async (request, response, next) => {
    try {
      const parsed = teacherRegistrationSchema.safeParse(request.body)
      if (!parsed.success) {
        response.status(400).json({
          message: 'Please check the teacher registration details.',
          errors: parsed.error.flatten().fieldErrors,
        })
        return
      }

      const { schoolId, fullName, email, phoneNumber, registrationCode, password } = parsed.data
      const school = await pool.query('SELECT id FROM schools WHERE id = $1', [schoolId])
      if (school.rowCount !== 1) {
        response.status(400).json({ message: 'Select a valid school.' })
        return
      }

      const codeHash = hashTeacherRegistrationCode(registrationCode)
      const passwordHash = await bcrypt.hash(password, Number(process.env.BCRYPT_ROUNDS ?? 12))
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const claim = await client.query(
          'SELECT code_id, school_id FROM claim_teacher_registration_code($1, $2)',
          [schoolId, codeHash],
        )
        if (claim.rowCount !== 1) {
          await client.query('ROLLBACK')
          response.status(400).json({ message: 'The teacher registration code is invalid, expired, revoked or fully used.' })
          return
        }

        await client.query("SELECT set_config('app.current_school_id', $1, TRUE)", [schoolId])
        await client.query(
          `INSERT INTO users
            (school_id, full_name, username, email, phone_number, password_hash, role, status, password_changed_at)
           VALUES ($1, $2, $3, $3, $4, $5, 'teacher', 'active', NOW())`,
          [schoolId, fullName, email.toLowerCase(), phoneNumber, passwordHash],
        )
        await client.query('COMMIT')
        response.status(201).json({ message: 'Your teacher account has been created. You can now sign in.' })
      } catch (error) {
        await client.query('ROLLBACK')
        if (error instanceof Error && 'code' in error && error.code === '23505') {
          response.status(409).json({ message: 'That email address is already registered in this school.' })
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
