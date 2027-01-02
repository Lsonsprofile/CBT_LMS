import { Router } from 'express'
import nodemailer from 'nodemailer'
import bcrypt from 'bcrypt'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { pool, platformPool, createAuthSession, withMembershipTransaction, withPlatformAdminTransaction, withPlatformAdminSchoolTransaction, isV2DatabaseNotReady } from '../config/database.js'
import { userHasPermission } from '../middleware/user-permissions.js'
import { requirePlatformAdmin, requireSuperAdmin, requirePlatformPermission } from '../middleware/platform-auth.js'
import { verifyGoogleIdentity } from '../services/google-identity.js'

const router = Router()
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex')
const acceptLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false })
const teacherLoginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: 'draft-8', legacyHeaders: false })

const inviteSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(254),
}).strict()

const assignmentSchema = z.object({
  schoolId: z.string().uuid().nullable(),
  isClassTeacher: z.boolean(),
  classId: z.string().uuid().nullable(),
}).strict().refine((value) => value.isClassTeacher
  ? Boolean(value.schoolId && value.classId)
  : value.classId === null, {
  message: 'A Class Teacher must be assigned to a school and a class.',
})

function escapeHtml(value: string): string {
  const entities: Record<string, string> = {
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }
  return value.replace(/[&<>"']/g, (character) => entities[character] ?? character)
}

function getMailer() {
  const host = process.env.SMTP_HOST
  const user = process.env.SMTP_USER
  const pass = process.env.SMTP_PASSWORD
  const from = process.env.SMTP_FROM ?? process.env.EMAIL_FROM
  if (!host || !user || !pass || !from) return null
  return {
    from,
    transport: nodemailer.createTransport({
      host,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE === 'true',
      auth: { user, pass },
    }),
  }
}

// Platform Admin: invite a teacher without selecting a school.
router.post('/invitations', requirePlatformAdmin, requireSuperAdmin, async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const parsed = inviteSchema.safeParse(request.body)
  if (!parsed.success) return response.status(400).json({ message: 'Enter the teacher name and a valid email address.' })
  const mailer = getMailer()

  const email = parsed.data.email.toLowerCase()
  const safeFirstName = escapeHtml(parsed.data.firstName)
  const token = randomBytes(32).toString('base64url')
  const hash = tokenHash(token)
  let invitationId: string | null = null
  try {
    await platformPool.query(
      `UPDATE teacher_invitations SET revoked_at = NOW()
       WHERE LOWER(email) = $1 AND accepted_at IS NULL
         AND revoked_at IS NULL AND expires_at <= NOW()`,
      [email],
    )
    const existing = await platformPool.query(
      `SELECT id FROM platform_list_teachers() WHERE LOWER(email) = $1
       UNION ALL
       SELECT id FROM teacher_invitations
       WHERE LOWER(email) = $1 AND accepted_at IS NULL AND revoked_at IS NULL
       LIMIT 1`,
      [email],
    )
    if (existing.rowCount) return response.status(409).json({ message: 'A teacher account or active invitation already exists for this email.' })

    const created = await platformPool.query(
      `INSERT INTO teacher_invitations (email, first_name, last_name, token_hash, expires_at, created_by)
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '7 days', $5)
       RETURNING id, expires_at`,
      [email, parsed.data.firstName, parsed.data.lastName, hash, response.locals.platformAdmin.id],
    )
    invitationId = created.rows[0].id
    const frontendOrigin = process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173'
    const acceptUrl = new URL(`/teacher-invitation/${token}`, frontendOrigin).toString()
    let emailSent = false
    if (mailer) {
      try {
        await mailer.transport.sendMail({
          from: mailer.from,
          to: email,
          subject: 'Invitation to join KidsTech Global as a Teacher',
          text: `Hello ${parsed.data.firstName},\n\nYou have been invited to join KidsTech Global as a teacher. Accept your invitation within 7 days:\n\n${acceptUrl}\n\nYou will be able to sign in after accepting, even before a school assigns you.\n\nIf you were not expecting this invitation, you can ignore this email.`,
          html: `<p>Hello ${safeFirstName},</p><p>You have been invited to join KidsTech Global as a teacher.</p><p><a href="${acceptUrl}">Accept teacher invitation</a></p><p>This invitation expires in 7 days. You can sign in after accepting, even before a school assigns you.</p><p>If you were not expecting this invitation, ignore this email.</p>`,
        })
        emailSent = true
      } catch {
        // Keep the valid invitation: the Platform Admin can copy its secure link.
      }
    }
    response.setHeader('Cache-Control', 'no-store')
    return response.status(201).json({
      message: emailSent
        ? 'Teacher invitation created and emailed. The link expires in 7 days.'
        : 'Teacher invitation created. Email delivery is unavailable; copy the secure registration link below. It expires in 7 days.',
      invitation: { id: invitationId, email, expiresAt: created.rows[0].expires_at },
      invitationUrl: acceptUrl,
      emailSent,
    })
  } catch (error) {
    if (invitationId) await platformPool.query('DELETE FROM teacher_invitations WHERE id = $1', [invitationId]).catch(() => undefined)
    if (error instanceof Error && 'code' in error && error.code === '23505') return response.status(409).json({ message: 'An invitation already exists for this email.' })
    return next(error)
  }
})

router.get('/invitations', requirePlatformAdmin, requireSuperAdmin, async (_request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  try {
    const result = await platformPool.query(
      `SELECT id, first_name, last_name, email, expires_at, accepted_at, revoked_at, created_at
       FROM teacher_invitations ORDER BY created_at DESC LIMIT 200`,
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ invitations: result.rows })
  } catch (error) { next(error) }
})

