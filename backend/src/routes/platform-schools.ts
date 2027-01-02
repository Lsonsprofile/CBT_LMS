import { Router } from 'express'
import { randomInt, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { QueryResult } from 'pg'
import { platformPool } from '../config/database.js'
import { requirePlatformAdmin, requirePlatformPermission } from '../middleware/platform-auth.js'

const router = Router()
const schoolStatusSchema = z.enum(['suspended', 'active', 'deactivated'])
const createSchoolSchema = z.object({
  name: z.string().trim().min(2).max(160)
    .refine((value) => !value.split('').some((character) => {
      const code = character.charCodeAt(0)
      return code <= 0x1F || code === 0x7F
    }), 'Enter a valid school name.'),
}).strict()

const schoolListQuerySchema = z.object({
  status: schoolStatusSchema.optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
}).strict()

function createSchoolSlug(name: string): string {
  const base = name.normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70)
    .replace(/-+$/g, '') || 'school'
  return `${base}-${randomUUID().slice(0, 8)}`
}

router.get('/', requirePlatformAdmin, requirePlatformPermission('platform.schools.view'), async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }
  const parsed = schoolListQuerySchema.safeParse(request.query)
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid school list filters.', errors: parsed.error.flatten().fieldErrors })
    return
  }
  const { status, q, limit, offset } = parsed.data
  const search = q || null
  try {
    const values = [status ?? null, search]
    const [schoolsResult, countResult] = await Promise.all([
      platformPool.query(
        `SELECT id, name, slug, school_code AS "schoolCode",
                registration_enabled AS "registrationEnabled", status,
                created_at AS "createdAt"
         FROM schools
         WHERE ($1::varchar IS NULL OR status = $1)
           AND ($2::varchar IS NULL OR name ILIKE '%' || $2 || '%' OR slug ILIKE '%' || $2 || '%')
         ORDER BY created_at DESC, name ASC LIMIT $3 OFFSET $4`,
        [...values, limit, offset],
      ),
      platformPool.query(
        `SELECT COUNT(*)::int AS total FROM schools
         WHERE ($1::varchar IS NULL OR status = $1)
           AND ($2::varchar IS NULL OR name ILIKE '%' || $2 || '%' OR slug ILIKE '%' || $2 || '%')`,
        values,
      ),
    ])
    response.setHeader('Cache-Control', 'no-store')
    response.json({ schools: schoolsResult.rows, pagination: { total: countResult.rows[0]?.total ?? 0, limit, offset } })
  } catch (error) {
    next(error)
  }
})

router.post('/', requirePlatformAdmin, requirePlatformPermission('platform.schools.manage'), async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }
  const parsed = createSchoolSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Enter a valid school name.', errors: parsed.error.flatten().fieldErrors })
    return
  }
  try {
    const slug = createSchoolSlug(parsed.data.name)
    let result: QueryResult<{
      id: string
      name: string
      slug: string
      schoolCode: string
      status: string
      registrationEnabled: boolean
      createdAt: Date
    }> | undefined
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const schoolCode = String(randomInt(100000, 1000000))
      try {
        result = await platformPool.query<{
          id: string
          name: string
          slug: string
          schoolCode: string
          status: string
          registrationEnabled: boolean
          createdAt: Date
        }>(
          `INSERT INTO schools (name, slug, school_code, registration_enabled, status)
           VALUES ($1, $2, $3, FALSE, 'suspended')
           RETURNING id, name, slug, school_code AS "schoolCode", status,
                     registration_enabled AS "registrationEnabled",
                     created_at AS "createdAt"`,
          [parsed.data.name, slug, schoolCode],
        )
        break
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === '23505'
          && 'constraint' in error && error.constraint === 'schools_school_code_unique') {
          continue
        }
        throw error
      }
    }
    if (!result?.rowCount) {
      response.status(503).json({ message: 'A unique school registration code could not be generated. Please try again.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.status(201).json({
      message: 'School created in Suspended status. Activate it when it is ready.',
      school: result.rows[0],
    })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '23505') {
      response.status(409).json({ message: 'A school with a similar name already exists.' })
      return
    }
    next(error)
  }
})

router.patch('/:schoolId/registration', requirePlatformAdmin, requirePlatformPermission('platform.schools.manage'), async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }
  const schoolId = z.string().uuid().safeParse(request.params.schoolId)
  const parsed = z.object({ registrationEnabled: z.boolean() }).strict().safeParse(request.body)
  if (!schoolId.success || !parsed.success) {
    response.status(400).json({ message: 'Provide a valid school identifier and registration setting.' })
    return
  }
  try {
    const result = await platformPool.query(
      `UPDATE schools SET registration_enabled = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING id, name, status, registration_enabled AS "registrationEnabled"`,
      [schoolId.data, parsed.data.registrationEnabled],
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'School not found.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      message: `Student registration ${parsed.data.registrationEnabled ? 'enabled' : 'disabled'} for this school.`,
      school: result.rows[0],
    })
  } catch (error) {
    next(error)
  }
})

router.patch('/:schoolId/status', requirePlatformAdmin, requirePlatformPermission('platform.schools.manage'), async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }
  const schoolId = z.string().uuid().safeParse(request.params.schoolId)
  const parsed = z.object({ status: schoolStatusSchema }).strict().safeParse(request.body)
  if (!schoolId.success || !parsed.success) {
    response.status(400).json({ message: 'Provide a valid school identifier and status.' })
    return
  }
  try {
    const result = await platformPool.query(
      `UPDATE schools SET status = $2
       WHERE id = $1
       RETURNING id, name, status, registration_enabled AS "registrationEnabled"`,
      [schoolId.data, parsed.data.status],
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'School not found.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({ message: `School status changed to ${parsed.data.status}.`, school: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

export default router
