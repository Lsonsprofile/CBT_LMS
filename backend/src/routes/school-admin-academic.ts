import { Router, type RequestHandler } from 'express'
import { z } from 'zod'
import { withSchoolMembershipTransaction } from '../config/database.js'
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

const assignmentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('class-course'), classId: z.string().uuid(), courseId: z.string().uuid() }),
  z.object({ type: z.literal('class-student'), classId: z.string().uuid(), studentId: z.string().uuid() }),
  z.object({ type: z.literal('subject-teacher'), classId: z.string().uuid(), subjectId: z.string().uuid(), teacherId: z.string().uuid() }),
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
  const session = response.locals.schoolSession as { membershipId?: string } | undefined
  try {
    const data = await withSchoolMembershipTransaction(user.id, user.schoolId, async (client) => {
      // A transaction uses one PostgreSQL client. Execute its queries sequentially;
      // pg does not support concurrent client.query() calls on the same client.
      const classes = await client.query(
        'SELECT id, name FROM classes WHERE school_id = $1 ORDER BY name',
        [user.schoolId],
      )
      const courses = await client.query(
        "SELECT id, name, code AS \"courseCode\", description FROM courses WHERE status = 'active' ORDER BY name",
      )
      const subjects = await client.query(
        `SELECT id, course_id AS "courseId", name
         FROM subjects WHERE status = 'active' ORDER BY name`,
      )
      const students = await client.query(
        `SELECT account.id, account.first_name AS "firstName", account.last_name AS "lastName"
         FROM school_memberships AS membership
         JOIN roles AS role ON role.id = membership.role_id AND role.key = 'student'
         JOIN users AS account ON account.id = membership.user_id
         WHERE membership.school_id = $1 AND membership.status = 'active'
           AND account.status = 'active'
         ORDER BY account.first_name, account.last_name`,
        [user.schoolId],
      )
      const teachers = await client.query(
        `SELECT teacher.id, teacher.first_name AS "firstName", teacher.last_name AS "lastName"
         FROM school_memberships AS membership
         JOIN roles AS role ON role.id = membership.role_id AND role.key = 'teacher'
         JOIN users AS teacher ON teacher.id = membership.user_id
         WHERE membership.school_id = $1 AND membership.status = 'active'
           AND teacher.status = 'active'
         ORDER BY teacher.first_name, teacher.last_name`,
        [user.schoolId],
      )
      const classStudents = await client.query(
        "SELECT class_id AS \"classId\", student_id AS \"studentId\" FROM student_enrolments WHERE school_id = $1 AND status = 'active'",
        [user.schoolId],
      )
      const courseStudents = await client.query(
        'SELECT course_id AS "courseId", student_id AS "studentId" FROM student_course_assignments WHERE school_id = $1',
        [user.schoolId],
      )
      const subjectTeachers = await client.query(
        'SELECT class_id AS "classId", subject_id AS "subjectId", teacher_id AS "teacherId" FROM teacher_assignments WHERE school_id = $1 AND role_type = \'subject_teacher\'',
        [user.schoolId],
      )
      const classCourses = await client.query(
        'SELECT class_id AS "classId", course_id AS "courseId" FROM class_courses WHERE school_id = $1 AND status = \'active\' ORDER BY class_id, course_id',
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
      userHasPermission(user.id, 'school_admin', 'students.view', session?.membershipId),
      userHasPermission(user.id, 'school_admin', 'academics.assign_students', session?.membershipId),
      userHasPermission(user.id, 'school_admin', 'academics.assign_teachers', session?.membershipId),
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
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, (client) =>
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
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, (client) =>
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
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, (client) =>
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

router.post('/courses', requireSchoolAdminPermission('createCourse'), (_request, response) => {
  response.status(403).json({ message: 'The global course catalogue is managed by the Platform Admin.' })
})

router.patch('/courses/:id', requireSchoolAdminPermission('editCourse'), (_request, response) => {
  response.status(403).json({ message: 'The global course catalogue is managed by the Platform Admin.' })
})

router.delete('/courses/:id', requireSchoolAdminPermission('deleteCourse'), (_request, response) => {
  response.status(403).json({ message: 'The global course catalogue is managed by the Platform Admin.' })
})

router.post('/subjects', requireSchoolAdminPermission('createSubject'), (_request, response) => {
  response.status(403).json({ message: 'The global subject catalogue is managed by the Platform Admin.' })
})

router.patch('/subjects/:id', requireSchoolAdminPermission('editSubject'), (_request, response) => {
  response.status(403).json({ message: 'The global subject catalogue is managed by the Platform Admin.' })
})

router.delete('/subjects/:id', requireSchoolAdminPermission('deleteSubject'), (_request, response) => {
  response.status(403).json({ message: 'The global subject catalogue is managed by the Platform Admin.' })
})


const materialSchema = z.object({
  classId: z.string().uuid(),
  subjectId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).default(''),
}).strict()

router.get('/materials', requireUserPermission('academics.materials.manage'), async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, (client) =>
      client.query(
        `SELECT material.id, material.title, material.description,
                material.created_at AS "createdAt",
                class.name AS "className", subject.name AS "subjectName",
                course.name AS "courseName"
           FROM public.learning_materials AS material
           JOIN public.classes AS class
             ON class.id = material.class_id AND class.school_id = material.school_id
           JOIN public.subjects AS subject
             ON subject.id = material.subject_id AND subject.school_id = material.school_id
           JOIN public.courses AS course ON course.id = subject.course_id
          WHERE material.school_id = $1
          ORDER BY material.created_at DESC, material.title ASC
          LIMIT 200`,
        [user.schoolId],
      ),
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ materials: result.rows })
  } catch (error) { next(error) }
})

