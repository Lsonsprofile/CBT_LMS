import { Router, type RequestHandler } from 'express'
import { createHash, randomInt } from 'node:crypto'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { pool, withSchoolMembershipTransaction } from '../config/database.js'
import { requireSchoolUser, requireSchoolRole, type SchoolUserIdentity } from '../middleware/school-auth.js'
import { requireUserPermission } from '../middleware/user-permissions.js'

const router = Router()

type SchoolAdminPermissionKey =
  | 'viewDashboard' | 'viewStudents' | 'registerStudents' | 'editStudents'
  | 'deleteStudents' | 'resetStudentPasswords' | 'viewTeachers'
  | 'approveTeachers' | 'rejectTeachers' | 'manageClasses'
  | 'manageCourses' | 'manageSubjects' | 'assignStudentsToClasses'
  | 'manageTeacherSubjects' | 'manageExaminations' | 'viewResults'
  | 'manageSchoolSettings'

const SCHOOL_ADMIN_PERMISSION_MAP: Record<SchoolAdminPermissionKey, string> = {
  viewDashboard: 'dashboard.view',
  viewStudents: 'students.view',
  registerStudents: 'students.create',
  editStudents: 'students.edit',
  deleteStudents: 'students.delete',
  resetStudentPasswords: 'students.reset_password',
  viewTeachers: 'teachers.view',
  approveTeachers: 'teachers.approve',
  rejectTeachers: 'teachers.reject',
  manageClasses: 'academics.view',
  manageCourses: 'academics.manage_courses',
  manageSubjects: 'academics.manage_subjects',
  assignStudentsToClasses: 'academics.assign_students',
  manageTeacherSubjects: 'academics.assign_teachers',
  manageExaminations: 'exams.manage',
  viewResults: 'results.view',
  manageSchoolSettings: 'settings.manage',
}

const requireSchoolAdminPermission = (permission: SchoolAdminPermissionKey): RequestHandler =>
  requireUserPermission(SCHOOL_ADMIN_PERMISSION_MAP[permission])

const reviewSchema = z.object({
  reason: z.string().trim().max(500).optional(),
}).strict()

router.use(requireSchoolUser, requireSchoolRole('school_admin'))

router.get('/assignment', requireSchoolAdminPermission('viewDashboard'), async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await pool.query(
      `SELECT assigned_school_id AS "schoolId", status
       FROM school_admin_applications
       WHERE LOWER(contact_email) = LOWER($1)
          OR LOWER(google_email) = LOWER($1)
       ORDER BY submitted_at DESC
       LIMIT 1`,
      [user.email],
    )
    const assignment = result.rows[0]
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      assigned: Boolean(assignment?.schoolId),
      schoolId: assignment?.schoolId ?? null,
      applicationStatus: assignment?.status ?? null,
    })
  } catch (error) {
    next(error)
  }
})

router.get('/school', requireSchoolAdminPermission('viewDashboard'), async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await pool.query(
      `SELECT id, name, registration_enabled AS "registrationEnabled",
              status, created_at AS "createdAt"
       FROM schools WHERE id = $1 LIMIT 1`,
      [user.schoolId],
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'School not found.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({ school: result.rows[0] })
  } catch (error) {
    next(error)
  }
})


const issueStudentResetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many reset codes have been issued. Try again later.' },
})


