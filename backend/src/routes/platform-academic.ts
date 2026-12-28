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
      `SELECT course.id, course.name,
              course.code AS "courseCode", course.description
       FROM courses AS course
       WHERE EXISTS (
         SELECT 1 FROM schools AS school
          WHERE school.id = $1 AND school.status = 'active'
       )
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
              course.code AS "courseCode",
              COUNT(DISTINCT student_assignment.student_id)::int AS "studentCount",
              class_course.assigned_at AS "assignedAt"
       FROM class_courses AS class_course
       JOIN schools AS school ON school.id = class_course.school_id
       JOIN classes AS class
         ON class.id = class_course.class_id
        AND class.school_id = class_course.school_id
       JOIN courses AS course
         ON course.id = class_course.course_id
        AND course.status = 'active'
       LEFT JOIN student_enrolments AS student_assignment
         ON student_assignment.class_id = class_course.class_id
        AND student_assignment.school_id = class_course.school_id
        AND student_assignment.status = 'active'
       WHERE class_course.school_id = $1 AND school.status = 'active'
       GROUP BY class_course.class_id, class.name, class_course.course_id,
                course.name, course.code, class_course.assigned_at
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
       LEFT JOIN student_enrolments AS student_assignment
         ON student_assignment.class_id = class.id
        AND student_assignment.school_id = class.school_id
        AND student_assignment.status = 'active'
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
      `INSERT INTO courses (name, description)
       SELECT $2, $3 FROM schools WHERE id = $1 AND status = 'active'
       RETURNING id, name, code AS "courseCode", description`,
      [schoolId.data, parsed.data.name, parsed.data.description ?? ''],
    )
    if (result.rowCount !== 1) {
      return response.status(404).json({ message: 'The selected active school could not be found.' })
    }
    response.status(201).json({ course: result.rows[0], message: 'Course added to the global catalogue.' })
  } catch (error) {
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
    const result = await platformPool.query(
      `SELECT subject.id, subject.course_id AS "courseId", subject.name,
              subject.code AS "subjectCode", course.name AS "courseName"
       FROM subjects AS subject
       JOIN courses AS course ON course.id = subject.course_id
       WHERE subject.status = 'active' AND course.status = 'active'
       ORDER BY course.name, subject.name`,
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ subjects: result.rows })
  } catch (error) { next(error) }
})

router.post('/subjects', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const parsed = subjectSchema.safeParse(request.body)
  if (!parsed.success) return response.status(400).json({ message: 'Provide a valid course and subject name.' })
  try {
    const result = await platformPool.query(
      `INSERT INTO subjects (course_id, name)
       SELECT course.id, $2 FROM courses AS course
        WHERE course.id = $1 AND course.status = 'active'
       RETURNING id, course_id AS "courseId", name, code AS "subjectCode"`,
      [parsed.data.courseId, parsed.data.name],
    )
    if (result.rowCount !== 1) return response.status(404).json({ message: 'The selected active course could not be found.' })
    response.status(201).json({ subject: result.rows[0], message: 'Subject added to the global catalogue.' })
  } catch (error) {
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
    const result = await platformPool.query(
      `INSERT INTO class_courses (school_id, class_id, course_id)
       SELECT school.id, class.id, course.id
       FROM schools AS school
       JOIN classes AS class ON class.school_id = school.id AND class.id = $3
       JOIN courses AS course ON course.id = $2
       WHERE school.id = $1 AND school.status = 'active'
       ON CONFLICT (class_id, course_id) DO UPDATE SET status = 'active', assigned_at = NOW()
       RETURNING class_id AS "classId", course_id AS "courseId"`,
      [parsed.data.schoolId, parsed.data.courseId, parsed.data.classId],
    )
    if (result.rowCount !== 1) {
      const exists = await platformPool.query(
        `SELECT 1
         FROM schools AS school
         JOIN classes AS class ON class.school_id = school.id AND class.id = $3
         JOIN courses AS course ON course.id = $2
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
