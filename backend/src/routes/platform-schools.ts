import { Router } from 'express'
import { z } from 'zod'
import { platformPool } from '../config/database.js'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'

const router = Router()

const schoolListQuerySchema = z.object({
  status: z.enum(['pending_approval', 'active', 'rejected']).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
}).strict()

router.get('/', requirePlatformAdmin, async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }

  const parsed = schoolListQuerySchema.safeParse(request.query)
  if (!parsed.success) {
    response.status(400).json({
      message: 'Invalid school list filters.',
      errors: parsed.error.flatten().fieldErrors,
    })
    return
  }

  const { status, q, limit, offset } = parsed.data
  const search = q || null

  try {
    const values = [status ?? null, search]
    const [schoolsResult, countResult] = await Promise.all([
      platformPool.query(
        `SELECT id, name, slug,
                registration_enabled AS "registrationEnabled",
                approval_status AS "approvalStatus",
                created_at AS "createdAt",
                approved_at AS "approvedAt"
         FROM schools
         WHERE ($1::varchar IS NULL OR approval_status = $1)
           AND ($2::varchar IS NULL OR name ILIKE '%' || $2 || '%' OR slug ILIKE '%' || $2 || '%')
         ORDER BY created_at DESC, name ASC
         LIMIT $3 OFFSET $4`,
        [...values, limit, offset],
      ),
      platformPool.query(
        `SELECT COUNT(*)::int AS total
         FROM schools
         WHERE ($1::varchar IS NULL OR approval_status = $1)
           AND ($2::varchar IS NULL OR name ILIKE '%' || $2 || '%' OR slug ILIKE '%' || $2 || '%')`,
        values,
      ),
    ])

    response.setHeader('Cache-Control', 'no-store')
    response.json({
      schools: schoolsResult.rows,
      pagination: {
        total: countResult.rows[0]?.total ?? 0,
        limit,
        offset,
      },
    })
  } catch (error) {
    next(error)
  }
})

export default router