router.get('/statistics', requireSchoolAdminPermission('viewDashboard'), async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, (client) =>
      client.query(
        `SELECT
           COUNT(*) FILTER (WHERE role.key = 'student')::int AS "totalStudents",
           COUNT(*) FILTER (WHERE role.key = 'student' AND account.status = 'active')::int AS "activeStudents",
           COUNT(*) FILTER (WHERE role.key = 'teacher')::int AS "totalTeachers",
           (SELECT COUNT(*)::int
            FROM school_memberships AS pending_membership
            JOIN roles AS pending_role ON pending_role.id = pending_membership.role_id
            JOIN users AS pending_account ON pending_account.id = pending_membership.user_id
            WHERE pending_membership.school_id = $1
              AND pending_membership.status = 'suspended'
              AND pending_role.key = 'teacher'
              AND pending_account.status = 'pending_approval') AS "pendingTeacherApplications",
           (SELECT COUNT(DISTINCT course_id)::int FROM class_courses WHERE school_id = $1 AND status = 'active') AS "totalCourses"
         FROM school_memberships AS membership
         JOIN roles AS role ON role.id = membership.role_id
         JOIN users AS account ON account.id = membership.user_id
         WHERE membership.school_id = $1 AND membership.status = 'active'`,
        [user.schoolId],
      ),
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ statistics: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

router.get('/students', requireSchoolAdminPermission('viewStudents'), async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, (client) =>
      client.query(
        `SELECT account.id, account.first_name AS "firstName", account.middle_name AS "middleName",
                account.last_name AS "lastName", account.username, account.status,
                account.created_at AS "createdAt"
         FROM school_memberships AS membership
         JOIN roles AS role ON role.id = membership.role_id AND role.key = 'student'
         JOIN users AS account ON account.id = membership.user_id
         WHERE membership.school_id = $1 AND membership.status = 'active'
         ORDER BY account.created_at DESC
         LIMIT 500`,
        [user.schoolId],
      ),
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ students: result.rows })
  } catch (error) {
    next(error)
  }
})

router.get('/students/:studentId', requireSchoolAdminPermission('viewStudents'), async (request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  const studentId = z.string().uuid().safeParse(request.params.studentId)
  if (!studentId.success) {
    response.status(400).json({ message: 'Invalid student identifier.' })
    return
  }

  try {
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, (client) =>
      client.query(
        `SELECT account.id, account.first_name AS "firstName", account.middle_name AS "middleName",
                account.last_name AS "lastName", account.username, account.status,
                account.created_at AS "createdAt"
         FROM users AS account
         JOIN school_memberships AS membership
           ON membership.user_id = account.id AND membership.school_id = $2
          AND membership.status = 'active'
         JOIN roles AS role ON role.id = membership.role_id AND role.key = 'student'
         WHERE account.id = $1
         LIMIT 1`,
        [studentId.data, user.schoolId],
      ),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Student not found in your school.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({ student: result.rows[0] })
  } catch (error) {
    next(error)
  }
})

router.post('/students/:studentId/password-reset', issueStudentResetLimiter, requireSchoolAdminPermission('resetStudentPasswords'), async (request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  const studentId = z.string().uuid().safeParse(request.params.studentId)
  if (!studentId.success) {
    response.status(400).json({ message: 'Invalid student identifier.' })
    return
  }

  try {
    const code = String(randomInt(1_000_000_000, 10_000_000_000))
    const codeHash = createHash('sha256').update(code).digest('hex')
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, async (client) => {
      const student = await client.query(
        `SELECT account.id FROM users AS account
         JOIN school_memberships AS membership
           ON membership.user_id = account.id AND membership.school_id = $2
          AND membership.status = 'active'
         JOIN roles AS role ON role.id = membership.role_id AND role.key = 'student'
         WHERE account.id = $1 AND account.status = 'active'
         LIMIT 1
         FOR UPDATE OF account`,
        [studentId.data, user.schoolId],
      )
      if (student.rowCount !== 1) return false

      await client.query(
        `UPDATE student_password_reset_codes
         SET used_at = COALESCE(used_at, NOW())
         WHERE school_id = $1 AND user_id = $2 AND used_at IS NULL`,
        [user.schoolId, studentId.data],
      )
      await client.query(
        `INSERT INTO student_password_reset_codes
          (school_id, user_id, code_hash, expires_at, created_by)
         VALUES ($1, $2, $3, NOW() + INTERVAL '15 minutes', $4)`,
        [user.schoolId, studentId.data, codeHash, user.id],
      )
      return true
    })

    if (!result) {
      response.status(404).json({ message: 'Active student account not found in your school.' })
      return
    }

    response.setHeader('Cache-Control', 'no-store')
    response.status(201).json({
      message: 'Reset code generated. Give this code to the student; it can be used once within 15 minutes.',
      code,
      expiresInMinutes: 15,
    })
  } catch (error) {
    next(error)
  }
})

