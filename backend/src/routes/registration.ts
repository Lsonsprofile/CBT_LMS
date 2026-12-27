import { Router } from 'express'
import { randomInt } from 'node:crypto'
import bcrypt from 'bcrypt'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { pool } from '../config/database.js'
import { verifyGoogleIdentity, type VerifiedGoogleIdentity } from '../services/google-identity.js'

const router = Router()

const POLICY_VERSION = '2026-12-26'

const personNamePattern = /^[\p{L}\p{M}][\p{L}\p{M}'’.-]*(?:[ \t]+[\p{L}\p{M}][\p{L}\p{M}'’.-]*)*$/u
const locationPattern = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'’()&/-]*$/u

const personName = (label: string) => z.string().trim().min(1, label + ' is required.')
  .max(80)
  .regex(personNamePattern, 'Use letters and valid name separators such as spaces, hyphens or apostrophes.')
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid name.')

const optionalMiddleName = z.string().trim().max(80)
  .refine((value) => value === '' || personNamePattern.test(value), 'Enter a valid middle name.')
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid middle name.')
  .optional()
  .transform((value) => value || null)

const locationField = (label: string) => z.string().trim().min(2, label + ' must contain at least 2 characters.')
  .max(80, label + ' cannot exceed 80 characters.')
  .regex(locationPattern, 'Enter a valid ' + label.toLowerCase() + '.')

const optionalAddress = z.string().trim().max(200)
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid address.')
  .optional().default('')

const optionalPostalCode = z.string().trim().max(10)
  .regex(/^[A-Za-z0-9 -]{0,10}$/, 'Enter a valid postal code.')
  .optional().default('')

