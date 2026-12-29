import assert from 'node:assert/strict'
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import pg from 'pg'

const connectionString = process.env.TEST_DATABASE_URL
const pool = connectionString ? new pg.Pool({ connectionString, max: 5 }) : null

after(async () => { await pool?.end() })

test('teacher dashboard returns only the authenticated teacher school assignments', {
  skip: !connectionString || !process.env.TEST_APP_DATABASE_URL,
}, async () => {
  const suffix = randomUUID()
  let schoolId: string | undefined
  let teacherId: string | undefined
  let secondTeacherId: string | undefined
  let classId: string | undefined
  let courseId: string | undefined
  let subjectId: string | undefined
  let studentId: string | undefined
  let otherStudentId: string | undefined
  let permissionAdminId: string | undefined
  let membershipId: string | undefined
  let closeServer: (() => Promise<void>) | undefined
  const token = randomBytes(32).toString('base64url')
  const tokenHash = createHash('sha256').update(token).digest('hex')
  const userIds: string[] = []
  const classIds: string[] = []

  try {
    const school = await pool!.query<{ id: string }>(
      `INSERT INTO schools (name, slug, school_code, registration_enabled, status)
       VALUES ($1, $2, $3, FALSE, 'active') RETURNING id`,
      [`Teacher Dashboard School ${suffix}`, `teacher-dashboard-${suffix}`, String(randomInt(100000, 1000000))],
    )
    schoolId = school.rows[0].id

    const createSchoolUser = async (firstName: string, lastName: string, role: 'teacher' | 'student', label: string) => {
      const result = await pool!.query<{ id: string }>(
        `INSERT INTO users (school_id, first_name, last_name, username, email, role, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'active') RETURNING id`,
        [schoolId, firstName, lastName, `td_${label}_${suffix.slice(0, 16)}`, `teacher_dashboard_${label}_${suffix}@example.test`, role],
      )
      const id = result.rows[0].id
      userIds.push(id)
      const membership = await pool!.query<{ id: string }>(
        `INSERT INTO school_memberships (user_id, school_id, role_id, status)
         SELECT $1, $2, role.id, 'active'
         FROM roles AS role WHERE role.key = $3 AND role.school_id IS NULL
         RETURNING id`,
        [id, schoolId, role],
      )
      return { id, membershipId: membership.rows[0].id }
    }

    const teacher = await createSchoolUser('Grace', 'Teacher', 'teacher', 'primary')
    teacherId = teacher.id
    membershipId = teacher.membershipId

    const classResult = await pool!.query<{ id: string }>(
      'INSERT INTO classes (school_id, name) VALUES ($1, $2) RETURNING id',
      [schoolId, `Class A ${suffix}`],
    )
    classId = classResult.rows[0].id
    classIds.push(classId)

    const otherTeacher = await createSchoolUser('Alan', 'Other Teacher', 'teacher', 'secondary')
    secondTeacherId = otherTeacher.id
    const otherClass = await pool!.query<{ id: string }>(
      'INSERT INTO classes (school_id, name) VALUES ($1, $2) RETURNING id',
      [schoolId, `Class B ${suffix}`],
    )
    classIds.push(otherClass.rows[0].id)

    const course = await pool!.query<{ id: string }>(
      'INSERT INTO courses (name) VALUES ($1) RETURNING id',
      [`Mathematics ${suffix}`],
    )
    courseId = course.rows[0].id
    const subject = await pool!.query<{ id: string }>(
      'INSERT INTO subjects (course_id, name) VALUES ($1, $2) RETURNING id',
      [courseId, `Algebra ${suffix}`],
    )
    subjectId = subject.rows[0].id

    await pool!.query(
      'INSERT INTO class_courses (school_id, class_id, course_id) VALUES ($1, $2, $3)',
      [schoolId, classId, courseId],
    )

    const student = await createSchoolUser('Ada', 'Student', 'student', 'student')
    studentId = student.id
    const otherStudent = await createSchoolUser('Lin', 'Other Student', 'student', 'other-student')
    otherStudentId = otherStudent.id

    await pool!.query(
      `INSERT INTO student_enrolments (school_id, class_id, student_id, status)
       VALUES ($1, $2, $3, 'active'), ($1, $4, $5, 'active')`,
      [schoolId, classId, studentId, otherClass.rows[0].id, otherStudentId],
    )
    await pool!.query(
      `INSERT INTO teacher_assignments
         (school_id, teacher_id, role_type, class_id)
       VALUES ($1, $2, 'class_teacher', $3),
              ($1, $4, 'class_teacher', $5)`,
      [schoolId, teacherId, classId, secondTeacherId, otherClass.rows[0].id],
    )
    await pool!.query(
      `INSERT INTO teacher_assignments
         (school_id, teacher_id, role_type, class_id, subject_id, course_id)
       VALUES ($1, $2, 'subject_teacher', $3, $4, $5)`,
      [schoolId, teacherId, classId, subjectId, courseId],
    )

    const permissionAdmin = await pool!.query<{ id: string }>(
      `INSERT INTO platform_admins (username, email, password_hash, status)
       VALUES ($1, $2, 'test-only-hash', 'active') RETURNING id`,
      [`teacher-dashboard-admin_${suffix}`, `teacher-dashboard-admin_${suffix}@example.test`],
    )
    permissionAdminId = permissionAdmin.rows[0].id
    await pool!.query(
      `INSERT INTO user_access_permissions (user_id, role, permissions, granted_by)
       VALUES ($1, 'teacher', $2::jsonb, $3)`,
      [
        teacherId,
        JSON.stringify({
          'dashboard.view': true,
          'profile.view': true,
          'teacher.subjects.view': true,
          'teacher.class.view': true,
        }),
        permissionAdminId,
      ],
    )
    await pool!.query(
      `INSERT INTO auth_sessions (user_id, membership_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour')`,
      [teacherId, membershipId, tokenHash],
    )

    process.env.DATABASE_URL = process.env.TEST_APP_DATABASE_URL!
    process.env.PLATFORM_DATABASE_URL = process.env.TEST_PLATFORM_DATABASE_URL ?? ''
    const { default: app } = await import('../src/app.js')
    const server = app.listen(0)
    closeServer = () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.once('listening', resolve)
    })
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}`

    const unauthorized = await fetch(`${baseUrl}/api/teacher/dashboard`)
    assert.equal(unauthorized.status, 401)

    const response = await fetch(`${baseUrl}/api/teacher/dashboard`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    })
    assert.equal(response.status, 200)
    const body = await response.json() as {
      user: { id: string; teacherId: string; schoolId: string; isClassTeacher: boolean }
      school: { id: string; name: string }
      assignedSubjects: { id: string; name: string; courseName: string }[]
      class: { id: string; name: string }
      students: { id: string; firstName: string; lastName: string }[]
    }
    assert.equal(body.user.id, teacherId)
    assert.equal(body.user.teacherId, teacherId)
    assert.equal(body.user.schoolId, schoolId)
    assert.equal(body.user.isClassTeacher, true)
    assert.equal(body.school.id, schoolId)
    assert.equal(body.assignedSubjects.length, 1)
    assert.equal(body.assignedSubjects[0].id, subjectId)
    assert.equal(body.assignedSubjects[0].name, `Algebra ${suffix}`)
    assert.equal(body.assignedSubjects[0].courseName, `Mathematics ${suffix}`)
    assert.equal(body.class.id, classId)
    assert.equal(body.students.length, 1)
    assert.equal(body.students[0].id, studentId)
    assert.notEqual(body.students[0].id, otherStudentId)
    assert.notEqual(body.class.id, otherClass.rows[0].id)
  } finally {
    if (closeServer) await closeServer()
    if (teacherId) {
      await pool!.query('DELETE FROM auth_sessions WHERE user_id = $1', [teacherId])
      await pool!.query('DELETE FROM user_access_permissions WHERE user_id = $1', [teacherId])
      await pool!.query('DELETE FROM user_permission_overrides WHERE user_id = $1', [teacherId])
      await pool!.query('DELETE FROM teacher_assignments WHERE teacher_id = $1', [teacherId])
    }
    if (schoolId) {
      await pool!.query('DELETE FROM student_enrolments WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM teacher_assignments WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM class_courses WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM user_permission_overrides WHERE user_id = ANY($1::uuid[])', [userIds])
      await pool!.query('DELETE FROM school_memberships WHERE user_id = ANY($1::uuid[])', [userIds])
      await pool!.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      await pool!.query('DELETE FROM classes WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM schools WHERE id = $1', [schoolId])
    }
    if (subjectId) await pool!.query('DELETE FROM subjects WHERE id = $1', [subjectId])
    if (courseId) await pool!.query('DELETE FROM courses WHERE id = $1', [courseId])
    if (permissionAdminId) await pool!.query('DELETE FROM platform_admins WHERE id = $1', [permissionAdminId])
  }
})
