import { Router } from 'express'
import { z } from 'zod'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'
import { platformPool } from '../config/database.js'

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
  manageExaminations: z.boolean(),
  viewResults: z.boolean(),
  manageSchoolSettings: z.boolean(),
}).strict()

const reviewSchema = z.object({
  action: z.enum(['approve', 'reject']),
  rejectionReason: z.string().trim().max(500).optional(),
  schoolId: z.string().uuid().optional(),
  permissions: permissionsSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.action === 'approve' && (!value.schoolId || !value.permissions)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Select a school and set the administrator permissions before approval.' })
  }
  if (value.action === 'approve' && value.rejectionReason !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'A rejection reason cannot be supplied when approving an application.' })
  }
  if (value.action === 'reject' && (value.schoolId || value.permissions)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'School assignment and permissions are only valid when approving.' })
  }
})

router.get('/', requirePlatformAdmin, async (_request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }
  try {
    const result = await platformPool.query(
      `SELECT id, assigned_school_id, first_name, middle_name, last_name,
              google_email, mobile_number, submitted_at,
              country, state, city, address, postal_code, website,
              school_phone, school_email, gender, job_title,
              alternate_mobile_number, permissions
       FROM school_admin_applications
       WHERE status = 'pending_approval'
       ORDER BY submitted_at DESC`,
    )
    const applications = result.rows.map((application) => ({
      user_id: application.id,
      school_id: application.assigned_school_id,
      school_name: null,
      first_name: application.first_name,
      middle_name: application.middle_name,
      last_name: application.last_name,
      email: application.google_email,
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

router.post('/:userId/review', requirePlatformAdmin, async (request, response, next) => {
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

  try {
    if (parsed.data.action === 'approve') {
      const schoolResult = await platformPool.query<{ id: string }>(
        "SELECT id FROM schools WHERE id = $1 AND status = 'active' LIMIT 1",
        [parsed.data.schoolId],
      )
      if (schoolResult.rowCount !== 1) {
        response.status(400).json({ message: 'Select an active school for this administrator.' })
        return
      }
    }

    const result = parsed.data.action === 'approve'
      ? await platformPool.query(
        `UPDATE school_admin_applications
         SET status = 'approved',
             assigned_school_id = $2,
             permissions = $3::jsonb,
             rejection_reason = NULL,
             reviewed_at = NOW()
         WHERE id = $1 AND status = 'pending_approval'
         RETURNING id`,
        [applicationId.data, parsed.data.schoolId, JSON.stringify(parsed.data.permissions)],
      )
      : await platformPool.query(
        `UPDATE school_admin_applications
         SET status = 'rejected',
             assigned_school_id = NULL,
             permissions = NULL,
             rejection_reason = $2,
             reviewed_at = NOW()
         WHERE id = $1 AND status = 'pending_approval'
         RETURNING id`,
        [applicationId.data, parsed.data.rejectionReason ?? null],
      )

    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Pending School Admin application not found.' })
      return
    }

    response.setHeader('Cache-Control', 'no-store')
    response.json({
      message: parsed.data.action === 'approve'
        ? 'School Admin application approved. School assignment and permissions were saved in PostgreSQL.'
        : 'School Admin application rejected.',
      status: parsed.data.action === 'approve' ? 'approved' : 'rejected',
    })
  } catch (error) {
    next(error)
  }
})

export default router