const optionalPhone = z.string().trim().max(32)
  .refine((value) => value === '' || (/^\+?[0-9 ()-]{7,32}$/.test(value) && (value.match(/[0-9]/g) ?? []).length >= 7), 'Enter a valid phone number with at least 7 digits.')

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
  country: locationField('Country'),
  state: locationField('State / Region'),
  city: locationField('City'),
  address: optionalAddress,
  postalCode: optionalPostalCode,
  website: z.string().trim().max(255, 'Website URL cannot exceed 255 characters.')
    .refine((value) => {
      if (!value) return true
      try {
        const url = new URL(value)
        return (url.protocol === 'https:' || url.protocol === 'http:') && Boolean(url.hostname)
      } catch {
        return false
      }
    }, 'Enter a valid website address beginning with http:// or https://.')
    .optional().default(''),
  firstName: personName('First name'),
  middleName: z.string().trim().max(80)
    .refine((value) => value === '' || personNamePattern.test(value), 'Enter a valid middle name.')
    // eslint-disable-next-line no-control-regex
    .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid middle name.')
    .optional().default(''),
  lastName: personName('Last name'),
  gender: z.enum(['Male', 'Female', 'Other']),
  jobTitle: z.string().trim().min(2, 'Job title must contain at least 2 characters.')
    .max(100, 'Job title cannot exceed 100 characters.')
    // eslint-disable-next-line no-control-regex
    .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid job title.'),
  mobileNumber: z.string().trim().min(7).max(32)
    .regex(/^\+?[0-9 ()-]{7,32}$/, 'Enter a valid mobile number.')
    .refine((value) => (value.match(/[0-9]/g) ?? []).length >= 7, 'Enter at least 7 digits.'),
  alternateMobileNumber: optionalPhone.optional().default(''),
  authMethod: z.enum(['google', 'kids_tech']),
  googleCredential: z.string().trim().min(1).max(10_000).optional(),
  username: z.string().trim().min(3).max(64)
    .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, numbers, dots, underscores or hyphens.').optional(),
  password: z.string().min(10).max(128).optional(),
  confirmPassword: z.string().min(10).max(128).optional(),
  termsVersion: z.literal(POLICY_VERSION),
  privacyVersion: z.literal(POLICY_VERSION),
  acceptableUseVersion: z.literal(POLICY_VERSION),
  agreeTerms: z.literal(true, { error: 'You must accept the Terms & Conditions, Privacy Policy and Acceptable Use Policy.' }),
}).strict().superRefine((data, context) => {
  if (data.authMethod === 'google') {
    if (!data.googleCredential || data.username || data.password || data.confirmPassword) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['googleCredential'], message: 'Complete Google authentication for this application.' })
    }
    return
  }
  if (data.googleCredential || !data.username || !data.password || !data.confirmPassword) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['username'], message: 'Enter a Keystech username and password.' })
    return
  }
  if (data.password !== data.confirmPassword) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['confirmPassword'], message: 'Passwords do not match.' })
  }
})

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
      const studentPin = String(randomInt(100000, 1000000))
      const studentPinHash = await bcrypt.hash(studentPin, Number(process.env.BCRYPT_ROUNDS ?? 12))
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query("SELECT set_config('app.current_school_id', $1, TRUE)", [schoolId])
        await client.query(
          `INSERT INTO users
            (school_id, first_name, middle_name, last_name, username, password_hash, student_pin_hash, role, status, password_changed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'student', 'active', NOW())`,
          [schoolId, firstName, middleName, lastName, username.toLowerCase(), passwordHash, studentPinHash],
        )
        await client.query('COMMIT')
        response.status(201).json({
          message: 'Your student account has been created. Keep your Student PIN in a safe place; it will be required when signing in from a new device.',
          studentPin,
        })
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
          message: 'Please check the School Admin application details.',
          errors: parsed.error.flatten().fieldErrors,
        })
        return
      }

      const data = parsed.data
      let googleIdentity: VerifiedGoogleIdentity | null = null
      let passwordHash: string | null = null

      if (data.authMethod === 'google') {
        try {
          googleIdentity = await verifyGoogleIdentity(data.googleCredential!)
        } catch {
          response.status(401).json({ message: 'Google sign-in failed or was cancelled. Choose an authentication method and try again.' })
          return
        }
      } else {
        const existingAccount = await pool.query(
          `SELECT user_id FROM find_school_admin_login_account($1)`,
          [data.username!.toLowerCase()],
        )
        if (existingAccount.rowCount) {
          response.status(409).json({ message: 'That Keystech username is already registered. Choose another username.' })
          return
        }
        passwordHash = await bcrypt.hash(data.password!, Number(process.env.BCRYPT_ROUNDS ?? 12))
      }

      try {
        await pool.query(
          `INSERT INTO school_admin_applications
            (country, state, city, address, postal_code, website,
             first_name, middle_name, last_name, gender, job_title,
             mobile_number, alternate_mobile_number, google_email, google_sub,
             auth_method, username, password_hash,
             terms_version, privacy_version, acceptable_use_version, policies_accepted_at,
             status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, NOW(), 'pending_approval')`,
          [
            data.country,
            data.state,
            data.city,
            data.address,
            data.postalCode,
            data.website || null,
            data.firstName,
            data.middleName,
            data.lastName,
            data.gender,
            data.jobTitle,
            data.mobileNumber,
            data.alternateMobileNumber,
            googleIdentity?.email ?? null,
            googleIdentity?.subject ?? null,
            data.authMethod,
            data.authMethod === 'kids_tech' ? data.username!.toLowerCase() : null,
            passwordHash,
            data.termsVersion,
            data.privacyVersion,
            data.acceptableUseVersion,
          ],
        )
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === '23505') {
          response.status(409).json({
            message: data.authMethod === 'google'
              ? 'This Google account already has a pending or approved School Admin application.'
              : 'That Keystech username is already registered or has a pending application. Choose another username.',
          })
          return
        }
        throw error
      }

      response.status(201).json({
        message: 'Your School Admin application has been saved. It will remain pending until Kids Tech Global reviews and approves it.',
      })
    } catch (error) {
      next(error)
    }
  },
)

router.post('/schools', (_request, response) => {
  response.status(403).json({ message: 'Only Kids Tech Platform Administrators can create schools.' })
})

export default router
