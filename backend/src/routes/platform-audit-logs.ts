import { Router } from 'express'
import { z } from 'zod'
import { platformPool, withPlatformAdminTransaction } from '../config/database.js'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'

const router = Router()
const querySchema = z.object({
  q: z.string().trim().max(120).optional(),
  actorType: z.enum(['student', 'teacher', 'school_admin', 'platform_admin', 'system']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
}).strict()

router.get('/', requirePlatformAdmin, async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const parsed = querySchema.safeParse(request.query)
  if (!parsed.success) return response.status(400).json({ message: 'Invalid audit log filters.' })
  const { q, actorType, limit, offset } = parsed.data

  try {
    const data = await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      const permission = await client.query(
        "SELECT app.has_platform_permission('platform.audit.view') AS allowed",
      )
      if (permission.rows[0]?.allowed !== true) {
        const error = new Error('Audit log access is not permitted.') as Error & { code: string }
        error.code = '42501'
        throw error
      }
      const values = [actorType ?? null, q || null]
      const where = `WHERE ($1::varchar IS NULL OR log.actor_type = $1)
        AND ($2::varchar IS NULL OR log.action ILIKE '%' || $2 || '%'
          OR log.resource_type ILIKE '%' || $2 || '%'
          OR COALESCE(log.actor_user_id::text, '') ILIKE '%' || $2 || '%'
          OR COALESCE(log.school_id::text, '') ILIKE '%' || $2 || '%')`
      const [rows, count] = await Promise.all([
        client.query(
          `SELECT log.id, log.school_id AS "schoolId", log.actor_user_id AS "actorUserId",
                  log.actor_type AS "actorType", log.action, log.resource_type AS "resourceType",
                  log.resource_id AS "resourceId", log.before_data AS "beforeData",
                  log.after_data AS "afterData", log.ip_address AS "ipAddress",
                  log.created_at AS "createdAt"
           FROM audit_logs AS log ${where}
           ORDER BY log.created_at DESC, log.id DESC
           LIMIT $3 OFFSET $4`,
          [...values, limit, offset],
        ),
        client.query(`SELECT COUNT(*)::int AS total FROM audit_logs AS log ${where}`, values),
      ])
      return { logs: rows.rows, total: count.rows[0]?.total ?? 0 }
    })
    response.setHeader('Cache-Control', 'no-store')
    response.json({ ...data, pagination: { limit, offset } })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501') {
      return response.status(403).json({ message: 'You are not authorized to view platform audit logs.' })
    }
    next(error)
  }
})

export default router
