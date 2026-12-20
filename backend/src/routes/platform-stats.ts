import { Router } from 'express'
import { platformPool } from '../config/database.js'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'

const router = Router()

router.get('/', requirePlatformAdmin, async (_request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }

  try {
    const result = await platformPool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM schools) AS total_schools,
        (SELECT COUNT(*)::int FROM schools WHERE status = 'active') AS active_schools,
        (SELECT COUNT(*)::int FROM users WHERE role = 'student') AS total_students,
        (SELECT COUNT(*)::int FROM users WHERE role = 'teacher') AS total_teachers,
        (SELECT COUNT(*)::int FROM users
          WHERE role = 'school_admin' AND status = 'pending_approval') AS pending_school_admin_applications
    `)
    response.setHeader('Cache-Control', 'no-store')
    response.json({ statistics: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

export default router
