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
                  assignment.assigned_at AS "assignedAt"
           FROM student_course_assignments AS assignment
           JOIN courses AS course
             ON course.id = assignment.course_id AND course.school_id = assignment.school_id
           WHERE assignment.school_id = $1 AND assignment.student_id = $2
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

export default router
