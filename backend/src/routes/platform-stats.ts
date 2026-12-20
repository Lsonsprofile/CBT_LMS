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
    const result = await platformPool.query('SELECT * FROM get_platform_dashboard_statistics()')
    response.setHeader('Cache-Control', 'no-store')
    response.json({ statistics: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

export default router
