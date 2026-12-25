import { Router } from 'express'
import bcrypt from 'bcrypt'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { pool } from '../config/database.js'
import { verifyGoogleIdentity, type VerifiedGoogleIdentity } from '../services/google-identity.js'
import { getPrototypeSchools } from '../services/prototype-json-store.js'

const router = Router()

const personName = (label: string) => z.string().trim().min(1, `${label} is required.`)
  .max(80)
  .refine((value) => !/[\s-]/.test(value), 'Enter one word only. Spaces and hyphens are not allowed.')
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid name.')

const optionalMiddleName = z.string().trim().max(80)
  .refine((value) => value === '' || !/[\s-]/.test(value), 'Enter one word only. Spaces and hyphens are not allowed.')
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
  phoneNumber: z.string().trim().min(7).max(32)
    .regex(/^\+?[0-9 ()-]{7,32}$/, 'Enter a valid phone number.')
    .refine((value) => (value.match(/[0-9]/g) ?? []).length >= 7, 'Enter at least 7 digits.'),
  googleCredential: z.string().min(1).max(10_000),
  agreeTerms: z.literal(true),
}).strict()

const schoolAdminRegistrationSchema = z.object({
  schoolCode: z.string().regex(/^\\d{6}$/, 'Enter the six-digit school code.'),
  schoolName: z.string().trim().min(2).max(160),
  schoolType: z.string().trim().min(2).max(80),
  country: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(80),
  city: z.string().trim().min(2).max(80),
  address: z.string().trim().min(5).max(200),
  postalCode: z.string().trim().min(3).max(10).regex(/^[A-Za-z0-9 -]{3,10}$/),
  schoolPhone: z.string().trim().min(7).max(32).regex(/^\\+?[0-9 ()-]{7,32}$/),
  schoolEmail: z.string().trim().email().max(254),
  website: z.union([z.string().trim().url().max(255), z.literal('')]).optional().default(''),
  firstName: personName('First name'),
  middleName: personName('Middle name'),
  lastName: personName('Last name'),
  gender: z.enum(['Male', 'Female', 'Other', 'Prefer not to say']),
  jobTitle: z.string().trim().min(2).max(100),
  mobileNumber: z.string().trim().min(7).max(32)
    .regex(/^\\+?[0-9 ()-]{7,32}$/)
    .refine((value) => (value.match(/[0-9]/g) ?? []).length >= 7, 'Enter at least 7 digits.'),
  alternateMobileNumber: z.string().trim().min(7).max(32)
    .regex(/^\\+?[0-9 ()-]{7,32}$/)
    .refine((value) => (value.match(/[0-9]/g) ?? []).length >= 7, 'Enter at least 7 digits.'),
  googleCredential: z.string().min(1).max(10_000),
  agreeTerms: z.literal(true),
}).strict()

