import { Router } from 'express'
import { z } from 'zod'
import { platformPool } from '../config/database.js'
import { requirePlatformAdmin } from '../middleware/platform-auth.js'

const router = Router()
const schoolIdSchema = z.string().uuid()

router.use(requirePlatformAdmin)

router.get('/schools/:schoolId/courses', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const schoolId = schoolIdSchema.safeParse(request.params.schoolId)
  if (!schoolId.success) return response.status(400).json({ message: 'Invalid school identifier.' })
  try {
    const result = await platformPool.query(
      `SELECT course.id, course.school_id AS "schoolId", course.name,
              course.course_code AS "courseCode", course.description
       FROM courses AS course
       JOIN schools AS school ON school.id = course.school_id
       WHERE course.school_id = $1 AND school.status = 'active'
       ORDER BY course.name`,
      [schoolId.data],
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ courses: result.rows })
  } catch (error) { next(error) }
})

router.get('/schools/:schoolId/assignments', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const schoolId = schoolIdSchema.safeParse(request.params.schoolId)
  if (!schoolId.success) return response.status(400).json({ message: 'Invalid school identifier.' })
  try {
    const result = await platformPool.query(
      `SELECT class_course.class_id AS "classId",
              class.name AS "className",
              class_course.course_id AS "courseId",
              course.name AS "courseName",
              course.course_code AS "courseCode",
              COUNT(DISTINCT student_assignment.student_id)::int AS "studentCount",
              class_course.assigned_at AS "assignedAt"
       FROM class_courses AS class_course
       JOIN schools AS school ON school.id = class_course.school_id
       JOIN classes AS class
         ON class.id = class_course.class_id
        AND class.school_id = class_course.school_id
       JOIN courses AS course
         ON course.id = class_course.course_id
        AND course.school_id = class_course.school_id
       LEFT JOIN student_class_assignments AS student_assignment
         ON student_assignment.class_id = class_course.class_id
        AND student_assignment.school_id = class_course.school_id
       WHERE class_course.school_id = $1 AND school.status = 'active'
       GROUP BY class_course.class_id, class.name, class_course.course_id,
                course.name, course.course_code, class_course.assigned_at
       ORDER BY class.name, course.name`,
      [schoolId.data],
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ assignments: result.rows })
  } catch (error) { next(error) }
})

router.get('/schools/:schoolId/classes', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const schoolId = schoolIdSchema.safeParse(request.params.schoolId)
  if (!schoolId.success) return response.status(400).json({ message: 'Invalid school identifier.' })
  try {
    const result = await platformPool.query(
      `SELECT class.id, class.name,
              COUNT(DISTINCT student_assignment.student_id)::int AS "studentCount"
       FROM classes AS class
       JOIN schools AS school ON school.id = class.school_id
       LEFT JOIN student_class_assignments AS student_assignment
         ON student_assignment.class_id = class.id
        AND student_assignment.school_id = class.school_id
       WHERE class.school_id = $1 AND school.status = 'active'
       GROUP BY class.id, class.name
       ORDER BY class.name`,
      [schoolId.data],
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ classes: result.rows })
  } catch (error) { next(error) }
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
    const result = await platformPool.query(
      `INSERT INTO courses (school_id, name, description)
       SELECT id, $2, $3 FROM schools WHERE id = $1 AND status = 'active'
       RETURNING id, school_id AS "schoolId", name, course_code AS "courseCode", description`,
      [schoolId.data, parsed.data.name, parsed.data.description ?? ''],
    )
    if (result.rowCount !== 1) {
      return response.status(404).json({ message: 'The selected active school could not be found.' })
    }
    response.status(201).json({ course: result.rows[0], message: 'Course added to the school catalogue.' })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
      return response.status(409).json({ message: 'A course with this name already exists for the selected school.' })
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
    const result = await platformPool.query(
      `INSERT INTO class_courses (school_id, class_id, course_id)
       SELECT school.id, class.id, course.id
       FROM schools AS school
       JOIN classes AS class ON class.school_id = school.id AND class.id = $3
       JOIN courses AS course ON course.school_id = school.id AND course.id = $2
       WHERE school.id = $1 AND school.status = 'active'
       ON CONFLICT (class_id, course_id) DO NOTHING
       RETURNING class_id AS "classId", course_id AS "courseId"`,
      [parsed.data.schoolId, parsed.data.courseId, parsed.data.classId],
    )
    if (result.rowCount !== 1) {
      const exists = await platformPool.query(
        `SELECT 1
         FROM schools AS school
         JOIN classes AS class ON class.school_id = school.id AND class.id = $3
         JOIN courses AS course ON course.school_id = school.id AND course.id = $2
         WHERE school.id = $1 AND school.status = 'active'`,
        [parsed.data.schoolId, parsed.data.courseId, parsed.data.classId],
      )
      if (!exists.rowCount) {
        return response.status(404).json({ message: 'The selected class and course must belong to the selected active school.' })
      }
      return response.status(409).json({ message: 'This course is already assigned to the selected class.' })
    }
    response.status(201).json({
      assignment: result.rows[0],
      message: 'Course assigned to the class. Students in this class will receive it automatically.',
    })
  } catch (error) { next(error) }
})

router.delete('/assignments', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const parsed = assignmentSchema.safeParse(request.body)
  if (!parsed.success) return response.status(400).json({ message: 'Provide a valid school, course and class.' })
  try {
    const result = await platformPool.query(
      `DELETE FROM class_courses
       WHERE school_id = $1 AND course_id = $2 AND class_id = $3
       RETURNING class_id`,
      [parsed.data.schoolId, parsed.data.courseId, parsed.data.classId],
    )
    if (result.rowCount !== 1) return response.status(404).json({ message: 'Course assignment not found for this class.' })
    response.status(204).end()
  } catch (error) { next(error) }
})

export default router