router.post('/invitations/:id/revoke', requirePlatformAdmin, requireSuperAdmin, async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const id = z.string().uuid().safeParse(request.params.id)
  if (!id.success) return response.status(400).json({ message: 'Invalid invitation.' })
  try {
    const result = await platformPool.query(
      `UPDATE teacher_invitations SET revoked_at = NOW()
       WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL
       RETURNING id`, [id.data],
    )
    if (!result.rowCount) return response.status(404).json({ message: 'Active invitation not found.' })
    response.json({ message: 'Teacher invitation revoked.' })
  } catch (error) { next(error) }
})

// Public invitation details; the raw token is never stored.
router.get('/accept/:token', acceptLimiter, async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Teacher invitations are not configured.' })
  const token = z.string().regex(/^[A-Za-z0-9_-]{40,60}$/).safeParse(request.params.token)
  if (!token.success) return response.status(404).json({ message: 'Invitation is invalid or expired.' })
  try {
    const result = await platformPool.query(
      `SELECT invitation.first_name, invitation.last_name, invitation.email, invitation.expires_at,
         CASE
           WHEN invitation.revoked_at IS NOT NULL THEN 'revoked'
           WHEN invitation.accepted_at IS NOT NULL THEN 'used'
           WHEN invitation.expires_at <= NOW() THEN 'expired'
           ELSE 'active'
         END AS status,
         'unassigned' AS assignment_status
       FROM teacher_invitations invitation
       WHERE invitation.token_hash = $1
       LIMIT 1`, [tokenHash(token.data)],
    )
    if (!result.rowCount) return response.status(404).json({ message: 'Invitation link was not found.' })
    response.setHeader('Cache-Control', 'no-store')
    response.json({ invitation: result.rows[0] })
  } catch (error) { next(error) }
})

