import { Router } from 'express'
import { pool, withSchoolTransaction } from '../config/database.js'
import { requireSchoolUser, type SchoolUserIdentity } from '../middleware/school-auth.js'

const router = Router()

router.use(requireSchoolUser)

router.get('/dashboard', async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  if (user.role !== 'student') {
    response.status(403).json({ message: 'This workspace is available to student accounts only.' })
    return
  }

  try {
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
      user: { ...dashboard.profile, studentId: dashboard.profile.id, role: 'student' },
      courses: dashboard.courses,
    })
  } catch (error) {
    next(error)
  }
})

export default router
