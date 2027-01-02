import { Router } from 'express'
import { withMembershipTransaction, withSchoolMembershipTransaction, withSchoolTransaction, isV2DatabaseNotReady } from '../config/database.js'
import { requireSchoolUser, requireSchoolRole, type SchoolUserIdentity } from '../middleware/school-auth.js'
import { getUserPermissions, userHasPermission } from '../middleware/user-permissions.js'

async function withStudentMembership<T>(
  user: SchoolUserIdentity,
  membershipId: string | undefined,
  work: (client: import('pg').PoolClient) => Promise<T>,
): Promise<T> {
  if (!membershipId) {
    try {
      return await withSchoolMembershipTransaction(user.id, user.schoolId, work)
    } catch (error) {
      if (!isV2DatabaseNotReady(error)) throw error
      return withSchoolTransaction(user.schoolId, work)
    }
  }
  return withMembershipTransaction(user.id, membershipId, async (client, context) => {
    if (context.role !== 'student' || context.schoolId !== user.schoolId) {
      throw new Error('The active student membership does not match the authenticated school context.')
    }
    return work(client)
  })
}

const router = Router()

router.use(requireSchoolUser, requireSchoolRole('student'))

router.get('/dashboard', async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  const session = response.locals.schoolSession as { membershipId?: string } | undefined
  try {
    if (!await userHasPermission(user.id, 'student', 'dashboard.view', session?.membershipId)) {
      response.status(403).json({ message: 'This action is not permitted.' })
      return
    }
    const permissions = await getUserPermissions(user.id, 'student', session?.membershipId)
    const dashboard = await withStudentMembership(user, session?.membershipId, async (client) => {
      const [profile, courses] = await Promise.all([
        client.query(
          `SELECT account.id, account.first_name AS "firstName",
                  account.middle_name AS "middleName", account.last_name AS "lastName",
                  account.username, school.name AS "schoolName"
           FROM users AS account
           JOIN school_memberships AS membership
             ON membership.user_id = account.id
            AND membership.school_id = $2
            AND membership.status = 'active'
           JOIN roles AS role ON role.id = membership.role_id AND role.key = 'student'
           JOIN schools AS school ON school.id = membership.school_id
           WHERE account.id = $1 AND account.status = 'active'`,
          [user.id, user.schoolId],
        ),
        client.query(
          `SELECT course.id, course.name, course.description,
                  course.code AS "courseCode",
                  MIN(class_course.assigned_at) AS "assignedAt"
           FROM student_enrolments AS enrolment
           JOIN class_courses AS class_course
             ON class_course.class_id = enrolment.class_id
            AND class_course.school_id = enrolment.school_id
            AND class_course.status = 'active'
           JOIN courses AS course ON course.id = class_course.course_id
           WHERE enrolment.school_id = $1
             AND enrolment.student_id = $2
             AND enrolment.status = 'active'
           GROUP BY course.id, course.name, course.description, course.code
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


router.get('/materials', async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  const session = response.locals.schoolSession as { membershipId?: string } | undefined
  try {
    if (!await userHasPermission(user.id, 'student', 'student.materials.view', session?.membershipId)) {
      response.status(403).json({ message: 'This action is not permitted.' })
      return
    }
    const materials = await withStudentMembership(user, session?.membershipId, async (client) => {
      const result = await client.query(
        `SELECT DISTINCT material.id, material.title, material.description,
                material.created_at AS "createdAt",
                subject.name AS "subjectName",
                course.name AS "courseName",
                class.name AS "className"
           FROM public.learning_materials AS material
           JOIN public.student_enrolments AS enrolment
             ON enrolment.school_id = material.school_id
            AND enrolment.class_id = material.class_id
            AND enrolment.student_id = $2
            AND enrolment.status = 'active'
           JOIN public.subjects AS subject
             ON subject.id = material.subject_id
           JOIN public.courses AS course
             ON course.id = subject.course_id
           JOIN public.classes AS class
             ON class.id = material.class_id
            AND class.school_id = material.school_id
          WHERE material.school_id = $1
          ORDER BY material.created_at DESC, material.title ASC`,
        [user.schoolId, user.id],
      )
      return result.rows
    })
    response.setHeader('Cache-Control', 'no-store')
    response.json({ materials })
  } catch (error) { next(error) }
})

router.get('/timetable', async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  const session = response.locals.schoolSession as { membershipId?: string } | undefined
  try {
    if (!await userHasPermission(user.id, 'student', 'student.timetable.view', session?.membershipId)) {
      response.status(403).json({ message: 'This action is not permitted.' })
      return
    }
    const result = await withStudentMembership(user, session?.membershipId, (client) =>
      client.query(
        `SELECT entry.id, entry.day_of_week AS "dayOfWeek",
                TO_CHAR(entry.start_time, 'HH24:MI') AS "startTime",
                TO_CHAR(entry.end_time, 'HH24:MI') AS "endTime",
                subject.name AS "subjectName",
                CONCAT(teacher.first_name, ' ', teacher.last_name) AS "teacherName",
                class.name AS "className", entry.room
         FROM student_enrolments AS class_assignment
         JOIN timetable_entries AS entry
           ON entry.class_id = class_assignment.class_id
          AND entry.school_id = class_assignment.school_id
          AND entry.status = 'published'
         JOIN class_courses AS class_course
           ON class_course.class_id = entry.class_id
          AND class_course.course_id = (
            SELECT subject.course_id FROM subjects AS subject
            WHERE subject.id = entry.subject_id
          )
          AND class_course.school_id = entry.school_id
          AND class_course.status = 'active'
         JOIN classes AS class
           ON class.id = entry.class_id AND class.school_id = entry.school_id
         JOIN subjects AS subject
           ON subject.id = entry.subject_id
         JOIN users AS teacher
           ON teacher.id = entry.teacher_id 
         WHERE class_assignment.school_id = $1
           AND class_assignment.student_id = $2
           AND class_assignment.status = 'active'
         ORDER BY entry.day_of_week, entry.start_time`,
        [user.schoolId, user.id],
      ),
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ entries: result.rows })
  } catch (error) { next(error) }
})

router.get('/report-cards', async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  const session = response.locals.schoolSession as { membershipId?: string } | undefined
  if (!await userHasPermission(user.id, 'student', 'student.results.view', session?.membershipId)) {
    response.status(403).json({ message: 'Report-card access is not permitted.' })
    return
  }
  try {
    const cards = await withStudentMembership(user, session?.membershipId, async (client) => {
      const result = await client.query(
        `SELECT card.id, card.term, card.status, card.total_score AS "totalScore",
                card.average_score AS "averageScore", card.class_position AS "classPosition",
                card.overall_grade AS "overallGrade", card.overall_passed AS "overallPassed",
                card.teacher_comment AS "teacherComment", card.principal_comment AS "principalComment",
                card.published_at AS "publishedAt", year.name AS "academicYear",
                COALESCE(jsonb_agg(jsonb_build_object(
                  'subjectId', subject.id, 'subjectName', subject.name,
                  'caScore', item.ca_score, 'examScore', item.exam_score,
                  'maximumScore', item.maximum_score, 'totalScore', item.total_score,
                  'grade', item.grade, 'teacherComment', item.teacher_comment
                ) ORDER BY subject.name) FILTER (WHERE item.id IS NOT NULL), '[]'::jsonb) AS subjects
         FROM report_cards card
         JOIN academic_years year ON year.id = card.academic_year_id AND year.school_id = card.school_id
         LEFT JOIN report_card_subjects item ON item.report_card_id = card.id AND item.school_id = card.school_id
         LEFT JOIN subjects subject ON subject.id = item.subject_id
         WHERE card.school_id = $1 AND card.student_id = $2 AND card.status = 'published'
         GROUP BY card.id, year.name
         ORDER BY card.published_at DESC NULLS LAST, card.created_at DESC`,
        [user.schoolId, user.id],
      )
      return result.rows
    })
    response.setHeader('Cache-Control', 'no-store')
    response.json({ reportCards: cards })
  } catch (error) { next(error) }
})

export default router
