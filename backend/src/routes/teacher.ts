import { Router } from 'express'
import { createHash } from 'node:crypto'
import { platformPool, pool, withSchoolTransaction, withMembershipTransaction, withSchoolMembershipTransaction, isV2DatabaseNotReady } from '../config/database.js'
import { getUserPermissions, userHasPermission } from '../middleware/user-permissions.js'

const router = Router()

router.get('/dashboard', async (request, response, next) => {
  const match = request.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)
  if (!match) {
    response.status(401).json({ message: 'Authentication required.' })
    return
  }

  const tokenHash = createHash('sha256').update(match[1]).digest('hex')

  try {
    let canonicalExists = false
    try {
      const canonical = await pool.query<{ exists: boolean }>(
        'SELECT app.auth_session_exists($1) AS exists',
        [tokenHash],
      )
      canonicalExists = canonical.rows[0]?.exists === true
    } catch (error) {
      if (!isV2DatabaseNotReady(error)) throw error
    }

    let teacher: {
      teacher_id: string
      first_name: string
      last_name: string
      email: string | null
      school_id: string | null
      is_class_teacher: boolean
      class_id: string | null
      session_id?: string
    } | null = null
    let membershipId: string | undefined

    if (canonicalExists) {
      const resolved = await pool.query<{
        session_id: string
        user_id: string
        membership_id: string
      }>('SELECT * FROM app.resolve_auth_session($1)', [tokenHash])
      if (resolved.rowCount !== 1) {
        response.status(401).json({ message: 'Invalid or expired teacher session.' })
        return
      }
      membershipId = resolved.rows[0].membership_id
      teacher = await withMembershipTransaction(
        resolved.rows[0].user_id,
        membershipId,
        async (client, context) => {
          if (context.role !== 'teacher') return null
          const account = await client.query(
            'SELECT first_name, last_name, email FROM public.users WHERE id = $1 LIMIT 1',
            [resolved.rows[0].user_id],
          )
          if (account.rowCount !== 1) return null
          const assignment = context.schoolId
            ? await client.query(
              `SELECT class_id
               FROM public.teacher_assignments
               WHERE teacher_id = $1 AND school_id = $2
                 AND role_type = 'class_teacher' AND class_id IS NOT NULL
               ORDER BY class_id LIMIT 1`,
              [resolved.rows[0].user_id, context.schoolId],
            )
            : { rows: [] as { class_id: string }[] }
          await client.query(
            'UPDATE public.auth_sessions SET last_used_at = NOW() WHERE id = $1 AND user_id = $2',
            [resolved.rows[0].session_id, resolved.rows[0].user_id],
          )
          return {
            teacher_id: resolved.rows[0].user_id,
            first_name: account.rows[0].first_name,
            last_name: account.rows[0].last_name,
            email: account.rows[0].email,
            school_id: context.schoolId,
            is_class_teacher: assignment.rows.length > 0,
            class_id: assignment.rows[0]?.class_id ?? null,
          }
        },
      )
      if (!teacher) {
        response.status(403).json({ message: 'This session is not an active teacher membership.' })
        return
      }
    } else {
      if (!platformPool) {
        response.status(503).json({ message: 'Legacy teacher sessions are not configured.' })
        return
      }
      const legacy = await platformPool.query(
        'SELECT * FROM find_teacher_session($1)',
        [tokenHash],
      )
      if (legacy.rowCount !== 1) {
        response.status(401).json({ message: 'Invalid or expired teacher session.' })
        return
      }
      const legacyTeacher = legacy.rows[0]
      teacher = legacyTeacher
      await platformPool.query(
        'UPDATE teacher_sessions SET last_used_at = NOW() WHERE id = $1',
        [legacyTeacher.session_id],
      )
    }

    if (!teacher) {
      response.status(401).json({ message: 'Invalid or expired teacher session.' })
      return
    }

    if (!await userHasPermission(teacher.teacher_id, 'teacher', 'dashboard.view', membershipId)) {
      response.status(403).json({ message: 'This action is not permitted.' })
      return
    }
    const permissions = await getUserPermissions(teacher.teacher_id, 'teacher', membershipId)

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

    const loadDashboard = async (client: import('pg').PoolClient) => {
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
          AND class_course.school_id = assignment.school_id
          AND class_course.status = 'active'
         JOIN classes AS class
           ON class.id = class_course.class_id
          AND class.school_id = assignment.school_id
         WHERE assignment.school_id = $1
           AND assignment.teacher_id = $2
           AND assignment.role_type = 'subject_teacher'
           AND (assignment.class_id IS NULL OR assignment.class_id = class.id)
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
    }

    let dashboard: Awaited<ReturnType<typeof loadDashboard>> | null
    if (membershipId) {
      dashboard = await withMembershipTransaction(teacher.teacher_id, membershipId, async (client, context) => {
        if (context.role !== 'teacher' || context.schoolId !== teacher!.school_id) {
          throw new Error('The active teacher membership does not match the selected school.')
        }
        return loadDashboard(client)
      })
    } else {
      try {
        dashboard = await withSchoolMembershipTransaction(teacher.teacher_id, teacher.school_id, loadDashboard)
      } catch (error) {
        if (!isV2DatabaseNotReady(error)) throw error
        dashboard = await withSchoolTransaction(teacher.school_id, loadDashboard)
      }
    }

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