// Accepting the invitation creates an active, unassigned teacher account.
router.post('/accept/:token', acceptLimiter, async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Teacher invitations are not configured.' })
  const token = z.string().regex(/^[A-Za-z0-9_-]{40,60}$/).safeParse(request.params.token)
  const body = z.union([
    z.object({ googleCredential: z.string().min(1).max(10_000) }).strict(),
    z.object({ password: z.string().min(10).max(128) }).strict(),
  ]).safeParse(request.body)
  if (!token.success || !body.success) return response.status(400).json({ message: 'Choose Google sign-in or create a password of at least 10 characters.' })
  try {
    const identity = 'googleCredential' in body.data
      ? await verifyGoogleIdentity(body.data.googleCredential)
      : null
    const passwordHash = 'password' in body.data
      ? await bcrypt.hash(body.data.password, Number(process.env.BCRYPT_ROUNDS ?? 12))
      : null
    const client = await platformPool.connect()
    try {
      await client.query('BEGIN')
      const invitation = await client.query(
        `SELECT id, first_name, last_name, email FROM teacher_invitations
         WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL
           AND expires_at > NOW() FOR UPDATE`, [tokenHash(token.data)],
      )
      const invite = invitation.rows[0]
      if (!invite || (identity && invite.email.toLowerCase() !== identity.email)) {
        await client.query('ROLLBACK')
        return response.status(400).json({ message: 'The Google account must match the email address invited.' })
      }
      const username = `teacher_${randomUUID().slice(0, 8)}`
      let account: { id: string; first_name: string; last_name: string; email: string; username: string }
      try {
        const created = await client.query(
          'SELECT * FROM app.accept_teacher_invitation($1, $2, $3, $4, $5)',
          [invite.id, tokenHash(token.data), username, passwordHash, identity?.subject ?? null],
        )
        account = created.rows[0]
      } catch (error) {
        if (!isV2DatabaseNotReady(error)) throw error
        // Pre-v2 compatibility: legacy account creation remains available until
        // the restricted invitation-acceptance function is installed.
        const created = await client.query(
          `INSERT INTO users
             (school_id, first_name, last_name, username, email, password_hash, google_sub, role, status)
           VALUES (NULL, $1, $2, $3, $4, $5, $6, 'teacher', 'active')
           RETURNING id, first_name, last_name, email, username`,
          [invite.first_name, invite.last_name, username, invite.email, passwordHash, identity?.subject ?? null],
        )
        account = created.rows[0]
        const permissionGrant = await client.query(
          `INSERT INTO public.user_access_permissions (user_id, role, permissions, granted_by)
           SELECT $1, 'teacher', jsonb_build_object('dashboard.view', TRUE), admin.id
           FROM public.platform_admins AS admin
           ORDER BY admin.is_super_admin DESC, admin.created_at ASC, admin.id ASC
           LIMIT 1
           ON CONFLICT (user_id) DO NOTHING`,
          [account.id],
        )
        if (!permissionGrant.rowCount) {
          throw new Error('A Platform Admin is required to initialize teacher dashboard access.', { cause: error })
        }
        await client.query('UPDATE teacher_invitations SET accepted_at = NOW() WHERE id = $1', [invite.id])
      }
      await client.query('COMMIT')
      response.status(201).json({
        message: identity
          ? 'Teacher account created. You can now sign in with Google.'
          : 'Teacher account created. You can now sign in with your email and password.',
        teacher: account,
        unassigned: true,
      })
    } catch (error) {
      await client.query('ROLLBACK')
      if (error instanceof Error && 'code' in error && error.code === '23505') return response.status(409).json({ message: 'A teacher account already exists for this email or Google account.' })
      throw error
    } finally { client.release() }
  } catch (error) {
    if (error instanceof Error && error.message.includes('Google')) return response.status(401).json({ message: 'Google sign-in could not be verified. Use the invited Google email address.' })
    next(error)
  }
})

// Platform Admin teacher directory and school/class assignment.
router.get('/', requirePlatformAdmin, requirePlatformPermission('platform.school_oversight.view'), async (_request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  try {
    const result = await platformPool.query('SELECT * FROM platform_list_teachers()')
    response.setHeader('Cache-Control', 'no-store')
    response.json({ teachers: result.rows })
  } catch (error) { next(error) }
})

router.get('/schools/:schoolId/classes', requirePlatformAdmin, async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const schoolId = z.string().uuid().safeParse(request.params.schoolId)
  if (!schoolId.success) return response.status(400).json({ message: 'Invalid school.' })
  try {
    const classes = await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      const result = await client.query('SELECT app.get_platform_school_classes($1) AS data', [schoolId.data])
      return result.rows[0].data
    })
    response.setHeader('Cache-Control', 'no-store')
    response.json({ classes })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '42501') {
      return response.status(403).json({ message: 'You are not authorized to access this school.' })
    }
    next(error)
  }
})

