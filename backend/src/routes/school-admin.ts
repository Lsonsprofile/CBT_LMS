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
       WHERE LOWER(google_email) = LOWER($1)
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
           COUNT(*) FILTER (WHERE role.key = 'teacher' AND account.status = 'pending_approval')::int AS "pendingTeacherApplications",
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
        `SELECT id, first_name AS "firstName", middle_name AS "middleName",
                last_name AS "lastName", username, status,
                created_at AS "createdAt"
         FROM users
         WHERE school_id = $1 AND role = 'student'
         ORDER BY created_at DESC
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
        `SELECT id, first_name AS "firstName", middle_name AS "middleName",
                last_name AS "lastName", username, status,
                created_at AS "createdAt"
         FROM users
         WHERE id = $1 AND school_id = $2 AND role = 'student'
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
        `SELECT id FROM users
         WHERE id = $1 AND school_id = $2 AND role = 'student' AND status = 'active'
         LIMIT 1
         FOR UPDATE`,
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
        `SELECT id, first_name AS "firstName", middle_name AS "middleName",
                last_name AS "lastName", email, phone_number AS "phoneNumber",
                created_at AS "submittedAt"
         FROM users
         WHERE school_id = $1 AND role = 'teacher' AND status = 'pending_approval'
         ORDER BY created_at ASC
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
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, (client) =>
      client.query(
        `UPDATE users
         SET status = 'active', approved_at = NOW(), approved_by = $3, rejection_reason = NULL
         WHERE id = $1 AND school_id = $2
           AND role = 'teacher' AND status = 'pending_approval'
         RETURNING id`,
        [teacherId.data, user.schoolId, user.id],
      ),
    )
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
         WHERE id = $1 AND school_id = $2
           AND role = 'teacher' AND status = 'pending_approval'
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

export default router
