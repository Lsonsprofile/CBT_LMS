import { Router } from 'express'
import { z } from 'zod'
import {
  getSchoolAdminApplications,
  reviewSchoolAdminApplication,
} from '../services/prototype-json-store.js'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'
import { platformPool } from '../config/database.js'
import { type PrototypeSchoolAdminPermissions } from '../services/prototype-json-store.js'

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
  try {
    const applications = (await getSchoolAdminApplications())
      .filter((application) => application.status === 'pending_approval')
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
      .map((application) => ({
        user_id: application.id,
        school_id: application.schoolId,
        school_name: application.schoolName ?? null,
        first_name: application.firstName,
        middle_name: application.middleName,
        last_name: application.lastName,
        email: application.googleEmail,
        phone_number: application.mobileNumber,
        submitted_at: application.submittedAt,
        applicationDetails: {
          country: application.country,
          state: application.state,
          city: application.city,
          address: application.address,
          postalCode: application.postalCode,
          schoolPhone: application.schoolPhone ?? null,
          schoolEmail: application.schoolEmail ?? null,
          website: application.website,
          gender: application.gender,
          jobTitle: application.jobTitle,
          alternateMobileNumber: application.alternateMobileNumber,
          assignedSchoolId: application.schoolId,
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
    let assignment: { schoolId: string; schoolName: string; permissions: PrototypeSchoolAdminPermissions } | undefined
    if (parsed.data.action === 'approve') {
      if (!platformPool) {
        response.status(503).json({ message: 'Platform administration is not configured.' })
        return
      }
      const schoolResult = await platformPool.query<{ id: string; name: string }>(
        "SELECT id, name FROM schools WHERE id = $1 AND status = 'active' LIMIT 1",
        [parsed.data.schoolId],
      )
      if (schoolResult.rowCount !== 1) {
        response.status(400).json({ message: 'Select an active school for this administrator.' })
        return
      }
      assignment = {
        schoolId: schoolResult.rows[0].id,
        schoolName: schoolResult.rows[0].name,
        permissions: parsed.data.permissions as PrototypeSchoolAdminPermissions,
      }
    }

    const outcome = await reviewSchoolAdminApplication(
      applicationId.data,
      parsed.data.action,
      parsed.data.action === 'reject' ? parsed.data.rejectionReason ?? null : null,
      assignment,
    )
    if (outcome === 'not_found') {
      response.status(404).json({ message: 'Pending School Admin application not found.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      message: outcome === 'approved'
        ? 'School Admin application approved. School assignment and permissions were saved in JSON.'
        : 'School Admin application rejected.',
      status: outcome,
    })
  } catch (error) {
    next(error)
  }
})

export default router