// Platform Admin class roster and individual student profile.
// Every read is scoped to a verified school-access transaction and an active enrolment.
router.get('/schools/:schoolId/classes/:classId/students', requirePlatformAdmin, async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const schoolId = z.string().uuid().safeParse(request.params.schoolId)
  const classId = z.string().uuid().safeParse(request.params.classId)
  if (!schoolId.success || !classId.success) return response.status(400).json({ message: 'Invalid school or class.' })
  try {
    const data = await withPlatformAdminSchoolTransaction(response.locals.platformAdmin.id, schoolId.data, async (client) => {
      const classResult = await client.query(
        `SELECT class_record.name AS "className", school.name AS "schoolName"
         FROM public.classes AS class_record
         JOIN public.schools AS school ON school.id = class_record.school_id
         WHERE class_record.id = $1 AND class_record.school_id = $2
           AND school.status = 'active'
         LIMIT 1`,
        [classId.data, schoolId.data],
      )
      if (classResult.rowCount !== 1) return null
      const students = await client.query(
        `SELECT account.id, account.first_name AS "firstName",
                account.middle_name AS "middleName", account.last_name AS "lastName",
                account.username, account.status, account.created_at AS "createdAt"
         FROM public.student_enrolments AS enrolment
         JOIN public.users AS account ON account.id = enrolment.student_id
         JOIN public.school_memberships AS membership
           ON membership.user_id = account.id
          AND membership.school_id = enrolment.school_id
          AND membership.status = 'active'
         JOIN public.roles AS role
           ON role.id = membership.role_id AND role.key = 'student'
         WHERE enrolment.school_id = $1 AND enrolment.class_id = $2
           AND enrolment.status = 'active' AND account.status = 'active'
         ORDER BY account.first_name, account.last_name, account.id`,
        [schoolId.data, classId.data],
      )
      return { ...classResult.rows[0], students: students.rows }
    })
    if (!data) return response.status(404).json({ message: 'Class not found in the selected school.' })
    response.setHeader('Cache-Control', 'no-store')
    return response.json(data)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '42501') {
      return response.status(403).json({ message: 'You are not authorized to access this school.' })
    }
    return next(error)
  }
})

router.get('/schools/:schoolId/classes/:classId/students/:studentId', requirePlatformAdmin, async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const schoolId = z.string().uuid().safeParse(request.params.schoolId)
  const classId = z.string().uuid().safeParse(request.params.classId)
  const studentId = z.string().uuid().safeParse(request.params.studentId)
  if (!schoolId.success || !classId.success || !studentId.success) {
    return response.status(400).json({ message: 'Invalid school, class or student.' })
  }
  try {
    const data = await withPlatformAdminSchoolTransaction(response.locals.platformAdmin.id, schoolId.data, async (client) => {
      const result = await client.query(
        `SELECT account.id, account.first_name AS "firstName",
                account.middle_name AS "middleName", account.last_name AS "lastName",
                account.username, account.status, account.created_at AS "createdAt",
                class_record.name AS "className", school.name AS "schoolName"
         FROM public.student_enrolments AS enrolment
         JOIN public.classes AS class_record
           ON class_record.id = enrolment.class_id
          AND class_record.school_id = enrolment.school_id
         JOIN public.schools AS school
           ON school.id = enrolment.school_id AND school.status = 'active'
         JOIN public.users AS account ON account.id = enrolment.student_id
         JOIN public.school_memberships AS membership
           ON membership.user_id = account.id
          AND membership.school_id = enrolment.school_id
          AND membership.status = 'active'
         JOIN public.roles AS role
           ON role.id = membership.role_id AND role.key = 'student'
         WHERE enrolment.school_id = $1 AND enrolment.class_id = $2
           AND enrolment.student_id = $3 AND enrolment.status = 'active'
           AND account.status = 'active'
         LIMIT 1`,
        [schoolId.data, classId.data, studentId.data],
      )
      return result.rows[0] ?? null
    })
    if (!data) return response.status(404).json({ message: 'Student is not actively enrolled in this class.' })
    response.setHeader('Cache-Control', 'no-store')
    return response.json({ schoolName: data.schoolName, className: data.className, student: {
      id: data.id, firstName: data.firstName, middleName: data.middleName,
      lastName: data.lastName, username: data.username, status: data.status, createdAt: data.createdAt,
    } })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '42501') {
      return response.status(403).json({ message: 'You are not authorized to access this school.' })
    }
    return next(error)
  }
})

