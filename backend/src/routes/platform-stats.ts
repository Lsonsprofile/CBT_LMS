import { Router } from 'express'
import { platformPool } from '../config/database.js'
import { requirePlatformAdmin, requirePlatformPermission } from '../middleware/platform-auth.js'

const router = Router()

router.get('/', requirePlatformAdmin, requirePlatformPermission('platform.school_oversight.view'), async (_request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }

  try {
    const [result, applications] = await Promise.all([
      platformPool.query('SELECT * FROM get_platform_dashboard_statistics()'),
      platformPool.query(
        `SELECT COUNT(*)::int AS total
         FROM school_admin_applications
         WHERE status = 'pending_approval'`,
      ),
    ])
    const pendingApplications = applications.rows[0]?.total ?? 0
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      statistics: {
        ...result.rows[0],
        pending_school_admin_applications: pendingApplications,
      },
    })
  } catch (error) {
    next(error)
  }
})

export default router
