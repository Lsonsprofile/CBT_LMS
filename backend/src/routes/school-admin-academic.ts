import { Router, type RequestHandler } from 'express'
import { z } from 'zod'
import { withSchoolTransaction } from '../config/database.js'
import { requireSchoolUser, type SchoolUserIdentity } from '../middleware/school-auth.js'
import { requireUserPermission, userHasPermission } from '../middleware/user-permissions.js'

const router = Router()

const requireSchoolAdminPermission = (permission:
  | 'manageClasses' | 'createClass' | 'editClass' | 'deleteClass' | 'createCourse' | 'editCourse' | 'deleteCourse'
  | 'createSubject' | 'editSubject' | 'deleteSubject'
  | 'assignStudentsToClasses' | 'manageTeacherSubjects'): RequestHandler => {
  const permissionMap = {
    manageClasses: 'academics.view',
    createClass: 'academics.classes.create',
    editClass: 'academics.classes.edit',
    deleteClass: 'academics.classes.delete',
    createCourse: 'academics.courses.create',
    editCourse: 'academics.courses.edit',
    deleteCourse: 'academics.courses.delete',
    createSubject: 'academics.subjects.create',
    editSubject: 'academics.subjects.edit',
    deleteSubject: 'academics.subjects.delete',
    assignStudentsToClasses: 'academics.assign_students',
    manageTeacherSubjects: 'academics.assign_teachers',
  } as const
  return requireUserPermission(permissionMap[permission])
}

const nameSchema = z.object({
  name: z.string().trim().min(1).max(120),
}).strict()

const courseSchema = nameSchema.extend({
  description: z.string().trim().max(500).optional(),
}).strict()

const subjectSchema = nameSchema.extend({
  courseId: z.string().uuid(),
}).strict()

const assignmentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('class-course'), classId: z.string().uuid(), courseId: z.string().uuid() }),
  z.object({ type: z.literal('class-student'), classId: z.string().uuid(), studentId: z.string().uuid() }),
  z.object({ type: z.literal('subject-teacher'), subjectId: z.string().uuid(), teacherId: z.string().uuid() }),
])

const requireAssignmentPermission: RequestHandler = (request, response, next) => {
  const type = request.body?.type
  if (type === 'class-course') {
    return requireUserPermission('academics.courses.edit')(request, response, next)
  }
  if (type === 'class-student') {
    return requireSchoolAdminPermission('assignStudentsToClasses')(request, response, next)
  }
  if (type === 'subject-teacher') {
    return requireSchoolAdminPermission('manageTeacherSubjects')(request, response, next)
  }
  response.status(400).json({ message: 'Provide a valid academic assignment type.' })
}

const idSchema = z.string().uuid()

router.use(requireSchoolUser, (request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity | undefined
  if (user?.role !== 'school_admin') {
    response.status(403).json({ message: 'School administrator access required.' })
    return
  }
  next()
})

router.get('/', requireSchoolAdminPermission('manageClasses'), async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const data = await withSchoolTransaction(user.schoolId, async (client) => {
      // A transaction uses one PostgreSQL client. Execute its queries sequentially;
      // pg does not support concurrent client.query() calls on the same client.
      const classes = await client.query(
        'SELECT id, name FROM classes WHERE school_id = $1 ORDER BY name',
        [user.schoolId],
      )
      const courses = await client.query(
        'SELECT id, name, course_code AS "courseCode", description FROM courses WHERE school_id = $1 ORDER BY name',
        [user.schoolId],
      )
      const subjects = await client.query(
        `SELECT id, course_id AS "courseId", name
         FROM subjects WHERE school_id = $1 ORDER BY name`,
        [user.schoolId],
      )
      const students = await client.query(
        `SELECT id, first_name AS "firstName", last_name AS "lastName"
         FROM users WHERE school_id = $1 AND role = 'student' AND status = 'active'
         ORDER BY first_name, last_name`,
        [user.schoolId],
      )
      const teachers = await client.query(
        `SELECT teacher.id, teacher.first_name AS "firstName", teacher.last_name AS "lastName"
         FROM users AS teacher
         JOIN teacher_assignments AS platform_assignment
           ON platform_assignment.teacher_id = teacher.id
          AND platform_assignment.school_id = $1
         WHERE teacher.school_id = $1 AND teacher.role = 'teacher' AND teacher.status = 'active'
         ORDER BY teacher.first_name, teacher.last_name`,
        [user.schoolId],
      )
      const classStudents = await client.query(
        'SELECT class_id AS "classId", student_id AS "studentId" FROM student_class_assignments WHERE school_id = $1',
        [user.schoolId],
      )
      const courseStudents = await client.query(
        'SELECT course_id AS "courseId", student_id AS "studentId" FROM student_course_assignments WHERE school_id = $1',
        [user.schoolId],
      )
      const subjectTeachers = await client.query(
        'SELECT subject_id AS "subjectId", teacher_id AS "teacherId" FROM teacher_subject_assignments WHERE school_id = $1',
        [user.schoolId],
      )
      const classCourses = await client.query(
        'SELECT class_id AS "classId", course_id AS "courseId" FROM class_courses WHERE school_id = $1 ORDER BY class_id, course_id',
        [user.schoolId],
      )
      return {
        classes: classes.rows,
        courses: courses.rows,
        subjects: subjects.rows,
        students: students.rows,
        teachers: teachers.rows,
        assignments: {
          classStudents: classStudents.rows,
          courseStudents: courseStudents.rows,
          subjectTeachers: subjectTeachers.rows,
          classCourses: classCourses.rows,
        },
      }
    })
    const [canViewStudents, canAssignStudents, canAssignTeachers] = await Promise.all([
      userHasPermission(user.id, 'school_admin', 'students.view'),
      userHasPermission(user.id, 'school_admin', 'academics.assign_students'),
      userHasPermission(user.id, 'school_admin', 'academics.assign_teachers'),
    ])
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      ...data,
      students: canViewStudents || canAssignStudents ? data.students : [],
      teachers: canAssignTeachers ? data.teachers : [],
      assignments: {
        ...data.assignments,
        classStudents: canViewStudents || canAssignStudents ? data.assignments.classStudents : [],
        subjectTeachers: canAssignTeachers ? data.assignments.subjectTeachers : [],
        classCourses: data.assignments.classCourses,
        courseStudents: [],
      },
    })
  } catch (error) {
    next(error)
  }
})