router.post('/schools/:schoolId/classes', requirePlatformAdmin, async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const schoolId = z.string().uuid().safeParse(request.params.schoolId)
  const body = z.object({ name: z.string().trim().min(1).max(100) }).strict().safeParse(request.body)
  if (!schoolId.success || !body.success) return response.status(400).json({ message: 'Provide a valid school and class name.' })
  try {
    const createdClass = await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      const result = await client.query(
        'SELECT app.create_platform_school_class($1, $2) AS data',
        [schoolId.data, body.data.name],
      )
      return result.rows[0].data
    })
    return response.status(201).json({ class: createdClass, message: 'Class created.' })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '42501') {
      return response.status(403).json({ message: 'You are not authorized to manage academic records in this school.' })
    }
    if (error instanceof Error && 'code' in error && error.code === '23514') {
      return response.status(400).json({ message: error.message })
    }
    if (error instanceof Error && 'code' in error && error.code === '23505') {
      return response.status(409).json({ message: 'That class already exists in this school.' })
    }
    return next(error)
  }
})

router.patch('/:teacherId/assignment', requirePlatformAdmin, async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const teacherId = z.string().uuid().safeParse(request.params.teacherId)
  const parsed = assignmentSchema.safeParse(request.body)
  if (!teacherId.success || !parsed.success) return response.status(400).json({ message: 'Provide a valid school and class assignment.' })
  try {
    await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      await client.query(
        'SELECT app.assign_teacher($1, $2, $3, $4)',
        [teacherId.data, parsed.data.schoolId, parsed.data.classId, parsed.data.isClassTeacher],
      )
    })
    response.json({ message: parsed.data.schoolId ? 'Teacher assignment updated.' : 'Teacher is now unassigned.' })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '42501') return response.status(403).json({ message: 'You are not authorized to manage academic assignments in this school.' })
    if (error instanceof Error && 'code' in error && error.code === 'P0002') return response.status(404).json({ message: 'Teacher account not found.' })
    if (error instanceof Error && 'code' in error && error.code === '23514') return response.status(400).json({ message: error.message })
    if (error instanceof Error && 'code' in error && error.code === '22023') return response.status(409).json({ message: error.message })
    next(error)
  }
})

// Teacher Google login and independent session lifecycle.
router.post('/login', teacherLoginLimiter, async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Teacher sign-in is not configured.' })
  const parsed = z.union([
    z.object({ googleCredential: z.string().min(1).max(10_000) }).strict(),
    z.object({ identity: z.string().trim().email().max(254), password: z.string().min(1).max(128) }).strict(),
  ]).safeParse(request.body)
  if (!parsed.success) return response.status(400).json({ message: 'Use your linked Google account or your invited email and password.' })
  try {
    let teacher: {
      id: string
      first_name: string
      last_name: string
      email: string
      school_id: string | null
      status: string
      google_sub?: string | null
      password_hash?: string | null
    } | undefined

    if ('googleCredential' in parsed.data) {
      const identity = await verifyGoogleIdentity(parsed.data.googleCredential)
      const account = await platformPool.query('SELECT * FROM find_teacher_login_account($1)', [identity.email])
      teacher = account.rows[0]
      if (!teacher || teacher.status !== 'active' || teacher.google_sub !== identity.subject) {
        return response.status(401).json({ message: 'No active teacher account is linked to this Google account. Accept your invitation first.' })
      }
    } else {
      const account = await platformPool.query(
        'SELECT * FROM find_teacher_password_login_account($1)',
        [parsed.data.identity],
      )
      teacher = account.rows[0]
      if (!teacher || teacher.status !== 'active' || !teacher.password_hash
        || !await bcrypt.compare(parsed.data.password, teacher.password_hash)) {
        return response.status(401).json({ message: 'Invalid teacher email or password.' })
      }
    }

    const token = randomBytes(32).toString('base64url')
    const session = await createAuthSession(
      teacher.id,
      teacher.school_id,
      'teacher',
      tokenHash(token),
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      token, tokenType: 'Bearer', expiresAt: session.expiresAt,
      user: { id: teacher.id, role: 'teacher', firstName: teacher.first_name, lastName: teacher.last_name, email: teacher.email, schoolId: teacher.school_id },
    })
  } catch (error) { next(error) }
})

