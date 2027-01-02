import { Router } from 'express'
import { z } from 'zod'
import { requirePlatformAdmin, requireSuperAdmin } from '../middleware/platform-auth.js'
import { platformPool, withPlatformAdminTransaction } from '../config/database.js'

const router = Router()

const permissionsSchema = z.object({
  viewDashboard: z.boolean(),
  viewStudents: z.boolean(),
  registerStudents: z.boolean(),
  editStudents: z.boolean(),
  deleteStudents: z.boolean(),
  resetStudentPasswords: z.boolean(),
  viewTeachers: z.boolean(),
  approveTeachers: z.boolean(),
  rejectTeachers: z.boolean(),
  manageClasses: z.boolean(),
  manageCourses: z.boolean(),
  manageSubjects: z.boolean(),
  assignStudentsToClasses: z.boolean(),
  manageTeacherSubjects: z.boolean(),
  manageExaminations: z.boolean(),
  viewResults: z.boolean(),
  manageSchoolSettings: z.boolean(),
}).strict()

const toManagedPermissions = (permissions: z.infer<typeof permissionsSchema>) => ({
  'dashboard.view': permissions.viewDashboard,
  'students.view': permissions.viewStudents,
  'students.create': permissions.registerStudents,
  'students.edit': permissions.editStudents,
  'students.delete': permissions.deleteStudents,
  'students.reset_password': permissions.resetStudentPasswords,
  'teachers.view': permissions.viewTeachers,
  'teachers.approve': permissions.approveTeachers,
  'teachers.reject': permissions.rejectTeachers,
  'academics.view': permissions.manageClasses,
  'academics.courses.create': permissions.manageCourses,
  'academics.courses.edit': permissions.manageCourses,
  'academics.courses.delete': permissions.manageCourses,
  'academics.subjects.create': permissions.manageSubjects,
  'academics.subjects.edit': permissions.manageSubjects,
  'academics.subjects.delete': permissions.manageSubjects,
  'academics.assign_students': permissions.assignStudentsToClasses,
  'academics.assign_teachers': permissions.manageTeacherSubjects,
  'exams.view': permissions.manageExaminations,
  'exams.manage': permissions.manageExaminations,
  'results.view': permissions.viewResults,
  'settings.view': permissions.manageSchoolSettings,
  'settings.manage': permissions.manageSchoolSettings,
})

const reviewSchema = z.object({
  action: z.enum(['approve', 'reject']),
  rejectionReason: z.string().trim().max(500).optional(),
  schoolId: z.string().uuid().optional(),
  permissions: permissionsSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.action === 'approve' && Boolean(value.schoolId) !== Boolean(value.permissions)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'School assignment and permissions must be supplied together.' })
  }
  if (value.action === 'approve' && value.permissions && !value.permissions.viewDashboard) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'School Admins must have dashboard access when assigned to a school.' })
  }
  if (value.action === 'approve' && value.rejectionReason !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'A rejection reason cannot be supplied when approving an application.' })
  }
  if (value.action === 'reject' && (value.schoolId || value.permissions)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'School assignment and permissions are only valid when approving.' })
  }
})

router.get('/', requirePlatformAdmin, requireSuperAdmin, async (_request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }
  try {
    const result = await platformPool.query(
      `SELECT id, status, assigned_school_id, first_name, middle_name, last_name,
              google_email, contact_email, school_name, auth_method, username, mobile_number, submitted_at,
              country, state, city, address, postal_code, website,
              school_phone, school_email, gender, job_title,
              alternate_mobile_number, permissions
       FROM school_admin_applications
       WHERE status IN ('pending_approval', 'rejected')
          OR (status = 'approved' AND assigned_school_id IS NULL)
       ORDER BY submitted_at DESC`,
    )
    const applications = result.rows.map((application) => ({
      user_id: application.id,
      school_id: application.assigned_school_id,
      status: application.status,
      school_name: application.school_name,
      first_name: application.first_name,
      middle_name: application.middle_name,
      last_name: application.last_name,
      email: application.contact_email ?? application.google_email,
      auth_method: application.auth_method,
      username: application.username,
      phone_number: application.mobile_number,
      submitted_at: application.submitted_at,
      applicationDetails: {
        country: application.country,
        state: application.state,
        city: application.city,
        address: application.address,
        postalCode: application.postal_code,
        schoolPhone: application.school_phone,
        schoolEmail: application.school_email,
        website: application.website,
        gender: application.gender,
        jobTitle: application.job_title,
        alternateMobileNumber: application.alternate_mobile_number,
        assignedSchoolId: application.assigned_school_id,
        permissions: application.permissions,
      },
    }))
    response.setHeader('Cache-Control', 'no-store')
    response.json({ applications })
  } catch (error) {
    next(error)
  }
})