router.get('/schools/registration-options', async (_request, response, next) => {
  try {
    const result = await pool.query(
      `SELECT id, name, registration_enabled AS "registrationEnabled"
       FROM schools WHERE status = 'active' ORDER BY name`,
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
        `SELECT id FROM schools WHERE id = $1 AND registration_enabled = TRUE
         AND status = 'active'`,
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

      const { schoolId, firstName, middleName, lastName, phoneNumber, googleCredential } = parsed.data
      let googleIdentity: VerifiedGoogleIdentity
      try {
        googleIdentity = await verifyGoogleIdentity(googleCredential)
      } catch {
        response.status(401).json({ message: 'Verify your Google account before submitting the teacher application.' })
        return
      }
      const school = await pool.query("SELECT id FROM schools WHERE id = $1 AND status = 'active'", [schoolId])
      if (school.rowCount !== 1) {
        response.status(400).json({ message: 'Select a valid school.' })
        return
      }

      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query("SELECT set_config('app.current_school_id', $1, TRUE)", [schoolId])
        await client.query(
          `INSERT INTO users
            (school_id, first_name, middle_name, last_name, username, email, phone_number, password_hash, role, status, password_changed_at, google_sub)
           VALUES ($1, $2, $3, $4, $5, $5, $6, NULL, 'teacher', 'pending_approval', NOW(), $7)`,
          [schoolId, firstName, middleName, lastName, googleIdentity.email, phoneNumber, googleIdentity.subject],
        )
        await client.query('COMMIT')
        response.status(201).json({ message: 'Your teacher application has been submitted. Your school administrator must approve it before you can sign in.' })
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


router.post(
  '/school-admins',
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false }),
  async (request, response, next) => {
    try {
      const parsed = schoolAdminRegistrationSchema.safeParse(request.body)
      if (!parsed.success) {
        response.status(400).json({
          message: 'Please check the School Admin registration details.',
          errors: parsed.error.flatten().fieldErrors,
        })
        return
      }

      const { schoolId, firstName, middleName, lastName, phoneNumber, authMethod } = parsed.data
      let email: string | null = null
      let username: string
      let googleSubject: string | null = null
      let passwordHash: string | null = null

      if (authMethod === 'google') {
        try {
          const googleIdentity = await verifyGoogleIdentity(parsed.data.googleCredential!)
          email = googleIdentity.email.toLowerCase()
          username = email
          googleSubject = googleIdentity.subject
        } catch {
          response.status(401).json({ message: 'Verify your Google account before submitting the School Admin application.' })
          return
        }
      } else {
        username = parsed.data.username!.trim().toLowerCase()
        passwordHash = await bcrypt.hash(parsed.data.password!, Number(process.env.BCRYPT_ROUNDS ?? 12))
      }

      const school = await pool.query(
        "SELECT id FROM schools WHERE id = $1 AND status = 'active'",
        [schoolId],
      )
      if (school.rowCount !== 1) {
        response.status(400).json({ message: 'Select an active school.' })
        return
      }

      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query("SELECT set_config('app.current_school_id', $1, TRUE)", [schoolId])
        const created = await client.query(
          `INSERT INTO users
            (school_id, first_name, middle_name, last_name, username, email, phone_number,
             password_hash, role, status, password_changed_at, google_sub)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'school_admin', 'pending_approval', NOW(), $9)
           RETURNING id`,
          [schoolId, firstName, middleName, lastName, username, email, phoneNumber, passwordHash, googleSubject],
        )

        if (authMethod === 'kids_tech') {
          await client.query(
            `INSERT INTO admin_login_usernames (username, account_type, school_admin_user_id)
             VALUES ($1, 'school_admin', $2)`,
            [username, created.rows[0].id],
          )
        }

        await client.query('COMMIT')
        response.status(201).json({
          message: 'Your School Admin application has been submitted. You can sign in after Kids Tech approves your account.',
        })
      } catch (error) {
        await client.query('ROLLBACK')
        if (error instanceof Error && 'code' in error && error.code === '23505') {
          const databaseError = error as Error & { constraint?: string }
          if (databaseError.constraint === 'users_school_admin_global_phone_unique') {
            response.status(409).json({
              message: 'This phone number is already associated with a School Admin account on Kids Tech Global.',
            })
            return
          }
          response.status(409).json({
            message: authMethod === 'kids_tech'
              ? 'That username is already in use across Kids Tech Global. Choose another username.'
              : 'This Google account already has a School Admin application on Kids Tech Global.',
          })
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

router.post('/schools', (_request, response) => {
  response.status(403).json({ message: 'Only Kids Tech Platform Administrators can create schools.' })
})

export default routerrouter.post(
  '/school-admins',
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false }),
  async (request, response, next) => {
    try {
      const parsed = schoolAdminRegistrationSchema.safeParse(request.body)
      if (!parsed.success) {
        response.status(400).json({
          message: 'Please check the School Admin application details.',
          errors: parsed.error.flatten().fieldErrors,
        })
        return
      }

      const data = parsed.data
      const prototypeSchool = (await getPrototypeSchools()).find(
        (school) => school.schoolCode === data.schoolCode && school.registrationEnabled,
      )
      if (!prototypeSchool) {
        response.status(400).json({ message: 'That school code is invalid or registration is currently closed.' })
        return
      }
      if (prototypeSchool.name.trim().toLowerCase() !== data.schoolName.trim().toLowerCase()) {
        response.status(400).json({ message: 'The school name does not match the school code entered.' })
        return
      }

      let googleIdentity: VerifiedGoogleIdentity
      try {
        googleIdentity = await verifyGoogleIdentity(data.googleCredential)
      } catch {
        response.status(401).json({ message: 'Verify your Google account before submitting the School Admin application.' })
        return
      }

      const school = await pool.query(
        "SELECT id FROM schools WHERE id = $1 AND status = 'active'",
        [prototypeSchool.id],
      )
      if (school.rowCount !== 1) {
        response.status(400).json({ message: 'This school is not active for School Admin applications.' })
        return
      }

      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query("SELECT set_config('app.current_school_id', $1, TRUE)", [prototypeSchool.id])
        const created = await client.query(
          `INSERT INTO users
            (school_id, first_name, middle_name, last_name, username, email, phone_number,
             password_hash, role, status, password_changed_at, google_sub)
           VALUES ($1, $2, $3, $4, $5, $5, $6, NULL, 'school_admin', 'pending_approval', NOW(), $7)
           RETURNING id`,
          [
            prototypeSchool.id,
            data.firstName,
            data.middleName,
            data.lastName,
            googleIdentity.email,
            data.mobileNumber,
            googleIdentity.subject,
          ],
        )

        await client.query(
          `INSERT INTO school_admin_application_details
            (user_id, school_id, school_name, school_type, country, state, city, address,
             postal_code, school_phone, school_email, website, gender, job_title, alternate_mobile_number)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [
            created.rows[0].id,
            prototypeSchool.id,
            data.schoolName,
            data.schoolType,
            data.country,
            data.state,
            data.city,
            data.address,
            data.postalCode,
            data.schoolPhone,
            data.schoolEmail,
            data.website || null,
            data.gender,
            data.jobTitle,
            data.alternateMobileNumber,
          ],
        )

        await client.query('COMMIT')
        response.status(201).json({
          message: 'Your School Admin application has been submitted. It will remain pending until Kids Tech Global reviews and approves it.',
        })
      } catch (error) {
        await client.query('ROLLBACK')
        if (error instanceof Error && 'code' in error && error.code === '23505') {
          response.status(409).json({
            message: 'This Google account already has a School Admin application on Kids Tech Global.',
          })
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

router.post('/schools', (_request, response) => {
  response.status(403).json({ message: 'Only Kids Tech Platform Administrators can create schools.' })
})

export default router
