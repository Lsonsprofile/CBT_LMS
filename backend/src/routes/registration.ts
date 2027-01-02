import { Router } from 'express'
import { randomInt } from 'node:crypto'
import bcrypt from 'bcrypt'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { platformPool, pool } from '../config/database.js'
import { verifyGoogleIdentity, type VerifiedGoogleIdentity } from '../services/google-identity.js'
import { duplicateIdentityMessage, findSchoolAdminIdentityDuplicate, formatRegistrationName, insertSchoolAdminIdentity } from '../services/school-admin-identity.js'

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
  firstName: personName('First name').transform(formatRegistrationName),
  middleName: optionalMiddleName.transform((value) => value ? formatRegistrationName(value) : null),
  lastName: personName('Last name').transform(formatRegistrationName),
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
  firstName: personName('First name').transform(formatRegistrationName),
  middleName: optionalMiddleName.transform((value) => value ? formatRegistrationName(value) : null),
  lastName: personName('Last name').transform(formatRegistrationName),
  phoneNumber: z.string().trim().min(7).max(32)
    .regex(/^\+?[0-9 ()-]{7,32}$/, 'Enter a valid phone number.')
    .refine((value) => (value.match(/[0-9]/g) ?? []).length >= 7, 'Enter at least 7 digits.'),
  googleCredential: z.string().min(1).max(10_000),
  agreeTerms: z.literal(true),
}).strict()

