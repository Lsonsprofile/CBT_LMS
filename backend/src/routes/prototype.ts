import { Router } from 'express'
import bcrypt from 'bcrypt'
import { randomBytes, randomUUID } from 'node:crypto'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import {
  createPrototypeStudent,
  findPrototypeStudent,
  getPrototypeSchools,
  type PrototypeStudent,
} from '../services/prototype-json-store.js'

const router = Router()

const personName = (label: string) => z.string().trim().min(1, `${label} is required.`)
  .max(80)
  .refine((value) => !/[\s-]/.test(value), 'Enter one word only. Spaces and hyphens are not allowed.')
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'Enter a valid name.')

const registrationSchema = z.object({
  schoolCode: z.string().regex(/^\d{6}$/, 'Enter the six-digit school code.'),
  firstName: personName('First name'),
  middleName: z.string().trim().max(80)
    .refine((value) => value === '' || !/[\s-]/.test(value), 'Enter one word only.')
    .optional()
    .transform((value) => value || null),
  lastName: personName('Last name'),
  className: z.string().trim().min(1, 'Class name is required.').max(80),
  gender: z.enum(['Male', 'Female', 'Other', 'Prefer not to say']),
  dateOfBirth: z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/, 'Enter a valid date of birth.')
    .refine((value) => {
      const date = new Date(`${value}T00:00:00.000Z`)
      return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
        && value <= new Date().toISOString().slice(0, 10)
    }, 'Date of birth cannot be in the future.'),
  address: z.string().trim().min(3).max(200),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().max(80).optional().default(''),
  zipCode: z.string().trim().min(3).max(12).regex(/^[A-Za-z0-9 -]+$/),
  mobileNumber: z.string().trim().min(7).max(32).regex(/^\\+?[0-9 ()-]{7,32}$/)
    .refine((value) => (value.match(/[0-9]/g) ?? []).length >= 7),
  alternateMobileNumber: z.string().trim().min(7).max(32).regex(/^\\+?[0-9 ()-]{7,32}$/)
    .refine((value) => (value.match(/[0-9]/g) ?? []).length >= 7),
  phone: z.string().trim().min(7).max(32).regex(/^\\+?[0-9 ()-]{7,32}$/)
    .refine((value) => (value.match(/[0-9]/g) ?? []).length >= 7),
  email: z.string().trim().email().max(254),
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

const loginSchema = z.object({
  schoolId: z.string().uuid(),
  username: z.string().trim().min(3).max(64),
  password: z.string().min(1).max(128),
}).strict()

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

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many login attempts. Try again later.' },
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

    const passwordHash = await bcrypt.hash(parsed.data.password, Number(process.env.BCRYPT_ROUNDS ?? 12))
    const student: PrototypeStudent = {
      id: randomUUID(),
      schoolId: school.id,
      firstName: parsed.data.firstName,
      middleName: parsed.data.middleName,
      lastName: parsed.data.lastName,
      className: parsed.data.className,
      gender: parsed.data.gender,
      dateOfBirth: parsed.data.dateOfBirth,
      address: parsed.data.address,
      city: parsed.data.city,
      state: parsed.data.state,
      zipCode: parsed.data.zipCode,
      mobileNumber: parsed.data.mobileNumber,
      alternateMobileNumber: parsed.data.alternateMobileNumber,
      phone: parsed.data.phone,
      email: parsed.data.email.toLowerCase(),
      username: parsed.data.username.toLowerCase(),
      passwordHash,
      role: 'student',
      status: 'active',
      createdAt: new Date().toISOString(),
    }

    const result = await createPrototypeStudent(student)
    if (result === 'duplicate') {
      response.status(409).json({ message: 'That username is already registered at this school.' })
      return
    }

    response.status(201).json({ message: 'Student account created. You can now sign in.' })
  } catch (error) {
    next(error)
  }
})

router.post('/students/login', loginLimiter, async (request, response, next) => {
  try {
    const parsed = loginSchema.safeParse(request.body)
    if (!parsed.success) {
      response.status(400).json({ message: 'Enter your school, username and password.' })
      return
    }

    const school = (await getPrototypeSchools()).find((item) => item.id === parsed.data.schoolId)
    const student = school
      ? await findPrototypeStudent(parsed.data.schoolId, parsed.data.username.trim().toLowerCase())
      : null

    if (!student || student.status !== 'active'
      || !(await bcrypt.compare(parsed.data.password, student.passwordHash))) {
      response.status(401).json({ message: 'Invalid school or sign-in details.' })
      return
    }

    const session = {
      token: randomBytes(32).toString('base64url'),
      user: {
        id: student.id,
        schoolId: student.schoolId,
        firstName: student.firstName,
        middleName: student.middleName,
        lastName: student.lastName,
        username: student.username,
        role: 'student' as const,
      },
      expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
    }

    response.setHeader('Cache-Control', 'no-store')
    response.json({ message: 'Signed in successfully.', session })
  } catch (error) {
    next(error)
  }
})

export default router
