import { Router } from 'express'
import { withSchoolTransaction } from '../config/database.js'
import { requireSchoolUser, requireSchoolRole, type SchoolUserIdentity } from '../middleware/school-auth.js'
import { getUserPermissions, userHasPermission } from '../middleware/user-permissions.js'

const router = Router()

router.use(requireSchoolUser, requireSchoolRole('student'))

router.get('/dashboard', async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    if (!await userHasPermission(user.id, 'student', 'dashboard.view')) {
      response.status(403).json({ message: 'This action is not permitted.' })
      return
    }
    const permissions = await getUserPermissions(user.id, 'student')
    const dashboard = await withSchoolTransaction(user.schoolId, async (client) => {
      const [profile, courses] = await Promise.all([
        client.query(
          `SELECT account.id, account.first_name AS "firstName",
                  account.middle_name AS "middleName", account.last_name AS "lastName",
                  account.username, school.name AS "schoolName"
           FROM users AS account
           JOIN schools AS school ON school.id = account.school_id
           WHERE account.id = $1 AND account.school_id = $2
             AND account.role = 'student' AND account.status = 'active'`,
          [user.id, user.schoolId],
        ),
        client.query(
          `SELECT course.id, course.name, course.description,
                  course.course_code AS "courseCode",
                  MIN(assigned.assigned_at) AS "assignedAt"
           FROM courses AS course
           JOIN (
             SELECT class_course.course_id, class_assignment.school_id,
                    class_assignment.student_id, class_course.assigned_at
             FROM student_class_assignments AS class_assignment
             JOIN class_courses AS class_course
               ON class_course.class_id = class_assignment.class_id
              AND class_course.school_id = class_assignment.school_id
             UNION
             SELECT course_assignment.course_id, course_assignment.school_id,
                    course_assignment.student_id, course_assignment.assigned_at
             FROM student_course_assignments AS course_assignment
           ) AS assigned
             ON assigned.course_id = course.id AND assigned.school_id = course.school_id
           WHERE course.school_id = $1 AND assigned.student_id = $2
           GROUP BY course.id, course.name, course.description, course.course_code
           ORDER BY course.name`,
          [user.schoolId, user.id],
        ),
      ])
      return { profile: profile.rows[0], courses: courses.rows }
    })

    if (!dashboard.profile) {
      response.status(404).json({ message: 'Student account could not be found.' })
      return
    }

    response.setHeader('Cache-Control', 'no-store')
    response.json({
      user: {
        ...dashboard.profile,
        username: permissions['profile.view'] === true ? dashboard.profile.username : '',
        schoolName: permissions['profile.view'] === true ? dashboard.profile.schoolName : '',
        studentId: dashboard.profile.id,
        role: 'student',
      },
      courses: permissions['student.courses.view'] === true ? dashboard.courses : [],
      permissions,
    })
  } catch (error) {
    next(error)
  }
})


router.get('/timetable', async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    if (!await userHasPermission(user.id, 'student', 'student.timetable.view')) {
      response.status(403).json({ message: 'This action is not permitted.' })
      return
    }
    const result = await withSchoolTransaction(user.schoolId, (client) =>
      client.query(
        `SELECT entry.id, entry.day_of_week AS "dayOfWeek",
                TO_CHAR(entry.start_time, 'HH24:MI') AS "startTime",
                TO_CHAR(entry.end_time, 'HH24:MI') AS "endTime",
                subject.name AS "subjectName",
                CONCAT(teacher.first_name, ' ', teacher.last_name) AS "teacherName",
                class.name AS "className", entry.room
         FROM student_class_assignments AS class_assignment
         JOIN timetable_entries AS entry
           ON entry.class_id = class_assignment.class_id
          AND entry.school_id = class_assignment.school_id
          AND entry.status = 'published'
         JOIN class_courses AS class_course
           ON class_course.class_id = entry.class_id
          AND class_course.course_id = (
            SELECT subject.course_id FROM subjects AS subject
            WHERE subject.id = entry.subject_id AND subject.school_id = entry.school_id
          )
          AND class_course.school_id = entry.school_id
         JOIN classes AS class
           ON class.id = entry.class_id AND class.school_id = entry.school_id
         JOIN subjects AS subject
           ON subject.id = entry.subject_id AND subject.school_id = entry.school_id
         JOIN users AS teacher
           ON teacher.id = entry.teacher_id AND teacher.school_id = entry.school_id
         WHERE class_assignment.school_id = $1
           AND class_assignment.student_id = $2
         ORDER BY entry.day_of_week, entry.start_time`,
        [user.schoolId, user.id],
      ),
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ entries: result.rows })
  } catch (error) { next(error) }
})

export default router
