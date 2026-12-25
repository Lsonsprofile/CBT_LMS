import { Router } from 'express'
import { z } from 'zod'
import {
  getSchoolAdminApplications,
  reviewSchoolAdminApplication,
} from '../services/prototype-json-store.js'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'

const router = Router()

const reviewSchema = z.object({
  action: z.enum(['approve', 'reject']),
  rejectionReason: z.string().trim().max(500).optional(),
}).strict().refine(
  (value) => value.action !== 'approve' || value.rejectionReason === undefined,
  { message: 'A rejection reason cannot be supplied when approving an application.' },
)

router.get('/', requirePlatformAdmin, async (_request, response, next) => {
  try {
    const applications = (await getSchoolAdminApplications())
      .filter((application) => application.status === 'pending_approval')
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
      .map((application) => ({
        user_id: application.id,
        school_id: application.schoolId,
        school_name: application.schoolName,
        first_name: application.firstName,
        middle_name: application.middleName,
        last_name: application.lastName,
        email: application.googleEmail,
        phone_number: application.mobileNumber,
        submitted_at: application.submittedAt,
        applicationDetails: {
          schoolName: application.schoolName,
          schoolType: application.schoolType,
          country: application.country,
          state: application.state,
          city: application.city,
          address: application.address,
          postalCode: application.postalCode,
          schoolPhone: application.schoolPhone,
          schoolEmail: application.schoolEmail,
          website: application.website,
          gender: application.gender,
          jobTitle: application.jobTitle,
          alternateMobileNumber: application.alternateMobileNumber,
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
    const outcome = await reviewSchoolAdminApplication(
      applicationId.data,
      parsed.data.action,
      parsed.data.action === 'reject' ? parsed.data.rejectionReason ?? null : null,
    )
    if (outcome === 'not_found') {
      response.status(404).json({ message: 'Pending School Admin application not found.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      message: outcome === 'approved'
        ? 'School Admin application approved in the JSON prototype store.'
        : 'School Admin application rejected.',
      status: outcome,
    })
  } catch (error) {
    next(error)
  }
})

export default router