router.get('/me', async (request, response, next) => {
  const match = request.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)
  if (!match) return response.status(401).json({ message: 'Authentication required.' })
  try {
    const hash = tokenHash(match[1])
    let canonicalExists = false
    try {
      const canonical = await pool.query<{ exists: boolean }>(
        'SELECT app.auth_session_exists($1) AS exists',
        [hash],
      )
      canonicalExists = canonical.rows[0]?.exists === true
    } catch (error) {
      if (!isV2DatabaseNotReady(error)) throw error
    }
    let membershipId: string | undefined
    let profile: {
      teacher_id: string
      first_name: string
      last_name: string
      email: string
      school_id: string | null
      is_class_teacher: boolean
      class_id: string | null
    } | null | undefined
    if (canonicalExists) {
      const resolved = await pool.query('SELECT * FROM app.resolve_auth_session($1)', [hash])
      if (resolved.rowCount !== 1) return response.status(401).json({ message: 'Invalid or expired teacher session.' })
      membershipId = resolved.rows[0].membership_id
      profile = await withMembershipTransaction(resolved.rows[0].user_id, resolved.rows[0].membership_id, async (client, context) => {
        if (context.role !== 'teacher') return null
        const account = await client.query('SELECT first_name, last_name, email FROM public.users WHERE id = $1 LIMIT 1', [resolved.rows[0].user_id])
        if (account.rowCount !== 1) return null
        const assignment = context.schoolId
          ? await client.query('SELECT class_id FROM public.teacher_assignments WHERE teacher_id = $1 AND school_id = $2 AND role_type = $3 AND class_id IS NOT NULL ORDER BY class_id LIMIT 1', [resolved.rows[0].user_id, context.schoolId, 'class_teacher'])
          : { rows: [], rowCount: 0 }
        await client.query('UPDATE public.auth_sessions SET last_used_at = NOW() WHERE id = $1', [resolved.rows[0].session_id])
        return { teacher_id: resolved.rows[0].user_id, first_name: account.rows[0].first_name, last_name: account.rows[0].last_name, email: account.rows[0].email, school_id: context.schoolId, is_class_teacher: assignment.rows.length > 0, class_id: assignment.rows[0]?.class_id ?? null }
      })
      if (!profile) return response.status(403).json({ message: 'This session is not a teacher session.' })
    } else {
      if (!platformPool) return response.status(503).json({ message: 'Legacy teacher sessions are not configured.' })
      const legacy = await platformPool.query('SELECT * FROM find_teacher_session($1)', [hash])
      if (!legacy.rowCount) return response.status(401).json({ message: 'Invalid or expired teacher session.' })
      profile = legacy.rows[0]
      await platformPool.query('UPDATE teacher_sessions SET last_used_at = NOW() WHERE id = $1', [legacy.rows[0].session_id])
    }
    if (!profile) return response.status(401).json({ message: 'Invalid or expired teacher session.' })
    if (!await userHasPermission(profile.teacher_id, 'teacher', 'profile.view', membershipId)) return response.status(403).json({ message: 'This action is not permitted.' })
    response.setHeader('Cache-Control', 'no-store')
    response.json({ user: { id: profile.teacher_id, role: 'teacher', firstName: profile.first_name, lastName: profile.last_name, email: profile.email, schoolId: profile.school_id, isClassTeacher: profile.is_class_teacher, classId: profile.class_id } })
  } catch (error) { next(error) }
})

router.post('/logout', async (request, response, next) => {
  const match = request.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)
  if (!match) return response.status(401).json({ message: 'Authentication required.' })
  try {
    const hash = tokenHash(match[1])
    let canonicalExists = false
    try {
      const canonical = await pool.query<{ exists: boolean }>(
        'SELECT app.auth_session_exists($1) AS exists',
        [hash],
      )
      canonicalExists = canonical.rows[0]?.exists === true
    } catch (error) {
      if (!isV2DatabaseNotReady(error)) throw error
    }
    if (canonicalExists) {
      const resolved = await pool.query('SELECT * FROM app.resolve_auth_session($1)', [hash])
      if (resolved.rowCount !== 1) return response.status(401).json({ message: 'Invalid or expired teacher session.' })
      await withMembershipTransaction(resolved.rows[0].user_id, resolved.rows[0].membership_id, async (client) => {
        await client.query('UPDATE public.auth_sessions SET revoked_at = NOW() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL', [resolved.rows[0].session_id, resolved.rows[0].user_id])
      })
    } else {
      if (!platformPool) return response.status(503).json({ message: 'Legacy teacher sessions are not configured.' })
      await platformPool.query('UPDATE teacher_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL', [hash])
    }
    response.json({ message: 'You have been logged out.' })
  } catch (error) { next(error) }
})

export default router