router.post('/materials', requireUserPermission('academics.materials.manage'), async (request, response, next) => {
  const parsed = materialSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Provide a valid class, subject, title and description.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  const { classId, subjectId, title, description } = parsed.data
  try {
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, (client) =>
      client.query(
        `INSERT INTO public.learning_materials
           (school_id, class_id, subject_id, title, description, created_by)
         SELECT $1, class.id, subject.id, $4, $5, $6
           FROM public.classes AS class
           JOIN public.subjects AS subject
             ON subject.id = $3 AND subject.school_id = $1
           JOIN public.class_courses AS allocation
             ON allocation.school_id = $1
            AND allocation.class_id = class.id
            AND allocation.course_id = subject.course_id
            AND allocation.status = 'active'
          WHERE class.id = $2 AND class.school_id = $1
         RETURNING id, title, description, created_at AS "createdAt"`,
        [user.schoolId, classId, subjectId, title, description, user.id],
      ),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'That subject is not assigned to the selected class in your school.' })
      return
    }
    response.status(201).json({ material: result.rows[0] })
  } catch (error) { next(error) }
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
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, async (client) => {
      if (assignment.type === 'class-course') {
        return client.query(
          `INSERT INTO class_courses (school_id, class_id, course_id)
           SELECT $1, class.id, course.id
           FROM classes AS class
           JOIN courses AS course ON course.id = $3
           WHERE class.id = $2 AND class.school_id = $1
           ON CONFLICT (class_id, course_id) DO UPDATE SET status = 'active', assigned_at = NOW()`,
          [user.schoolId, assignment.classId, assignment.courseId],
        )
      }
      if (assignment.type === 'class-student') {
        // Validate both tenant-owned records before closing any previous
        // enrolment. An invalid cross-school request must have no side effects.
        return client.query(
          `WITH valid_target AS MATERIALIZED (
             SELECT class.id AS class_id, student.id AS student_id
             FROM classes AS class
             JOIN school_memberships AS membership
               ON membership.school_id = $1 AND membership.user_id = $3
              AND membership.status = 'active'
             JOIN roles AS role ON role.id = membership.role_id AND role.key = 'student'
             JOIN users AS student ON student.id = membership.user_id
             WHERE class.id = $2 AND class.school_id = $1
               AND student.status = 'active'
           ),
           closed_previous AS (
             UPDATE student_enrolments
             SET status = 'completed'
             WHERE school_id = $1 AND student_id = $3
               AND status = 'active' AND class_id <> $2
               AND EXISTS (SELECT 1 FROM valid_target)
             RETURNING 1
           )
           INSERT INTO student_enrolments (school_id, class_id, student_id, status)
           SELECT $1, valid_target.class_id, valid_target.student_id, 'active'
           FROM valid_target
           CROSS JOIN (SELECT COUNT(*) FROM closed_previous) AS previous_rows
           ON CONFLICT (school_id, class_id, student_id) DO UPDATE
             SET status = 'active', enrolled_at = NOW()`,
          [user.schoolId, assignment.classId, assignment.studentId],
        )
      }
      return client.query(
        `INSERT INTO teacher_assignments
           (school_id, teacher_id, role_type, class_id, subject_id, course_id)
         SELECT $1, teacher.id, 'subject_teacher', class.id, subject.id, subject.course_id
         FROM classes AS class
         JOIN subjects AS subject ON subject.id = $4
         JOIN class_courses AS allocation
           ON allocation.school_id = $1
          AND allocation.class_id = class.id
          AND allocation.course_id = subject.course_id
          AND allocation.status = 'active'
         JOIN school_memberships AS membership
           ON membership.user_id = $3 AND membership.school_id = $1
          AND membership.status = 'active'
         JOIN roles AS role ON role.id = membership.role_id AND role.key = 'teacher'
         JOIN users AS teacher ON teacher.id = membership.user_id
         WHERE class.id = $2 AND class.school_id = $1
           AND teacher.status = 'active'
         ON CONFLICT DO NOTHING`,
        [user.schoolId, assignment.classId, assignment.teacherId, assignment.subjectId],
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
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, async (client) => {
      if (assignment.type === 'class-course') {
        await client.query(
          `UPDATE timetable_entries
           SET status = 'draft', updated_at = NOW()
           WHERE school_id = $1 AND class_id = $2
             AND subject_id IN (
               SELECT id FROM subjects WHERE course_id = $3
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
          `UPDATE student_enrolments SET status = 'withdrawn'
           WHERE school_id = $1 AND class_id = $2 AND student_id = $3 AND status = 'active'`,
          [user.schoolId, assignment.classId, assignment.studentId],
        )
      }
      return client.query(
        `DELETE FROM teacher_assignments
         WHERE school_id = $1 AND class_id = $2 AND subject_id = $3
           AND teacher_id = $4 AND role_type = 'subject_teacher'`,
        [user.schoolId, assignment.classId, assignment.subjectId, assignment.teacherId],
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
