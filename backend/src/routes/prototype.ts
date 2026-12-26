import { Router } from 'express'
import { randomInt } from 'node:crypto'
import bcrypt from 'bcrypt'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { pool, withSchoolTransaction } from '../config/database.js'
import { getPrototypeSchools } from '../services/prototype-json-store.js'

const router = Router()

const personNamePattern = /^[\p{L}\p{M}][\p{L}\p{M}'’.-]*(?:[ \t]+[\p{L}\p{M}][\p{L}\p{M}'’.-]*)*$/u
const locationPattern = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'’()&/-]*$/u

const personName = (label: string) => z.string().trim().min(1, label + ' is required.')
  .max(80)
  .regex(personNamePattern, 'Use letters and valid name separators such as spaces, hyphens or apostrophes.')
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid name.')

const optionalPersonName = z.string().trim().max(80)
  .refine((value) => value === '' || personNamePattern.test(value), 'Enter a valid middle name.')
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid middle name.')

const locationField = (label: string) => z.string().trim().min(2, label + ' must contain at least 2 characters.')
  .max(80, label + ' cannot exceed 80 characters.')
  .regex(locationPattern, 'Enter a valid ' + label.toLowerCase() + '.')

const optionalPhone = z.string().trim().max(32)
  .refine((value) => value === '' || (/^\+?[0-9 ()-]{7,32}$/.test(value) && (value.match(/[0-9]/g) ?? []).length >= 7), 'Enter a valid phone number with at least 7 digits.')

const registrationSchema = z.object({
  schoolCode: z.string().regex(/^\d{6}$/, 'Enter the six-digit school code.'),
  firstName: personName('First name'),
  middleName: optionalPersonName.optional().default('').transform((value) => value || null),
  lastName: personName('Last name'),
  gender: z.enum(['Male', 'Female', 'Other', 'Prefer not to say']),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date of birth.')
    .refine((value) => {
      const date = new Date(`${value}T00:00:00.000Z`)
      return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
        && value <= new Date().toISOString().slice(0, 10)
    }, 'Date of birth cannot be in the future.'),
  address: z.string().trim().max(200)
    // eslint-disable-next-line no-control-regex
    .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid address.')
    .optional().default(''),
  city: locationField('City'),
  state: locationField('State'),
  zipCode: z.string().trim().min(3, 'Enter a postal code with at least 3 characters.').max(10, 'Postal code cannot exceed 10 characters.').regex(/^[A-Za-z0-9 -]{3,10}$/, 'Enter 3–10 letters or numbers. Spaces and hyphens are allowed.'),
  mobileNumber: optionalPhone.optional().default(''),
  alternateMobileNumber: optionalPhone.optional().default(''),
  username: z.string().trim().min(3, 'Username must contain at least 3 characters.').max(64, 'Username cannot exceed 64 characters.')
    .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, numbers, dots, underscores or hyphens.'),
  confirmUsername: z.string().trim().min(3).max(64)
    .regex(/^[A-Za-z0-9._-]+$/, 'Enter the same valid username again.'),
  password: z.string().min(10, 'Password must contain at least 10 characters.').max(128, 'Password cannot exceed 128 characters.'),
  confirmPassword: z.string().min(10).max(128),
  agreeTerms: z.literal(true, { error: 'You must accept the account terms.' }),
}).strict()
  .refine((data) => data.username.toLowerCase() === data.confirmUsername.toLowerCase(), {
    path: ['confirmUsername'],
    message: 'Usernames do not match.',
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match.',
  })

const registrationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
})

const schoolCodeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many school code attempts. Try again later.' },
})

router.get('/schools', async (_request, response, next) => {
  try {
    const schools = (await getPrototypeSchools())
      .filter((school) => school.registrationEnabled)
      .map(({ id, name, registrationEnabled }) => ({ id, name, registrationEnabled }))
    response.setHeader('Cache-Control', 'no-store')
    response.json({ schools })
  } catch (error) {
    next(error)
  }
})

router.post('/schools/verify-code', schoolCodeLimiter, async (request, response, next) => {
  const parsed = z.object({ schoolCode: z.string().regex(/^\d{6}$/) }).strict().safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Enter a valid six-digit school code.' })
    return
  }
  try {
    const school = (await getPrototypeSchools()).find(
      (item) => item.schoolCode === parsed.data.schoolCode && item.registrationEnabled,
    )
    if (!school) {
      response.status(404).json({ message: 'That school code is invalid or registration is currently closed.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({ message: 'School code verified.', school: { name: school.name } })
  } catch (error) {
    next(error)
  }
})

router.post('/students/register', registrationLimiter, async (request, response, next) => {
  try {
    const parsed = registrationSchema.safeParse(request.body)
    if (!parsed.success) {
      response.status(400).json({
        message: 'Please check the registration details.',
        errors: parsed.error.flatten().fieldErrors,
      })
      return
    }

    const schools = await getPrototypeSchools()
    const school = schools.find(
      (item) => item.schoolCode === parsed.data.schoolCode && item.registrationEnabled,
    )
    if (!school) {
      response.status(400).json({ message: 'This school is not currently accepting student registrations.' })
      return
    }

    const schoolRecord = await pool.query(
      `SELECT id FROM schools
       WHERE id = $1 AND status = 'active' AND registration_enabled = TRUE`,
      [school.id],
    )
    if (schoolRecord.rowCount !== 1) {
      response.status(400).json({ message: 'This school is not currently accepting student registrations.' })
      return
    }

    const passwordHash = await bcrypt.hash(parsed.data.password, Number(process.env.BCRYPT_ROUNDS ?? 12))
    const studentPin = String(randomInt(100000, 1000000))
    const studentPinHash = await bcrypt.hash(studentPin, Number(process.env.BCRYPT_ROUNDS ?? 12))
    try {
      await withSchoolTransaction(school.id, async (client) => {
        await client.query(
          `INSERT INTO users
            (school_id, first_name, middle_name, last_name, username, password_hash, student_pin_hash,
             profile_data, role, status, password_changed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'student', 'active', NOW())`,
          [
            school.id,
            parsed.data.firstName,
            parsed.data.middleName,
            parsed.data.lastName,
            parsed.data.username.toLowerCase(),
            passwordHash,
            studentPinHash,
            JSON.stringify({
              gender: parsed.data.gender,
              dateOfBirth: parsed.data.dateOfBirth,
              address: parsed.data.address,
              city: parsed.data.city,
              state: parsed.data.state,
              zipCode: parsed.data.zipCode,
              mobileNumber: parsed.data.mobileNumber,
              alternateMobileNumber: parsed.data.alternateMobileNumber,
            }),
          ],
        )
      })
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === '23505') {
        response.status(409).json({ message: 'That username is already registered at this school.' })
        return
      }
      throw error
    }

    response.status(201).json({
      message: 'Student account created. Keep your Student PIN in a safe place; it will be required when signing in from a new device.',
      studentPin,
    })
  } catch (error) {
    next(error)
  }
})


export default router
