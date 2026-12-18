import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createHmac } from 'node:crypto'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { platformPool, pool } from '../config/database.js'

const router = Router()

const personName = (label: string) => z.string().trim().min(1, `${label} is required.`)
  .max(80)
  .refine((value) => value.split(/\s+/).length <= 2, 'Enter no more than two words.')
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid name.')

const optionalMiddleName = z.string().trim().max(80)
  .refine((value) => value === '' || value.split(/\s+/).length <= 2, 'Enter no more than two words.')
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid middle name.')
  .optional()
  .transform((value) => value || null)

const studentRegistrationSchema = z.object({
  schoolId: z.string().uuid(),
  firstName: personName('First name'),
  middleName: optionalMiddleName,
  lastName: personName('Last name'),
  username: z.string().trim().min(3).max(64)
    .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, numbers, dots, underscores or hyphens.'),
  confirmUsername: z.string().trim().min(3).max(64),
  password: z.string().min(10).max(128),
  confirmPassword: z.string().min(10).max(128),
  agreeTerms: z.literal(true),
}).strict()
  .refine((data) => data.username.toLowerCase() === data.confirmUsername.toLowerCase(), {
    path: ['confirmUsername'],
    message: 'Usernames do not match.',
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match.',
  })

const teacherRegistrationSchema = z.object({
  schoolId: z.string().uuid(),
  firstName: personName('First name'),
  middleName: optionalMiddleName,
  lastName: personName('Last name'),
  email: z.string().trim().email().max(254),
  phoneNumber: z.string().trim().min(7).max(32)
    .regex(/^\+?[0-9 ()-]{7,32}$/, 'Enter a valid phone number.')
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

      const { schoolId, firstName, middleName, lastName, username, password } = parsed.data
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
            (school_id, first_name, middle_name, last_name, username, password_hash, role, status, password_changed_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'student', 'active', NOW())`,
          [schoolId, firstName, middleName, lastName, username.toLowerCase(), passwordHash],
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

      const { schoolId, firstName, middleName, lastName, email, phoneNumber, registrationCode, password } = parsed.data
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
            (school_id, first_name, middle_name, last_name, username, email, phone_number, password_hash, role, status, password_changed_at)
           VALUES ($1, $2, $3, $4, $5, $5, $6, $7, 'teacher', 'active', NOW())`,
          [schoolId, firstName, middleName, lastName, email.toLowerCase(), phoneNumber, passwordHash],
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


const schoolAdminRegistrationSchema = z.object({
  schoolName: z.string().trim().min(2).max(160)
    // eslint-disable-next-line no-control-regex
    .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid school name.'),
  firstName: personName('First name'),
  middleName: optionalMiddleName,
  lastName: personName('Last name'),
  email: z.string().trim().email().max(254),
  phoneNumber: z.string().trim().min(7).max(32)
    .regex(/^\+?[0-9 ()-]{7,32}$/, 'Enter a valid phone number.')
    .refine((value) => (value.match(/[0-9]/g) ?? []).length >= 7, 'Enter at least 7 digits.'),
  schoolCreationCode: z.string().trim().regex(/^\d{7}$/, 'Enter the seven-digit school creation code.'),
  password: z.string().min(10).max(128),
  confirmPassword: z.string().min(10).max(128),
  agreeTerms: z.literal(true),
}).strict().refine((data) => data.password === data.confirmPassword, {
  path: ['confirmPassword'],
  message: 'Passwords do not match.',
})

function hashSchoolCreationCode(code: string): string {
  const secret = process.env.SCHOOL_CREATION_HMAC_SECRET
  if (!secret || secret.length < 32) {
    throw new Error('SCHOOL_CREATION_HMAC_SECRET must contain at least 32 characters.')
  }
  return createHmac('sha256', secret).update(code).digest('hex')
}

function createSchoolSlug(name: string): string {
  const slug = name.normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '')

  return slug || 'school'
}

router.post(
  '/schools',
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false }),
  async (request, response, next) => {
    try {
      const parsed = schoolAdminRegistrationSchema.safeParse(request.body)
      if (!parsed.success) {
        response.status(400).json({
          message: 'Please check the school administrator registration details.',
          errors: parsed.error.flatten().fieldErrors,
        })
        return
      }

      if (!platformPool) {
        response.status(503).json({ message: 'School registration is temporarily unavailable.' })
        return
      }

      const {
        schoolName, firstName, middleName, lastName, email, phoneNumber,
        schoolCreationCode, password,
      } = parsed.data

      const codeHash = hashSchoolCreationCode(schoolCreationCode)
      const passwordHash = await bcrypt.hash(password, Number(process.env.BCRYPT_ROUNDS ?? 12))
      const slug = createSchoolSlug(schoolName)

      const result = await platformPool.query(
        `SELECT school_id AS id, school_slug AS slug, admin_user_id AS "adminUserId"
         FROM create_school_with_admin($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          codeHash,
          schoolName,
          slug,
          firstName,
          middleName,
          lastName,
          email.toLowerCase(),
          phoneNumber,
          passwordHash,
        ],
      )

      if (result.rowCount !== 1) {
        response.status(400).json({
          message: 'The school creation code is invalid, expired, revoked or already used.',
        })
        return
      }

      response.status(201).json({
        message: 'Your school and administrator account have been created. You can now sign in.',
        school: { id: result.rows[0].id, name: schoolName, slug: result.rows[0].slug },
        administrator: { id: result.rows[0].adminUserId, email: email.toLowerCase(), role: 'school_admin' },
      })
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === '23505') {
        response.status(409).json({
          message: 'A school with a similar name or this administrator email already exists. Contact support if you need help.',
        })
        return
      }
      next(error)
    }
  },
)


export default router
