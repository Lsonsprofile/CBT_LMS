import { Router } from 'express'
import { platformPool } from '../config/database.js'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'
import { getSchoolAdminApplications } from '../services/prototype-json-store.js'

const router = Router()

router.get('/', requirePlatformAdmin, async (_request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }

  try {
    const [result, applications] = await Promise.all([
      platformPool.query('SELECT * FROM get_platform_dashboard_statistics()'),
      getSchoolAdminApplications(),
    ])
    const pendingApplications = applications.filter((application) => application.status === 'pending_approval').length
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
