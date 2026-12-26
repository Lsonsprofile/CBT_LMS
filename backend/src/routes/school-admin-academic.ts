import { Router, type RequestHandler } from 'express'
import { z } from 'zod'
import { withSchoolTransaction } from '../config/database.js'
import { requireSchoolUser, type SchoolUserIdentity } from '../middleware/school-auth.js'

const router = Router()

const requireSchoolAdminPermission = (permission: 'manageClasses'): RequestHandler =>
  async (_request, response, next) => {
    const user = response.locals.schoolUser as SchoolUserIdentity | undefined
    if (!user?.email || !user.schoolId) {
      response.status(403).json({ message: 'This administrator account has no assigned platform permissions.' })
      return
    }
    try {
      const result = await withSchoolTransaction(user.schoolId, (client) =>
        client.query<{ granted: string | null }>(
          `SELECT permissions ->> $3 AS granted
           FROM school_admin_applications
           WHERE status = 'approved'
             AND LOWER(google_email) = LOWER($1)
             AND assigned_school_id = $2
           LIMIT 1`,
          [user.email, user.schoolId, permission],
        ),
      )
      if (result.rows[0]?.granted !== 'true') {
        response.status(403).json({ message: 'The Super Admin has not granted this permission for your assigned school.' })
        return
      }
      next()
    } catch (error) {
      next(error)
    }
  }

const nameSchema = z.object({
  name: z.string().trim().min(1).max(120),
}).strict()

const classNameSchema = z.object({
  name: z.string().trim().min(1).max(100),
}).strict()

const courseSchema = nameSchema.extend({
  description: z.string().trim().max(500).optional(),
}).strict()

const subjectSchema = nameSchema.extend({
  courseId: z.string().uuid(),
}).strict()

const assignmentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('class-teacher'), classId: z.string().uuid(), teacherId: z.string().uuid() }),
  z.object({ type: z.literal('class-student'), classId: z.string().uuid(), studentId: z.string().uuid() }),
  z.object({ type: z.literal('course-student'), courseId: z.string().uuid(), studentId: z.string().uuid() }),
  z.object({ type: z.literal('subject-teacher'), subjectId: z.string().uuid(), teacherId: z.string().uuid() }),
])

const idSchema = z.string().uuid()

router.use(requireSchoolUser, (request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity | undefined
  if (user?.role !== 'school_admin') {
    response.status(403).json({ message: 'School administrator access required.' })
    return
  }
  next()
}, requireSchoolAdminPermission('manageClasses'))

router.get('/', async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const data = await withSchoolTransaction(user.schoolId, async (client) => {
      const [classes, courses, subjects, students, teachers, classTeachers, classStudents, courseStudents, subjectTeachers] =
        await Promise.all([
          client.query('SELECT id, name FROM classes WHERE school_id = $1 ORDER BY name', [user.schoolId]),
          client.query('SELECT id, name, description FROM courses WHERE school_id = $1 ORDER BY name', [user.schoolId]),
          client.query(
            `SELECT id, course_id AS "courseId", name
             FROM subjects WHERE school_id = $1 ORDER BY name`,
            [user.schoolId],
          ),
          client.query(
            `SELECT id, first_name AS "firstName", last_name AS "lastName"
             FROM users WHERE school_id = $1 AND role = 'student' AND status = 'active'
             ORDER BY first_name, last_name`,
            [user.schoolId],
          ),
          client.query(
            `SELECT id, first_name AS "firstName", last_name AS "lastName"
             FROM users WHERE school_id = $1 AND role = 'teacher' AND status = 'active'
             ORDER BY first_name, last_name`,
            [user.schoolId],
          ),
          client.query('SELECT class_id AS "classId", teacher_id AS "teacherId" FROM class_teacher_assignments WHERE school_id = $1', [user.schoolId]),
          client.query('SELECT class_id AS "classId", student_id AS "studentId" FROM student_class_assignments WHERE school_id = $1', [user.schoolId]),
          client.query('SELECT course_id AS "courseId", student_id AS "studentId" FROM student_course_assignments WHERE school_id = $1', [user.schoolId]),
          client.query('SELECT subject_id AS "subjectId", teacher_id AS "teacherId" FROM teacher_subject_assignments WHERE school_id = $1', [user.schoolId]),
        ])
      return {
        classes: classes.rows,
        courses: courses.rows,
        subjects: subjects.rows,
        students: students.rows,
        teachers: teachers.rows,
        assignments: {
          classTeachers: classTeachers.rows,
          classStudents: classStudents.rows,
          courseStudents: courseStudents.rows,
          subjectTeachers: subjectTeachers.rows,
        },
      }
    })
    response.setHeader('Cache-Control', 'no-store')
    response.json(data)
  } catch (error) {
    next(error)
  }
})

