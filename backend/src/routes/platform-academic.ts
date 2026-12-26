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

router.get('/schools/:schoolId/students', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const schoolId = schoolIdSchema.safeParse(request.params.schoolId)
  if (!schoolId.success) return response.status(400).json({ message: 'Invalid school identifier.' })
  try {
    const result = await platformPool.query(
      `SELECT id, first_name AS "firstName", last_name AS "lastName", username
       FROM users
       WHERE school_id = $1 AND role = 'student' AND status = 'active'
       ORDER BY first_name, last_name, username`,
      [schoolId.data],
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ students: result.rows })
  } catch (error) { next(error) }
})

const assignmentSchema = z.object({
  schoolId: z.string().uuid(),
  courseId: z.string().uuid(),
  studentId: z.string().uuid(),
}).strict()

router.post('/assignments', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const parsed = assignmentSchema.safeParse(request.body)
  if (!parsed.success) return response.status(400).json({ message: 'Provide a valid school, course and student.' })
  try {
    const result = await platformPool.query(
      `INSERT INTO student_course_assignments (school_id, course_id, student_id)
       SELECT school.id, course.id, student.id
       FROM schools AS school
       JOIN courses AS course ON course.school_id = school.id AND course.id = $2
       JOIN users AS student ON student.school_id = school.id AND student.id = $3
       WHERE school.id = $1 AND school.status = 'active'
         AND student.role = 'student' AND student.status = 'active'
       ON CONFLICT (course_id, student_id) DO NOTHING
       RETURNING course_id AS "courseId", student_id AS "studentId"`,
      [parsed.data.schoolId, parsed.data.courseId, parsed.data.studentId],
    )
    if (result.rowCount !== 1) {
      const exists = await platformPool.query(
        `SELECT 1 FROM courses course
         JOIN users student ON student.school_id = course.school_id
         JOIN schools school ON school.id = course.school_id
         WHERE course.id = $1 AND student.id = $2 AND school.id = $3
           AND school.status = 'active' AND student.role = 'student' AND student.status = 'active'`,
        [parsed.data.courseId, parsed.data.studentId, parsed.data.schoolId],
      )
      if (!exists.rowCount) return response.status(404).json({ message: 'Course and active student must belong to the selected active school.' })
      return response.status(409).json({ message: 'This course is already assigned to the student.' })
    }
    response.status(201).json({ assignment: result.rows[0], message: 'Course assigned to the student.' })
  } catch (error) { next(error) }
})

router.delete('/assignments', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const parsed = assignmentSchema.safeParse(request.body)
  if (!parsed.success) return response.status(400).json({ message: 'Provide a valid school, course and student.' })
  try {
    const result = await platformPool.query(
      `DELETE FROM student_course_assignments assignment
       USING courses course, users student, schools school
       WHERE assignment.school_id = $1 AND assignment.course_id = $2
         AND assignment.student_id = $3
         AND course.id = assignment.course_id AND course.school_id = school.id
         AND student.id = assignment.student_id AND student.school_id = school.id
       RETURNING assignment.course_id`,
      [parsed.data.schoolId, parsed.data.courseId, parsed.data.studentId],
    )
    if (result.rowCount !== 1) return response.status(404).json({ message: 'Course assignment not found.' })
    response.status(204).end()
  } catch (error) { next(error) }
})

export default router