const schoolAdminRegistrationSchema = z.object({
  schoolName: z.string().trim().min(2, 'School name must contain at least 2 characters.').max(160).transform(formatRegistrationName),
  contactEmail: z.string().trim().email('Enter a valid contact email address.').max(254).transform((value) => value.toLowerCase()),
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
  firstName: personName('First name').transform(formatRegistrationName),
  middleName: z.string().trim().max(80)
    .refine((value) => value === '' || personNamePattern.test(value), 'Enter a valid middle name.')
    // eslint-disable-next-line no-control-regex
    .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid middle name.')
    .optional().default('').transform((value) => value ? formatRegistrationName(value) : ''),
  lastName: personName('Last name').transform(formatRegistrationName),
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

      if (!platformPool) {
        response.status(503).json({ message: 'Student registration is not configured.' })
        return
      }
      const permissionAdmin = await platformPool.query<{ id: string }>(
        `SELECT id FROM public.platform_admins
         WHERE status = 'active'
         ORDER BY is_super_admin DESC, created_at ASC, id ASC
         LIMIT 1`,
      )
      const permissionAdminId = permissionAdmin.rows[0]?.id
      if (!permissionAdminId) {
        response.status(503).json({ message: 'Student registration is temporarily unavailable.' })
        return
      }

      const passwordHash = await bcrypt.hash(password, Number(process.env.BCRYPT_ROUNDS ?? 12))
      const studentPin = String(randomInt(100000, 1000000))
      const studentPinHash = await bcrypt.hash(studentPin, Number(process.env.BCRYPT_ROUNDS ?? 12))
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query("SELECT set_config('app.current_user_id', '', TRUE), set_config('app.current_school_id', $1, TRUE), set_config('app.current_membership_id', '', TRUE), set_config('app.registration_user_id', '', TRUE), set_config('app.registration_user_id', '', TRUE)", [schoolId])
        const student = await client.query<{ id: string }>(
          `INSERT INTO users
            (school_id, first_name, middle_name, last_name, username, password_hash, student_pin_hash, role, status, password_changed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'student', 'active', NOW())
           RETURNING id`,
          [schoolId, firstName, middleName, lastName, username.toLowerCase(), passwordHash, studentPinHash],
        )
        await client.query("SELECT set_config('app.registration_user_id', $1, TRUE)", [student.rows[0].id])
        await client.query(
          `INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
           SELECT $1, $2, role.id, 'active'
             FROM public.roles AS role
            WHERE role.key = 'student' AND role.school_id IS NULL
           ON CONFLICT (school_id, user_id) DO NOTHING`,
          [student.rows[0].id, schoolId],
        )
        await client.query(
          `INSERT INTO public.user_access_permissions (user_id, role, permissions, granted_by)
           VALUES ($1, 'student', jsonb_build_object('dashboard.view', TRUE, 'student.courses.view', TRUE, 'student.timetable.view', TRUE, 'profile.view', TRUE), $2)
           ON CONFLICT (user_id) DO NOTHING`,
          [student.rows[0].id, permissionAdminId],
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
        await client.query("SELECT set_config('app.current_user_id', '', TRUE), set_config('app.current_school_id', $1, TRUE), set_config('app.current_membership_id', '', TRUE), set_config('app.registration_user_id', '', TRUE)", [schoolId])
        const teacher = await client.query<{ id: string }>(
          `INSERT INTO users
            (school_id, first_name, middle_name, last_name, username, email, phone_number, password_hash, role, status, password_changed_at, google_sub)
           VALUES ($1, $2, $3, $4, $5, $5, $6, NULL, 'teacher', 'pending_approval', NOW(), $7)
           RETURNING id`,
          [schoolId, firstName, middleName, lastName, googleIdentity.email, phoneNumber, googleIdentity.subject],
        )
        await client.query("SELECT set_config('app.registration_user_id', $1, TRUE)", [teacher.rows[0].id])
        await client.query(
          `INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
           SELECT $1, $2, role.id, 'suspended'
             FROM public.roles AS role
            WHERE role.key = 'teacher' AND role.school_id IS NULL
           ON CONFLICT (school_id, user_id) DO NOTHING`,
          [teacher.rows[0].id, schoolId],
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


const schoolAdminIdentityCheckSchema = z.object({
  schoolName: z.string().trim().min(2).max(160),
  contactEmail: z.string().trim().email().max(254),
  country: locationField('Country'),
  state: locationField('State / Region'),
  city: locationField('City'),
  address: optionalAddress,
  mobileNumber: z.string().trim().min(7).max(32)
    .regex(/^\+?[0-9 ()-]{7,32}$/, 'Enter a valid mobile number.')
    .refine((value) => (value.match(/[0-9]/g) ?? []).length >= 7, 'Enter at least 7 digits.'),
  alternateMobileNumber: optionalPhone.optional().default(''),
  authMethod: z.enum(['google', 'kids_tech']),
  username: z.string().trim().min(3).max(64).regex(/^[A-Za-z0-9._-]+$/).optional(),
  googleCredential: z.string().trim().min(1).max(10_000).optional(),
}).strict().superRefine((data, context) => {
  if (data.authMethod === 'google' && !data.googleCredential) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['googleCredential'], message: 'Complete Google authentication first.' })
  }
  if (data.authMethod === 'kids_tech' && (!data.username || data.googleCredential)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['username'], message: 'Enter your Keystech username.' })
  }
})

const identityInput = (data: {
  schoolName: string
  contactEmail: string
  mobileNumber: string
  alternateMobileNumber: string
  username?: string
  country: string
  state: string
  city: string
  address: string
}) => ({
  email: data.contactEmail,
  phone: data.mobileNumber,
  alternatePhone: data.alternateMobileNumber,
  username: data.username ?? null,
  schoolName: data.schoolName,
  country: data.country,
  state: data.state,
  city: data.city,
  address: data.address,
})