router.post('/:userId/review', requirePlatformAdmin, requireSuperAdmin, async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }
  const applicationId = z.string().uuid().safeParse(request.params.userId)
  const parsed = reviewSchema.safeParse(request.body)
  if (!applicationId.success || !parsed.success) {
    response.status(400).json({
      message: 'Provide a valid application ID and review decision.',
      errors: parsed.success ? undefined : parsed.error.flatten().fieldErrors,
    })
    return
  }

  if (parsed.data.action === 'approve'
    && !(response.locals.platformAdmin as { isSuperAdmin?: boolean } | undefined)?.isSuperAdmin) {
    response.status(403).json({ message: 'Only the Super Admin can grant School Admin permissions.' })
    return
  }

  try {
    if (parsed.data.action === 'reject') {
      const result = await platformPool.query(
        `UPDATE school_admin_applications
         SET status = 'rejected', assigned_school_id = NULL, permissions = NULL,
             rejection_reason = $2, reviewed_at = NOW()
         WHERE id = $1 AND status = 'pending_approval'
         RETURNING id`,
        [applicationId.data, parsed.data.rejectionReason ?? null],
      )
      if (result.rowCount !== 1) {
        response.status(404).json({ message: 'Pending School Admin application not found.' })
        return
      }
      response.json({ message: 'School Admin application rejected.', status: 'rejected' })
      return
    }

    const client = await platformPool.connect()
    try {
      await client.query('BEGIN')
      await client.query(
        "SELECT set_config('app.current_user_id', $1, TRUE), set_config('app.current_school_id', '', TRUE), set_config('app.current_membership_id', '', TRUE)",
        [response.locals.platformAdmin.id],
      )
      const application = await client.query(
        `SELECT id, google_email, contact_email, google_sub, auth_method, username, password_hash,
                first_name, middle_name, last_name, mobile_number,
                school_name, country, state, city, address
         FROM school_admin_applications
         WHERE id = $1 AND status = 'pending_approval'
         FOR UPDATE`,
        [applicationId.data],
      )
      if (application.rowCount !== 1) {
        await client.query('ROLLBACK')
        response.status(404).json({ message: 'Pending School Admin application not found.' })
        return
      }

      const record = application.rows[0]
      const schoolId = parsed.data.schoolId ?? null
      if (schoolId) {
        const school = await client.query(
          "SELECT id FROM schools WHERE id = $1 AND status = 'active' LIMIT 1",
          [schoolId],
        )
        if (school.rowCount !== 1) {
          await client.query('ROLLBACK')
          response.status(400).json({ message: 'Select an active school for this administrator.' })
          return
        }
      }

      if (schoolId) await client.query("SELECT set_config('app.current_school_id', $1, TRUE)", [schoolId])
      await client.query(
        `INSERT INTO users
          (school_id, first_name, middle_name, last_name, username, email, phone_number,
           password_hash, google_sub, auth_method, role, status, approved_at)
         VALUES ($1, $2, NULLIF($3, ''), $4,
                 CASE WHEN $5 = 'kids_tech' THEN $6
                      ELSE 'sa-' || LEFT(REPLACE($10::text, '-', ''), 24) END,
                 COALESCE($7, $11), $12, $8, $9, $5, 'school_admin', 'active', NOW())`,
        [schoolId, record.first_name, record.middle_name, record.last_name,
          record.auth_method, record.username, record.google_email, record.password_hash,
          record.google_sub, applicationId.data, record.contact_email, record.mobile_number],
      )
      if (schoolId) {
        await client.query(
          `UPDATE schools
           SET country = COALESCE(NULLIF(country, ''), NULLIF($1, '')),
               state = COALESCE(NULLIF(state, ''), NULLIF($2, '')),
               city = COALESCE(NULLIF(city, ''), NULLIF($3, '')),
               address = COALESCE(NULLIF(address, ''), NULLIF($4, '')),
               updated_at = NOW()
           WHERE id = $5`,
          [record.country, record.state, record.city, record.address, schoolId],
        )
      }

      const createdUser = await client.query<{ id: string }>(
        `SELECT id FROM users
         WHERE role = 'school_admin'
           AND ((google_sub IS NOT NULL AND google_sub = $1)
             OR (auth_method = 'kids_tech' AND LOWER(username) = LOWER($2)))
         ORDER BY created_at DESC
         LIMIT 1`,
        [record.google_sub, record.username],
      )
      if (createdUser.rowCount !== 1) throw new Error('The approved School Admin identity could not be linked.')
      await client.query('SELECT app.sync_school_admin_membership($1, $2)', [createdUser.rows[0].id, schoolId])

      const linkedIdentity = await client.query(
        `UPDATE school_admin_identity_registry
         SET user_id = $2
         WHERE application_id = $1 AND user_id IS NULL
         RETURNING id`,
        [applicationId.data, createdUser.rows[0].id],
      )
      if (linkedIdentity.rowCount !== 1) throw new Error('The canonical School Admin identity could not be linked.')

      const updated = await client.query(
        `UPDATE school_admin_applications
         SET status = 'approved',
             assigned_school_id = $2,
             permissions = $3::jsonb,
             rejection_reason = NULL,
             reviewed_at = NOW()
         WHERE id = $1 AND status = 'pending_approval'
         RETURNING id`,
        [applicationId.data, parsed.data.schoolId ?? null,
          parsed.data.permissions ? JSON.stringify(parsed.data.permissions) : null],
      )
      if (updated.rowCount !== 1) throw new Error('Application approval could not be saved.')
      if (schoolId && parsed.data.permissions) {
        await client.query(
          `INSERT INTO user_access_permissions (user_id, role, permissions, granted_by, updated_at)
           VALUES ($1, 'school_admin', $2::jsonb, $3, NOW())
           ON CONFLICT (user_id) DO UPDATE
           SET role = EXCLUDED.role, permissions = EXCLUDED.permissions,
               granted_by = EXCLUDED.granted_by, updated_at = NOW()`,
          [createdUser.rows[0].id, JSON.stringify(toManagedPermissions(parsed.data.permissions)), response.locals.platformAdmin.id],
        )
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      if (error instanceof Error && 'code' in error && error.code === '23505') {
        response.status(409).json({ message: 'A School Admin account already exists for this sign-in identity.' })
        return
      }
      throw error
    } finally {
      client.release()
    }

    response.setHeader('Cache-Control', 'no-store')
    response.json({
      message: parsed.data.schoolId
        ? 'School Admin approved, account created and school access assigned.'
        : 'School Admin approved. Login account created; school assignment is still pending.',
      status: 'approved',
      assigned: Boolean(parsed.data.schoolId),
    })
  } catch (error) {
    next(error)
  }
})


