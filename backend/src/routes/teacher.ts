import { Router } from 'express'
import { createHash } from 'node:crypto'
import { platformPool, withSchoolMembershipTransaction } from '../config/database.js'
import { getUserPermissions, userHasPermission } from '../middleware/user-permissions.js'

const router = Router()

router.get('/dashboard', async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Teacher workspace is not configured.' })
    return
  }

  const match = request.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)
  if (!match) {
    response.status(401).json({ message: 'Authentication required.' })
    return
  }

  const tokenHash = createHash('sha256').update(match[1]).digest('hex')

  try {
    const session = await platformPool.query(
      'SELECT * FROM find_teacher_session($1)',
      [tokenHash],
    )
    const teacher = session.rows[0]
    if (!teacher) {
      response.status(401).json({ message: 'Invalid or expired teacher session.' })
      return
    }

    if (!await userHasPermission(teacher.teacher_id, 'teacher', 'dashboard.view')) {
      response.status(403).json({ message: 'This action is not permitted.' })
      return
    }
    const permissions = await getUserPermissions(teacher.teacher_id, 'teacher')

    await platformPool.query(
      'UPDATE teacher_sessions SET last_used_at = NOW() WHERE id = $1',
      [teacher.session_id],
    )

    const profile = {
      id: teacher.teacher_id,
      teacherId: permissions['profile.view'] === true ? teacher.teacher_id : '',
      firstName: teacher.first_name,
      lastName: teacher.last_name,
      email: permissions['profile.view'] === true ? teacher.email : '',
      schoolId: permissions['profile.view'] === true ? teacher.school_id : null,
      isClassTeacher: permissions['profile.view'] === true ? teacher.is_class_teacher : false,
      classId: permissions['profile.view'] === true ? teacher.class_id : null,
    }

    if (!teacher.school_id) {
      response.setHeader('Cache-Control', 'no-store')
      response.json({ user: profile, school: null, assignedSubjects: [], class: null, students: [], permissions })
      return
    }

    const dashboard = await withSchoolMembershipTransaction(teacher.teacher_id, teacher.school_id, async (client) => {
      // A single PostgreSQL client must execute queries sequentially within a transaction.
      const school = await client.query(
        "SELECT id, name FROM schools WHERE id = $1 AND status = 'active'",
        [teacher.school_id],
      )
      const subjects = await client.query(
        `SELECT DISTINCT subject.id, subject.name,
                course.id AS "courseId", course.name AS "courseName",
                course.code AS "courseCode",
                class.id AS "classId", class.name AS "className"
         FROM teacher_assignments AS assignment
         JOIN subjects AS subject ON subject.id = assignment.subject_id
         JOIN courses AS course ON course.id = subject.course_id
         JOIN class_courses AS class_course
           ON class_course.course_id = course.id
          AND class_course.class_id = assignment.class_id
          AND class_course.school_id = assignment.school_id
          AND class_course.status = 'active'
         JOIN classes AS class
           ON class.id = assignment.class_id
          AND class.school_id = assignment.school_id
         WHERE assignment.school_id = $1
           AND assignment.teacher_id = $2
           AND assignment.role_type = 'subject_teacher'
         ORDER BY course.name, subject.name`,
        [teacher.school_id, teacher.teacher_id],
      )
      const assignedClass = teacher.is_class_teacher && teacher.class_id
        ? await client.query(
          `SELECT id, name FROM classes
           WHERE id = $1 AND school_id = $2`,
          [teacher.class_id, teacher.school_id],
        )
        : { rows: [] as { id: string; name: string }[] }

      if (!school.rowCount) return null

      const students = assignedClass.rows[0]
        ? await client.query(
          `SELECT student.id, student.first_name AS "firstName",
                  student.last_name AS "lastName", student.username
           FROM student_enrolments AS assignment
           JOIN users AS student
             ON student.id = assignment.student_id
            AND student.school_id = assignment.school_id
           WHERE assignment.school_id = $1 AND assignment.class_id = $2 AND assignment.status = 'active'
             AND student.role = 'student' AND student.status = 'active'
           ORDER BY student.first_name, student.last_name, student.username`,
          [teacher.school_id, teacher.class_id],
        )
        : { rows: [] }

      return {
        school: school.rows[0],
        assignedSubjects: subjects.rows,
        class: assignedClass.rows[0] ?? null,
        students: students.rows,
      }
    })

    if (!dashboard) {
      response.status(403).json({ message: 'Your assigned school is not active or is unavailable.' })
      return
    }

    response.setHeader('Cache-Control', 'no-store')
    response.json({
      user: profile,
      ...dashboard,
      school: permissions['profile.view'] === true || permissions['teacher.subjects.view'] === true || permissions['teacher.class.view'] === true ? dashboard.school : null,
      assignedSubjects: permissions['teacher.subjects.view'] === true ? dashboard.assignedSubjects : [],
      class: permissions['teacher.class.view'] === true ? dashboard.class : null,
      students: permissions['teacher.class.view'] === true ? dashboard.students : [],
      permissions,
    })
  } catch (error) {
    next(error)
  }
})

export default router
