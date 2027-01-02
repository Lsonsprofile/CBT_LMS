import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import bcrypt from 'bcrypt'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { platformPool, pool, withSchoolTransaction } from '../config/database.js'

const router = Router()

const formatPersonName = (value: string): string => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en')
  .replace(/(^|[\s'’-])([\p{L}])/gu, (_match, separator: string, letter: string) =>
    separator + letter.toLocaleUpperCase('en'))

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
  firstName: personName('First name').transform(formatPersonName),
  middleName: optionalPersonName.optional().default('').transform((value) => value ? formatPersonName(value) : null),
  lastName: personName('Last name').transform(formatPersonName),
  gender: z.enum(['Male', 'Female', 'Other']),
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
    const result = await pool.query(
      `SELECT id, name, registration_enabled AS "registrationEnabled"
       FROM schools
       WHERE status = 'active' AND registration_enabled = TRUE
       ORDER BY name`,
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ schools: result.rows })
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
    const result = await pool.query(
      `SELECT id, name FROM schools
       WHERE school_code = $1 AND status = 'active' AND registration_enabled = TRUE
       LIMIT 1`,
      [parsed.data.schoolCode],
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'That school code is invalid or registration is currently closed.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({ message: 'School code verified.', school: { id: result.rows[0].id, name: result.rows[0].name } })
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

    const schoolRecord = await pool.query<{ id: string }>(
      `SELECT id FROM schools
       WHERE school_code = $1 AND status = 'active' AND registration_enabled = TRUE
       LIMIT 1`,
      [parsed.data.schoolCode],
    )
    if (schoolRecord.rowCount !== 1) {
      response.status(400).json({ message: 'This school is not currently accepting student registrations.' })
      return
    }
    const schoolId = schoolRecord.rows[0].id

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

    const passwordHash = await bcrypt.hash(parsed.data.password, Number(process.env.BCRYPT_ROUNDS ?? 12))
    const studentId = randomUUID()
    try {
      await withSchoolTransaction(schoolId, async (client) => {
        // Capture the exact transaction-local identity and registration-policy
        // predicate before INSERT. If RLS rejects the row, this lets us
        // distinguish a request-context mismatch from a database policy issue
        // without logging student data or weakening row-level security.
        const registrationContext = await client.query<{
          database_name: string
          runtime_role: string
          current_user_id: string | null
          current_school_id: string | null
          inserted_school_id: string
          rls_active: boolean
          school_eligible: boolean
          registration_policy_check: boolean
        }>(
          `SELECT
             current_database() AS database_name,
             current_user AS runtime_role,
             app.current_user_id() AS current_user_id,
             app.current_school_id() AS current_school_id,
             $1::uuid AS inserted_school_id,
             row_security_active('public.users'::regclass) AS rls_active,
             EXISTS (
               SELECT 1
               FROM public.schools AS school
               WHERE school.id = $1::uuid
                 AND school.status = 'active'
                 AND school.registration_enabled = TRUE
             ) AS school_eligible,
             (
               app.current_user_id() IS NULL
               AND $1::uuid = app.current_school_id()
               AND 'student' = 'student'
               AND 'active' = 'active'
               AND EXISTS (
                 SELECT 1
                 FROM public.schools AS school
                 WHERE school.id = $1::uuid
                   AND school.status = 'active'
                   AND school.registration_enabled = TRUE
               )
             ) AS registration_policy_check`,
          [schoolId],
        )

        try {
          await client.query(
            `INSERT INTO public.users
              (id, school_id, first_name, middle_name, last_name, username, password_hash,
               profile_data, role, status, password_changed_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'student', 'active', NOW())`,
            [
              studentId,
              schoolId,
              parsed.data.firstName,
              parsed.data.middleName,
              parsed.data.lastName,
              parsed.data.username.toLowerCase(),
              passwordHash,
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
        } catch (error) {
          const databaseError = error as {
            code?: string
            schema?: string
            table?: string
            constraint?: string
            routine?: string
          }
          console.error('Student registration users INSERT failed', {
            ...registrationContext.rows[0],
            postgres_code: databaseError.code ?? null,
            postgres_schema: databaseError.schema ?? null,
            postgres_table: databaseError.table ?? null,
            postgres_constraint: databaseError.constraint ?? null,
            postgres_routine: databaseError.routine ?? null,
          })
          throw error
        }
        await client.query("SELECT set_config('app.registration_user_id', $1, TRUE)", [studentId])

        const membershipContext = await client.query<{
          database_name: string
          runtime_role: string
          current_user_id: string | null
          current_school_id: string | null
          registration_user_matches: boolean
          student_role_id: string | null
          membership_helper_valid: boolean | null
          membership_policy_check: boolean
          membership_rls_active: boolean
          membership_insert_privilege: boolean
          membership_policies: Array<{
            policy_name: string
            permissive: string
            command: string
            roles: string[]
            using_expression: string | null
            check_expression: string | null
          }> | null
        }>(
          `SELECT
             current_database() AS database_name,
             current_user AS runtime_role,
             app.current_user_id() AS current_user_id,
             app.current_school_id() AS current_school_id,
             NULLIF(current_setting('app.registration_user_id', TRUE), '')::uuid = $1::uuid
               AS registration_user_matches,
             role.id AS student_role_id,
             CASE WHEN role.id IS NOT NULL THEN
               app.is_registration_membership_valid($1::uuid, $2::uuid, role.id, 'active')
             ELSE NULL END AS membership_helper_valid,
             (
               app.current_user_id() IS NULL
               AND $2::uuid = app.current_school_id()
               AND NULLIF(current_setting('app.registration_user_id', TRUE), '')::uuid = $1::uuid
               AND role.id IS NOT NULL
               AND app.is_registration_membership_valid($1::uuid, $2::uuid, role.id, 'active')
             ) AS membership_policy_check,
             row_security_active('public.school_memberships'::regclass)
               AS membership_rls_active,
             has_table_privilege(current_user, 'public.school_memberships', 'INSERT')
               AS membership_insert_privilege,
             (
               SELECT json_agg(json_build_object(
                 'policy_name', policy.polname,
                 'permissive', CASE WHEN policy.polpermissive THEN 'PERMISSIVE' ELSE 'RESTRICTIVE' END,
                 'command', CASE policy.polcmd
                   WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT'
                   WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' ELSE 'ALL' END,
                 'roles', ARRAY(
                   SELECT CASE WHEN role_oid = 0 THEN 'PUBLIC' ELSE pg_roles.rolname END
                   FROM unnest(policy.polroles) AS role_oid
                   LEFT JOIN pg_roles ON pg_roles.oid = role_oid
                 ),
                 'using_expression', pg_get_expr(policy.polqual, policy.polrelid),
                 'check_expression', pg_get_expr(policy.polwithcheck, policy.polrelid)
               ))
               FROM pg_policy AS policy
               WHERE policy.polrelid = 'public.school_memberships'::regclass
             ) AS membership_policies
           FROM (SELECT 1) AS seed
           LEFT JOIN public.roles AS role
             ON role.key = 'student' AND role.school_id IS NULL
           LIMIT 1`,
          [studentId, schoolId],
        )

        try {
          await client.query(
            `INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
             SELECT $1, $2, role.id, 'active'
               FROM public.roles AS role
              WHERE role.key = 'student' AND role.school_id IS NULL
             ON CONFLICT (school_id, user_id) DO NOTHING`,
            [studentId, schoolId],
          )
        } catch (error) {
          const databaseError = error as {
            code?: string
            schema?: string
            table?: string
            constraint?: string
            routine?: string
          }
          console.error('Student registration school_memberships INSERT failed', {
            ...membershipContext.rows[0],
            postgres_code: databaseError.code ?? null,
            postgres_schema: databaseError.schema ?? null,
            postgres_table: databaseError.table ?? null,
            postgres_constraint: databaseError.constraint ?? null,
            postgres_routine: databaseError.routine ?? null,
          })
          throw error
        }
        await client.query(
          `INSERT INTO public.user_access_permissions (user_id, role, permissions, granted_by)
           VALUES ($1, 'student', jsonb_build_object('dashboard.view', TRUE, 'student.courses.view', TRUE, 'student.timetable.view', TRUE, 'profile.view', TRUE), $2)
           ON CONFLICT (user_id) DO NOTHING`,
          [studentId, permissionAdminId],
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
      message: 'Student account created. You can now sign in using your school code, username and password.',
    })
  } catch (error) {
    next(error)
  }
})


export default router
