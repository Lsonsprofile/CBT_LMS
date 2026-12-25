import { Router } from 'express'
import { z } from 'zod'
import { platformPool } from '../config/database.js'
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
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }

  try {
    const result = await platformPool.query(
      'SELECT * FROM list_pending_school_admin_applications()',
    )
    const userIds = result.rows
      .map((row) => row.user_id)
      .filter((id): id is string => typeof id === 'string')
    const details = userIds.length
      ? await platformPool.query(
        `SELECT user_id, school_name AS "schoolName", school_type AS "schoolType",
                country, state, city, address, postal_code AS "postalCode",
                school_phone AS "schoolPhone", school_email AS "schoolEmail",
                website, gender, job_title AS "jobTitle",
                alternate_mobile_number AS "alternateMobileNumber"
         FROM school_admin_application_details
         WHERE user_id = ANY($1::uuid[])`,
        [userIds],
      )
      : { rows: [] }
    const detailsByUser = new Map(details.rows.map((row) => [String(row.user_id), row] as const))
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      applications: result.rows.map((row) => ({
        ...row,
        applicationDetails: detailsByUser.get(String(row.user_id)) ?? null,
      })),
    })
  } catch (error) {
    next(error)
  }
})

router.post('/:userId/review', requirePlatformAdmin, async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }

  const userId = z.string().uuid().safeParse(request.params.userId)
  const parsed = reviewSchema.safeParse(request.body)
  if (!userId.success || !parsed.success) {
    response.status(400).json({
      message: 'Provide a valid application ID and review decision.',
      errors: parsed.success ? undefined : parsed.error.flatten().fieldErrors,
    })
    return
  }

  const platformAdmin = response.locals.platformAdmin as { id: string }
  const { action, rejectionReason } = parsed.data

  try {
    const result = await platformPool.query<{ review_school_admin_application: string }>(
      'SELECT review_school_admin_application($1, $2, $3, $4)',
      [userId.data, platformAdmin.id, action === 'approve', rejectionReason ?? null],
    )
    const outcome = result.rows[0]?.review_school_admin_application

    if (outcome === 'not_found') {
      response.status(404).json({ message: 'Pending School Admin application not found.' })
      return
    }
    if (outcome === 'school_inactive') {
      response.status(409).json({ message: 'The school must be active before its School Admin can be approved.' })
      return
    }
    if (outcome === 'limit_reached') {
      response.status(409).json({ message: 'This school already has three approved School Admin accounts.' })
      return
    }
    if (outcome !== 'approved' && outcome !== 'rejected') {
      response.status(500).json({ message: 'The application review could not be completed.' })
      return
    }

    response.setHeader('Cache-Control', 'no-store')
    response.json({
      message: outcome === 'approved'
        ? 'School Admin account approved. School status was not changed.'
        : 'School Admin application rejected.',
      status: outcome,
    })
  } catch (error) {
    next(error)
  }
})

export default router