router.post('/classes', async (request, response, next) => {
  const parsed = classNameSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Provide a class name of 1 to 100 characters.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query(
        'INSERT INTO classes (school_id, name) VALUES ($1, $2) RETURNING id, name',
        [user.schoolId, parsed.data.name],
      ),
    )
    response.status(201).json({ class: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

router.patch('/classes/:id', async (request, response, next) => {
  const id = idSchema.safeParse(request.params.id)
  const parsed = classNameSchema.safeParse(request.body)
  if (!id.success || !parsed.success) {
    response.status(400).json({ message: 'Provide a valid class identifier and name.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query(
        'UPDATE classes SET name = $3 WHERE id = $1 AND school_id = $2 RETURNING id, name',
        [id.data, user.schoolId, parsed.data.name],
      ),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Class not found in your school.' })
      return
    }
    response.json({ class: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

router.delete('/classes/:id', async (request, response, next) => {
  const id = idSchema.safeParse(request.params.id)
  if (!id.success) {
    response.status(400).json({ message: 'Invalid class identifier.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query('DELETE FROM classes WHERE id = $1 AND school_id = $2 RETURNING id', [id.data, user.schoolId]),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Class not found in your school.' })
      return
    }
    response.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.post('/courses', async (request, response, next) => {
  const parsed = courseSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Provide a course name and a description of at most 500 characters.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query(
        'INSERT INTO courses (school_id, name, description) VALUES ($1, $2, $3) RETURNING id, name, description',
        [user.schoolId, parsed.data.name, parsed.data.description ?? ''],
      ),
    )
    response.status(201).json({ course: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

router.patch('/courses/:id', async (request, response, next) => {
  const id = idSchema.safeParse(request.params.id)
  const parsed = courseSchema.safeParse(request.body)
  if (!id.success || !parsed.success) {
    response.status(400).json({ message: 'Provide a valid course identifier, name and description.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query(
        `UPDATE courses SET name = $3, description = $4
         WHERE id = $1 AND school_id = $2
         RETURNING id, name, description`,
        [id.data, user.schoolId, parsed.data.name, parsed.data.description ?? ''],
      ),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Course not found in your school.' })
      return
    }
    response.json({ course: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

router.delete('/courses/:id', async (request, response, next) => {
  const id = idSchema.safeParse(request.params.id)
  if (!id.success) {
    response.status(400).json({ message: 'Invalid course identifier.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query('DELETE FROM courses WHERE id = $1 AND school_id = $2 RETURNING id', [id.data, user.schoolId]),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Course not found in your school.' })
      return
    }
    response.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.post('/subjects', async (request, response, next) => {
  const parsed = subjectSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Provide a subject name and a valid course.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query(
        `INSERT INTO subjects (school_id, course_id, name)
         SELECT $1, id, $3 FROM courses WHERE id = $2 AND school_id = $1
         RETURNING id, course_id AS "courseId", name`,
        [user.schoolId, parsed.data.courseId, parsed.data.name],
      ),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Course not found in your school.' })
      return
    }
    response.status(201).json({ subject: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

router.patch('/subjects/:id', async (request, response, next) => {
  const id = idSchema.safeParse(request.params.id)
  const parsed = subjectSchema.safeParse(request.body)
  if (!id.success || !parsed.success) {
    response.status(400).json({ message: 'Provide a valid subject identifier, name and course.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query(
        `UPDATE subjects AS subject SET name = $4, course_id = course.id
         FROM courses AS course
         WHERE subject.id = $1 AND subject.school_id = $2
           AND course.id = $3 AND course.school_id = $2
         RETURNING subject.id, subject.course_id AS "courseId", subject.name`,
        [id.data, user.schoolId, parsed.data.courseId, parsed.data.name],
      ),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Subject or course not found in your school.' })
      return
    }
    response.json({ subject: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

router.delete('/subjects/:id', async (request, response, next) => {
  const id = idSchema.safeParse(request.params.id)
  if (!id.success) {
    response.status(400).json({ message: 'Invalid subject identifier.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query('DELETE FROM subjects WHERE id = $1 AND school_id = $2 RETURNING id', [id.data, user.schoolId]),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Subject not found in your school.' })
      return
    }
    response.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.post('/assignments', async (request, response, next) => {
  const parsed = assignmentSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Provide a valid academic assignment.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  const assignment = parsed.data
  try {
    const result = await withSchoolTransaction(user.schoolId, async (client) => {
      if (assignment.type === 'class-teacher') {
        return client.query(
          `INSERT INTO class_teacher_assignments (school_id, class_id, teacher_id)
           SELECT $1, class.id, teacher.id FROM classes AS class, users AS teacher
           WHERE class.id = $2 AND class.school_id = $1
             AND teacher.id = $3 AND teacher.school_id = $1
             AND teacher.role = 'teacher' AND teacher.status = 'active'
           ON CONFLICT DO NOTHING`,
          [user.schoolId, assignment.classId, assignment.teacherId],
        )
      }
      if (assignment.type === 'class-student') {
        return client.query(
          `INSERT INTO student_class_assignments (school_id, class_id, student_id)
           SELECT $1, class.id, student.id FROM classes AS class, users AS student
           WHERE class.id = $2 AND class.school_id = $1
             AND student.id = $3 AND student.school_id = $1
             AND student.role = 'student' AND student.status = 'active'
           ON CONFLICT (student_id) DO UPDATE
             SET class_id = EXCLUDED.class_id, assigned_at = NOW()
           WHERE student_class_assignments.school_id = EXCLUDED.school_id`,
          [user.schoolId, assignment.classId, assignment.studentId],
        )
      }
      if (assignment.type === 'course-student') {
        return client.query(
          `INSERT INTO student_course_assignments (school_id, course_id, student_id)
           SELECT $1, course.id, student.id FROM courses AS course, users AS student
           WHERE course.id = $2 AND course.school_id = $1
             AND student.id = $3 AND student.school_id = $1
             AND student.role = 'student' AND student.status = 'active'
           ON CONFLICT DO NOTHING`,
          [user.schoolId, assignment.courseId, assignment.studentId],
        )
      }
      return client.query(
        `INSERT INTO teacher_subject_assignments (school_id, subject_id, teacher_id)
         SELECT $1, subject.id, teacher.id FROM subjects AS subject, users AS teacher
         WHERE subject.id = $2 AND subject.school_id = $1
           AND teacher.id = $3 AND teacher.school_id = $1
           AND teacher.role = 'teacher' AND teacher.status = 'active'
         ON CONFLICT DO NOTHING`,
        [user.schoolId, assignment.subjectId, assignment.teacherId],
      )
    })
    if (result.rowCount === 0) {
      response.status(404).json({ message: 'Select records belonging to your school and try again.' })
      return
    }
    response.status(204).end()
  } catch (error) {
    next(error)
  }
})

router.delete('/assignments', async (request, response, next) => {
  const parsed = assignmentSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Provide a valid academic assignment.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  const assignment = parsed.data
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) => {
      if (assignment.type === 'class-teacher') {
        return client.query(
          'DELETE FROM class_teacher_assignments WHERE school_id = $1 AND class_id = $2 AND teacher_id = $3',
          [user.schoolId, assignment.classId, assignment.teacherId],
        )
      }
      if (assignment.type === 'class-student') {
        return client.query(
          'DELETE FROM student_class_assignments WHERE school_id = $1 AND class_id = $2 AND student_id = $3',
          [user.schoolId, assignment.classId, assignment.studentId],
        )
      }
      if (assignment.type === 'course-student') {
        return client.query(
          'DELETE FROM student_course_assignments WHERE school_id = $1 AND course_id = $2 AND student_id = $3',
          [user.schoolId, assignment.courseId, assignment.studentId],
        )
      }
      return client.query(
        'DELETE FROM teacher_subject_assignments WHERE school_id = $1 AND subject_id = $2 AND teacher_id = $3',
        [user.schoolId, assignment.subjectId, assignment.teacherId],
      )
    })
    if (result.rowCount === 0) {
      response.status(404).json({ message: 'Academic assignment not found in your school.' })
      return
    }
    response.status(204).end()
  } catch (error) {
    next(error)
  }
})

export default router