router.post(
  '/school-admins/check-identity',
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false }),
  async (request, response, next) => {
    try {
      const parsed = schoolAdminIdentityCheckSchema.safeParse(request.body)
      if (!parsed.success) {
        response.status(400).json({ message: 'Complete the required identity details before continuing.', errors: parsed.error.flatten().fieldErrors })
        return
      }
      const data = parsed.data
      let verifiedEmail = data.contactEmail.toLowerCase()
      let googleSubject: string | null = null
      if (data.authMethod === 'google') {
        try {
          const identity = await verifyGoogleIdentity(data.googleCredential!)
          verifiedEmail = identity.email
          googleSubject = identity.subject
          if (data.contactEmail.toLowerCase() !== identity.email) {
            response.status(400).json({ message: 'Use the email address of the Google account you selected as your contact email.' })
            return
          }
        } catch {
          response.status(401).json({ message: 'Google sign-in could not be verified. Try again or choose Keystech authentication.' })
          return
        }
      }
      const client = await pool.connect()
      try {
        const duplicate = await findSchoolAdminIdentityDuplicate(client, identityInput({ ...data, contactEmail: verifiedEmail }))
        if (duplicate) {
          response.status(409).json({ message: duplicateIdentityMessage(duplicate), duplicate: true })
          return
        }
        if (googleSubject) {
          const googleMatch = await client.query(
            'SELECT auth_method FROM school_admin_identity_registry WHERE google_sub = $1 LIMIT 1',
            [googleSubject],
          )
          if (googleMatch.rowCount) {
            const method = googleMatch.rows[0].auth_method === 'kids_tech' ? 'Keystech' : 'Google'
            response.status(409).json({ message: `This School Admin account is already registered. Please sign in with ${method}.`, duplicate: true })
            return
          }
        }
      } finally {
        client.release()
      }
      response.setHeader('Cache-Control', 'no-store')
      response.json({ available: true, message: 'These registration details are available.' })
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
        if (data.contactEmail !== googleIdentity.email) {
          response.status(400).json({ message: 'Use the email address of the Google account you selected as your contact email.' })
          return
        }
      } else {
        passwordHash = await bcrypt.hash(data.password!, Number(process.env.BCRYPT_ROUNDS ?? 12))
      }

      const identity = identityInput({
        ...data,
        contactEmail: googleIdentity?.email ?? data.contactEmail,
      })
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const duplicate = await findSchoolAdminIdentityDuplicate(client, identity)
        if (duplicate) {
          await client.query('ROLLBACK')
          response.status(409).json({ message: duplicateIdentityMessage(duplicate), duplicate: true })
          return
        }
        if (googleIdentity) {
          const googleMatch = await client.query(
            'SELECT auth_method FROM school_admin_identity_registry WHERE google_sub = $1 LIMIT 1',
            [googleIdentity.subject],
          )
          if (googleMatch.rowCount) {
            await client.query('ROLLBACK')
            const method = googleMatch.rows[0].auth_method === 'kids_tech' ? 'Keystech' : 'Google'
            response.status(409).json({ message: `This School Admin account is already registered. Please sign in with ${method}.`, duplicate: true })
            return
          }
        }

        const application = await client.query<{ id: string }>(
          `INSERT INTO school_admin_applications
            (school_name, contact_email, country, state, city, address, postal_code, website,
             first_name, middle_name, last_name, gender, job_title,
             mobile_number, alternate_mobile_number, google_email, google_sub,
             auth_method, username, password_hash,
             terms_version, privacy_version, acceptable_use_version, policies_accepted_at, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
                   $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, NOW(), 'pending_approval')
           RETURNING id`,
          [
            data.schoolName,
            identity.email,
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
        await insertSchoolAdminIdentity(client, {
          ...identity,
          applicationId: application.rows[0].id,
          authMethod: data.authMethod,
          googleSubject: googleIdentity?.subject,
        })
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        if (error instanceof Error && 'code' in error && error.code === '23505') {
          const duplicate = await findSchoolAdminIdentityDuplicate(client, identity)
          response.status(409).json({
            message: duplicate
              ? duplicateIdentityMessage(duplicate)
              : 'These School Admin details are already registered. Please sign in or recover your existing account.',
            duplicate: true,
          })
          return
        }
        throw error
      } finally {
        client.release()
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