router.get('/teachers/pending', requireSchoolAdminPermission('viewTeachers'), async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, (client) =>
      client.query(
        `SELECT account.id, account.first_name AS "firstName", account.middle_name AS "middleName",
                account.last_name AS "lastName", account.email, account.phone_number AS "phoneNumber",
                account.created_at AS "submittedAt"
         FROM users AS account
         JOIN school_memberships AS membership
           ON membership.user_id = account.id AND membership.school_id = $1
          AND membership.status = 'suspended'
         JOIN roles AS role ON role.id = membership.role_id AND role.key = 'teacher'
         WHERE account.status = 'pending_approval'
         ORDER BY account.created_at ASC
         LIMIT 200`,
        [user.schoolId],
      ),
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ applications: result.rows })
  } catch (error) {
    next(error)
  }
})

router.post('/teachers/:teacherId/approve', requireSchoolAdminPermission('approveTeachers'), async (request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  const teacherId = z.string().uuid().safeParse(request.params.teacherId)
  if (!teacherId.success) {
    response.status(400).json({ message: 'Invalid teacher identifier.' })
    return
  }
  try {
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, async (client) => {
      const account = await client.query(
        `UPDATE users
         SET status = 'active', approved_at = NOW(), approved_by = $3, rejection_reason = NULL
         WHERE id = $1 AND status = 'pending_approval'
           AND EXISTS (
             SELECT 1 FROM school_memberships AS membership
             JOIN roles AS role ON role.id = membership.role_id AND role.key = 'teacher'
             WHERE membership.user_id = users.id
               AND membership.school_id = $2
               AND membership.status = 'suspended'
           )
         RETURNING id`,
        [teacherId.data, user.schoolId, user.id],
      )
      if (account.rowCount !== 1) return account
      await client.query(
        `UPDATE school_memberships
         SET status = 'active'
         WHERE user_id = $1 AND school_id = $2 AND status = 'suspended'`,
        [teacherId.data, user.schoolId],
      )
      return account
    })
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Pending teacher application not found.' })
      return
    }
    response.json({ message: 'Teacher approved. They can now sign in.' })
  } catch (error) {
    next(error)
  }
})

router.post('/teachers/:teacherId/reject', requireSchoolAdminPermission('rejectTeachers'), async (request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  const teacherId = z.string().uuid().safeParse(request.params.teacherId)
  const parsed = reviewSchema.safeParse(request.body ?? {})
  if (!teacherId.success || !parsed.success) {
    response.status(400).json({ message: 'Check the teacher identifier and rejection reason.' })
    return
  }
  try {
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, (client) =>
      client.query(
        `UPDATE users
         SET status = 'rejected', approved_at = NULL, approved_by = $3,
             rejection_reason = $4
         WHERE id = $1 AND status = 'pending_approval'
           AND EXISTS (
             SELECT 1 FROM school_memberships AS membership
             JOIN roles AS role ON role.id = membership.role_id AND role.key = 'teacher'
             WHERE membership.user_id = users.id
               AND membership.school_id = $2
               AND membership.status = 'suspended'
           )
         RETURNING id`,
        [teacherId.data, user.schoolId, user.id, parsed.data.reason ?? null],
      ),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Pending teacher application not found.' })
      return
    }
    response.json({ message: 'Teacher application rejected.' })
  } catch (error) {
    next(error)
  }
})