router.patch('/:userId/assignment', requirePlatformAdmin, requireSuperAdmin, async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }
  const applicationId = z.string().uuid().safeParse(request.params.userId)
  const parsed = z.object({
    schoolId: z.string().uuid(),
    permissions: permissionsSchema.refine((permissions) => permissions.viewDashboard, 'Dashboard access is required.'),
  }).strict().safeParse(request.body)
  if (!applicationId.success || !parsed.success) {
    response.status(400).json({ message: 'Provide a valid application, active school and permissions.' })
    return
  }
  try {
    const assigned = await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      const result = await client.query<{ assigned: boolean }>(
        'SELECT public.platform_assign_school_admin($1, $2, $3::jsonb) AS assigned',
        [applicationId.data, parsed.data.schoolId, JSON.stringify(parsed.data.permissions)],
      )
      if (result.rows[0]?.assigned !== true) return false
      const identity = await client.query<{ user_id: string }>(
        `SELECT user_id FROM school_admin_identity_registry
         WHERE application_id = $1 AND user_id IS NOT NULL LIMIT 1`,
        [applicationId.data],
      )
      if (identity.rowCount !== 1) throw new Error('The approved School Admin account could not be resolved.')
      await client.query('SELECT app.sync_school_admin_membership($1, $2)', [identity.rows[0].user_id, parsed.data.schoolId])
      await client.query(
        `INSERT INTO user_access_permissions (user_id, role, permissions, granted_by, updated_at)
         VALUES ($1, 'school_admin', $2::jsonb, $3, NOW())
         ON CONFLICT (user_id) DO UPDATE
         SET role = EXCLUDED.role, permissions = EXCLUDED.permissions,
             granted_by = EXCLUDED.granted_by, updated_at = NOW()`,
        [identity.rows[0].user_id, JSON.stringify(toManagedPermissions(parsed.data.permissions)), response.locals.platformAdmin.id],
      )
      return true
    })
    if (!assigned) {
      response.status(400).json({ message: 'The account could not be assigned. Confirm it is approved and the school is active.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({ message: 'School Admin assigned and permissions updated.', assigned: true })
  } catch (error) {
    next(error)
  }
})


