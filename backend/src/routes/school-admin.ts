import { Router, type RequestHandler } from 'express'
import { z } from 'zod'
import { pool, withSchoolTransaction } from '../config/database.js'
import { requireSchoolUser, type SchoolUserIdentity } from '../middleware/school-auth.js'

const router = Router()

const requireSchoolAdmin: RequestHandler = (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity | undefined
  if (!user || user.role !== 'school_admin') {
    response.status(403).json({ message: 'School administrator access required.' })
    return
  }
  next()
}

const reviewSchema = z.object({
  reason: z.string().trim().max(500).optional(),
}).strict()

router.use(requireSchoolUser, requireSchoolAdmin)

router.get('/school', async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await pool.query(
      `SELECT id, name, registration_enabled AS "registrationEnabled",
              approval_status AS "approvalStatus", created_at AS "createdAt"
       FROM schools WHERE id = $1 LIMIT 1`,
      [user.schoolId],
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'School not found.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({ school: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

router.get('/teachers/pending', async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query(
        `SELECT id, first_name AS "firstName", middle_name AS "middleName",
                last_name AS "lastName", email, phone_number AS "phoneNumber",
                created_at AS "submittedAt"
         FROM users
         WHERE school_id = $1 AND role = 'teacher' AND status = 'pending_approval'
         ORDER BY created_at ASC
         LIMIT 200`,
        [user.schoolId],
      ),
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ applications: result.rows })
  } catch (error) {
    next(error)
  }
})

router.post('/teachers/:teacherId/approve', async (request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  const teacherId = z.string().uuid().safeParse(request.params.teacherId)
  if (!teacherId.success) {
    response.status(400).json({ message: 'Invalid teacher identifier.' })
    return
  }
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query(
        `UPDATE users
         SET status = 'active', approved_at = NOW(), approved_by = $3, rejection_reason = NULL
         WHERE id = $1 AND school_id = $2
           AND role = 'teacher' AND status = 'pending_approval'
         RETURNING id`,
        [teacherId.data, user.schoolId, user.id],
      ),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Pending teacher application not found.' })
      return
    }
    response.json({ message: 'Teacher approved. They can now sign in.' })
  } catch (error) {
    next(error)
  }
})

router.post('/teachers/:teacherId/reject', async (request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  const teacherId = z.string().uuid().safeParse(request.params.teacherId)
  const parsed = reviewSchema.safeParse(request.body ?? {})
  if (!teacherId.success || !parsed.success) {
    response.status(400).json({ message: 'Check the teacher identifier and rejection reason.' })
    return
  }
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query(
        `UPDATE users
         SET status = 'rejected', approved_at = NULL, approved_by = $3,
             rejection_reason = $4
         WHERE id = $1 AND school_id = $2
           AND role = 'teacher' AND status = 'pending_approval'
         RETURNING id`,
        [teacherId.data, user.schoolId, user.id, parsed.data.reason ?? null],
      ),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Pending teacher application not found.' })
      return
    }
    response.json({ message: 'Teacher application rejected.' })
  } catch (error) {
    next(error)
  }
})

export default router
