import { Router } from 'express'
import { z } from 'zod'
import { platformPool, withPlatformAdminTransaction } from '../config/database.js'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'

const router = Router()
const schoolIdSchema = z.string().uuid()

router.use(requirePlatformAdmin)

async function requireCataloguePermission(client: import('pg').PoolClient, permission: 'platform.catalogue.view' | 'platform.catalogue.manage') {
  const result = await client.query('SELECT app.has_platform_permission($1) AS allowed', [permission])
  if (result.rows[0]?.allowed !== true) {
    const error = new Error('Platform catalogue permission required.') as Error & { code: string }
    error.code = '42501'
    throw error
  }
}

router.get('/schools/:schoolId/courses', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const schoolId = schoolIdSchema.safeParse(request.params.schoolId)
  if (!schoolId.success) return response.status(400).json({ message: 'Invalid school identifier.' })
  try {
    const courses = await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      const result = await client.query('SELECT app.get_platform_school_courses($1) AS data', [schoolId.data])
      return result.rows[0].data
    })
    response.setHeader('Cache-Control', 'no-store')
    response.json({ courses })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501') {
      return response.status(403).json({ message: 'You are not authorized to access this school operation.' })
    }
    next(error)
  }
})

router.get('/schools/:schoolId/assignments', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const schoolId = schoolIdSchema.safeParse(request.params.schoolId)
  if (!schoolId.success) return response.status(400).json({ message: 'Invalid school identifier.' })
  try {
    const assignments = await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      const result = await client.query('SELECT app.get_platform_school_assignments($1) AS data', [schoolId.data])
      return result.rows[0].data
    })
    response.setHeader('Cache-Control', 'no-store')
    response.json({ assignments })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501') {
      return response.status(403).json({ message: 'You are not authorized to access this school operation.' })
    }
    next(error)
  }
})

router.get('/schools/:schoolId/classes', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const schoolId = schoolIdSchema.safeParse(request.params.schoolId)
  if (!schoolId.success) return response.status(400).json({ message: 'Invalid school identifier.' })
  try {
    const classes = await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      const result = await client.query('SELECT app.get_platform_school_classes($1) AS data', [schoolId.data])
      return result.rows[0].data
    })
    response.setHeader('Cache-Control', 'no-store')
    response.json({ classes })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501') {
      return response.status(403).json({ message: 'You are not authorized to access this school operation.' })
    }
    next(error)
  }
})

const schoolCourseSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
}).strict()

router.post('/schools/:schoolId/courses', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const schoolId = schoolIdSchema.safeParse(request.params.schoolId)
  const parsed = schoolCourseSchema.safeParse(request.body)
  if (!schoolId.success || !parsed.success) {
    return response.status(400).json({ message: 'Provide a valid school, course name and description of at most 500 characters.' })
  }
  try {
    const course = await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      await requireCataloguePermission(client, 'platform.catalogue.manage')
      const school = await client.query("SELECT 1 FROM schools WHERE id = $1 AND status = 'active'", [schoolId.data])
      if (school.rowCount !== 1) return null
      const result = await client.query(
        `INSERT INTO courses (name, description)
         VALUES ($1, $2)
         RETURNING id, name, code AS "courseCode", description`,
        [parsed.data.name, parsed.data.description ?? ''],
      )
      return result.rows[0]
    })
    if (!course) return response.status(404).json({ message: 'The selected active school could not be found.' })
    response.status(201).json({ course, message: 'Course added to the global catalogue.' })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501') {
      return response.status(403).json({ message: 'You are not authorized to manage the global catalogue.' })
    }
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
      return response.status(409).json({ message: 'A course with this name already exists in the global catalogue.' })
    }
    next(error)
  }
})

const subjectSchema = z.object({
  courseId: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
}).strict()

router.get('/subjects', async (_request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  try {
    const subjects = await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      await requireCataloguePermission(client, 'platform.catalogue.view')
      const result = await client.query(
        `SELECT subject.id, subject.course_id AS "courseId", subject.name,
                subject.code AS "subjectCode", course.name AS "courseName"
         FROM subjects AS subject
         JOIN courses AS course ON course.id = subject.course_id
         WHERE subject.status = 'active' AND course.status = 'active'
         ORDER BY course.name, subject.name`,
      )
      return result.rows
    })
    response.setHeader('Cache-Control', 'no-store')
    response.json({ subjects })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501') {
      return response.status(403).json({ message: 'You are not authorized to access this school operation.' })
    }
    next(error)
  }
})

router.post('/subjects', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const parsed = subjectSchema.safeParse(request.body)
  if (!parsed.success) return response.status(400).json({ message: 'Provide a valid course and subject name.' })
  try {
    const subject = await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      await requireCataloguePermission(client, 'platform.catalogue.manage')
      const result = await client.query(
        `INSERT INTO subjects (course_id, name)
         SELECT course.id, $2 FROM courses AS course
          WHERE course.id = $1 AND course.status = 'active'
         RETURNING id, course_id AS "courseId", name, code AS "subjectCode"`,
        [parsed.data.courseId, parsed.data.name],
      )
      return result.rows[0] ?? null
    })
    if (!subject) return response.status(404).json({ message: 'The selected active course could not be found.' })
    response.status(201).json({ subject, message: 'Subject added to the global catalogue.' })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501') {
      return response.status(403).json({ message: 'You are not authorized to manage the global catalogue.' })
    }
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
      return response.status(409).json({ message: 'A subject with this code already exists in the selected course.' })
    }
    next(error)
  }
})

const assignmentSchema = z.object({
  schoolId: z.string().uuid(),
  courseId: z.string().uuid(),
  classId: z.string().uuid(),
}).strict()

router.post('/assignments', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const parsed = assignmentSchema.safeParse(request.body)
  if (!parsed.success) return response.status(400).json({ message: 'Provide a valid school, course and class.' })
  try {
    const result = await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      const assigned = await client.query(
        'SELECT app.set_platform_school_course_assignment($1, $2, $3, TRUE) AS already_assigned',
        [parsed.data.schoolId, parsed.data.courseId, parsed.data.classId],
      )
      return assigned.rows[0].already_assigned as boolean
    })
    if (result) return response.status(409).json({ message: 'This course is already assigned to the selected class.' })
    response.status(201).json({
      assignment: parsed.data,
      message: 'Course assigned to the class. Students in this class will receive it automatically.',
    })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501') {
      return response.status(403).json({ message: 'You are not authorized to access this school operation.' })
    }
    next(error)
  }
})

router.delete('/assignments', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const parsed = assignmentSchema.safeParse(request.body)
  if (!parsed.success) return response.status(400).json({ message: 'Provide a valid school, course and class.' })
  try {
    const removed = await withPlatformAdminTransaction(response.locals.platformAdmin.id, async (client) => {
      const result = await client.query(
        'SELECT app.set_platform_school_course_assignment($1, $2, $3, FALSE) AS was_assigned',
        [parsed.data.schoolId, parsed.data.courseId, parsed.data.classId],
      )
      return result.rows[0].was_assigned as boolean
    })
    if (!removed) return response.status(404).json({ message: 'Course assignment not found for this class.' })
    response.status(204).end()
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501') {
      return response.status(403).json({ message: 'You are not authorized to access this school operation.' })
    }
    next(error)
  }
})

export default router