router.post('/:userId/reopen', requirePlatformAdmin, requireSuperAdmin, async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }
  const applicationId = z.string().uuid().safeParse(request.params.userId)
  if (!applicationId.success) {
    response.status(400).json({ message: 'Provide a valid School Admin application ID.' })
    return
  }
  try {
    const result = await platformPool.query(
      `UPDATE school_admin_applications
       SET status = 'pending_approval', rejection_reason = NULL, reviewed_at = NULL
       WHERE id = $1 AND status = 'rejected'
       RETURNING id`,
      [applicationId.data],
    )
    if (result.rowCount !== 1) {
      response.status(409).json({ message: 'Only a rejected application can be reopened.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({ message: 'Application reopened for review.', status: 'pending_approval' })
  } catch (error) {
    next(error)
  }
})

router.post('/:userId/unassign', requirePlatformAdmin, requireSuperAdmin, async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }
  const applicationId = z.string().uuid().safeParse(request.params.userId)
  if (!applicationId.success) {
    response.status(400).json({ message: 'Provide a valid School Admin application ID.' })
    return
  }
  try {
    const changed = await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      const application = await client.query(
        `SELECT id, assigned_school_id
         FROM school_admin_applications
         WHERE id = $1 AND status = 'approved' AND assigned_school_id IS NOT NULL
         FOR UPDATE`,
        [applicationId.data],
      )
      if (application.rowCount !== 1) return false

      const identity = await client.query<{ user_id: string }>(
        `SELECT user_id FROM school_admin_identity_registry
         WHERE application_id = $1 AND user_id IS NOT NULL
         LIMIT 1`,
        [applicationId.data],
      )
      if (identity.rowCount !== 1) throw new Error('The School Admin account could not be resolved.')

      const userId = identity.rows[0].user_id
      await client.query(
        `UPDATE users SET school_id = NULL, updated_at = NOW()
         WHERE id = $1 AND role = 'school_admin'`,
        [userId],
      )
      await client.query('SELECT app.sync_school_admin_membership($1, NULL)', [userId])
      await client.query('DELETE FROM user_access_permissions WHERE user_id = $1', [userId])
      await client.query(
        'UPDATE school_user_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
        [userId],
      )
      await client.query(
        `UPDATE school_admin_applications
         SET assigned_school_id = NULL, permissions = NULL, reviewed_at = NOW()
         WHERE id = $1 AND status = 'approved'`,
        [applicationId.data],
      )
      return true
    })
    if (!changed) {
      response.status(409).json({ message: 'This approved School Admin is not currently assigned to a school.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({ message: 'School Admin unassigned. The account remains active and must be assigned again before accessing a school.', assigned: false })
  } catch (error) {
    next(error)
  }
})

export default router