router.post('/classes', requireSchoolAdminPermission('createClass'), async (request, response, next) => {
  const parsed = nameSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Provide a valid class name of at most 120 characters.' })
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

router.patch('/classes/:id', requireSchoolAdminPermission('editClass'), async (request, response, next) => {
  const id = idSchema.safeParse(request.params.id)
  const parsed = nameSchema.safeParse(request.body)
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

router.delete('/classes/:id', requireSchoolAdminPermission('deleteClass'), async (request, response, next) => {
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

router.post('/courses', requireSchoolAdminPermission('createCourse'), async (request, response, next) => {
  const parsed = courseSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Provide a course name and a description of at most 500 characters.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query(
        'INSERT INTO courses (school_id, name, description) VALUES ($1, $2, $3) RETURNING id, name, course_code AS "courseCode", description',
        [user.schoolId, parsed.data.name, parsed.data.description ?? ''],
      ),
    )
    response.status(201).json({ course: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

router.patch('/courses/:id', requireSchoolAdminPermission('editCourse'), async (request, response, next) => {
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
         RETURNING id, name, course_code AS "courseCode", description`,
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

router.delete('/courses/:id', requireSchoolAdminPermission('deleteCourse'), async (request, response, next) => {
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

router.post('/subjects', requireSchoolAdminPermission('createSubject'), async (request, response, next) => {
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

router.patch('/subjects/:id', requireSchoolAdminPermission('editSubject'), async (request, response, next) => {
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

router.delete('/subjects/:id', requireSchoolAdminPermission('deleteSubject'), async (request, response, next) => {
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

router.post('/assignments', requireAssignmentPermission, async (request, response, next) => {
  const parsed = assignmentSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Provide a valid academic assignment.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  const assignment = parsed.data
  try {
    const result = await withSchoolTransaction(user.schoolId, async (client) => {
      if (assignment.type === 'class-course') {
        return client.query(
          `INSERT INTO class_courses (school_id, class_id, course_id)
           SELECT $1, class.id, course.id
           FROM classes AS class
           JOIN courses AS course ON course.id = $3 AND course.school_id = $1
           WHERE class.id = $2 AND class.school_id = $1
           ON CONFLICT (class_id, course_id) DO UPDATE SET assigned_at = NOW()`,
          [user.schoolId, assignment.classId, assignment.courseId],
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
      return client.query(
        `INSERT INTO teacher_subject_assignments (school_id, subject_id, teacher_id)
         SELECT $1, subject.id, teacher.id FROM subjects AS subject
         JOIN users AS teacher ON teacher.id = $3 AND teacher.school_id = $1
         JOIN teacher_assignments AS platform_assignment
           ON platform_assignment.teacher_id = teacher.id AND platform_assignment.school_id = $1
         WHERE subject.id = $2 AND subject.school_id = $1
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

router.delete('/assignments', requireAssignmentPermission, async (request, response, next) => {
  const parsed = assignmentSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Provide a valid academic assignment.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  const assignment = parsed.data
  try {
    const result = await withSchoolTransaction(user.schoolId, async (client) => {
      if (assignment.type === 'class-course') {
        await client.query(
          `UPDATE timetable_entries
           SET status = 'draft', updated_at = NOW()
           WHERE school_id = $1 AND class_id = $2
             AND subject_id IN (
               SELECT id FROM subjects WHERE school_id = $1 AND course_id = $3
             )`,
          [user.schoolId, assignment.classId, assignment.courseId],
        )
        return client.query(
          'DELETE FROM class_courses WHERE school_id = $1 AND class_id = $2 AND course_id = $3',
          [user.schoolId, assignment.classId, assignment.courseId],
        )
      }
      if (assignment.type === 'class-student') {
        return client.query(
          'DELETE FROM student_class_assignments WHERE school_id = $1 AND class_id = $2 AND student_id = $3',
          [user.schoolId, assignment.classId, assignment.studentId],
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