router.get('/reports', requireSchoolAdminPermission('viewResults'), async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const data = await withSchoolMembershipTransaction(user.id, user.schoolId, async (client) => {
      const examinations = await client.query(
        `SELECT examination.id, examination.title, examination.status,
                examination.starts_at AS "startsAt", examination.ends_at AS "endsAt",
                class.name AS "className", subject.name AS "subjectName",
                COUNT(DISTINCT attempt.id)::int AS "attemptCount",
                COUNT(DISTINCT attempt.id) FILTER (WHERE attempt.status IN ('submitted', 'auto_submitted', 'graded'))::int AS "submittedCount",
                ROUND(AVG(attempt.score) FILTER (WHERE attempt.status = 'graded'), 2) AS "averageScore"
         FROM examinations AS examination
         JOIN classes AS class ON class.id = examination.class_id AND class.school_id = examination.school_id
         JOIN subjects AS subject ON subject.id = examination.subject_id
         LEFT JOIN exam_attempts AS attempt
           ON attempt.examination_id = examination.id AND attempt.school_id = examination.school_id
         WHERE examination.school_id = $1
         GROUP BY examination.id, class.name, subject.name
         ORDER BY examination.created_at DESC
         LIMIT 50`,
        [user.schoolId],
      )
      const reportCards = await client.query(
        `SELECT card.id, card.term, card.status, card.total_score, card.average_score,
                card.class_position AS "classPosition", card.created_at AS "createdAt",
                account.first_name AS "firstName", account.last_name AS "lastName",
                year.name AS "academicYear"
         FROM report_cards AS card
         JOIN users AS account ON account.id = card.student_id
         JOIN academic_years AS year ON year.id = card.academic_year_id AND year.school_id = card.school_id
         WHERE card.school_id = $1
         ORDER BY card.updated_at DESC
         LIMIT 50`,
        [user.schoolId],
      )
      return { examinations: examinations.rows, reportCards: reportCards.rows }
    })
    response.setHeader('Cache-Control', 'no-store')
    response.json(data)
  } catch (error) {
    next(error)
  }
})

router.get('/reports/report-cards/:reportCardId', requireSchoolAdminPermission('viewResults'), async (request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  const reportCardId = request.params.reportCardId
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(reportCardId)) {
    response.status(400).json({ message: 'Invalid report-card identifier.' })
    return
  }
  try {
    const card = await withSchoolMembershipTransaction(user.id, user.schoolId, async (client) => {
      const result = await client.query(
        `SELECT card.id, card.term, card.status, card.total_score AS "totalScore",
                card.average_score AS "averageScore", card.class_position AS "classPosition",
                card.maximum_score AS "maximumScore", card.overall_grade AS "overallGrade", card.overall_passed AS "overallPassed",
                card.teacher_comment AS "teacherComment", card.principal_comment AS "principalComment",
                card.published_at AS "publishedAt", account.first_name AS "firstName",
                account.last_name AS "lastName", year.name AS "academicYear",
                COALESCE(jsonb_agg(jsonb_build_object(
                  'subjectId', subject.id, 'subjectName', subject.name,
                  'caScore', item.ca_score, 'examScore', item.exam_score,
                  'maximumScore', item.maximum_score, 'totalScore', item.total_score,
                  'grade', item.grade, 'teacherComment', item.teacher_comment
                ) ORDER BY subject.name) FILTER (WHERE item.id IS NOT NULL), '[]'::jsonb) AS subjects
         FROM report_cards card
         JOIN users account ON account.id = card.student_id
         JOIN academic_years year ON year.id = card.academic_year_id AND year.school_id = card.school_id
         LEFT JOIN report_card_subjects item ON item.report_card_id = card.id AND item.school_id = card.school_id
         LEFT JOIN subjects subject ON subject.id = item.subject_id
         WHERE card.id = $1 AND card.school_id = $2
         GROUP BY card.id, account.first_name, account.last_name, year.name`,
        [reportCardId, user.schoolId],
      )
      return result.rows[0] ?? null
    })
    if (!card) {
      response.status(404).json({ message: 'Report card not found in this school.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({ reportCard: card })
  } catch (error) { next(error) }
})

export default router
