import assert from 'node:assert/strict'
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import pg from 'pg'

const connectionString = process.env.TEST_DATABASE_URL
const pool = connectionString ? new pg.Pool({ connectionString, max: 5 }) : null

after(async () => { await pool?.end() })

test('student dashboard returns only the authenticated student profile and assigned courses', {
  skip: !connectionString,
}, async () => {
  const suffix = randomUUID()
  let schoolId: string | undefined
  let studentId: string | undefined
  let secondStudentId: string | undefined
  let teacherId: string | undefined
  let permissionAdminId: string | undefined
  let server: import('node:http').Server | undefined
  const token = randomBytes(32).toString('base64url')
  const tokenHash = createHash('sha256').update(token).digest('hex')
  const teacherToken = randomBytes(32).toString('base64url')
  const teacherTokenHash = createHash('sha256').update(teacherToken).digest('hex')

  try {
    const school = await pool!.query<{ id: string }>(
      `INSERT INTO schools (name, slug, school_code, registration_enabled, status)
       VALUES ($1, $2, $3, FALSE, 'active') RETURNING id`,
      [`Student Dashboard School ${suffix}`, `student-dashboard-${suffix}`, String(randomInt(100000, 1000000))],
    )
    schoolId = school.rows[0].id
    const student = await pool!.query<{ id: string }>(
      `INSERT INTO users (school_id, first_name, middle_name, last_name, username, email, password_hash, role, status)
       VALUES ($1, 'Ada', 'L', 'Student', $2, $3, NULL, 'student', 'active') RETURNING id`,
      [schoolId, `student_dashboard_${suffix}`, `student_dashboard_${suffix}@example.test`],
    )
    studentId = student.rows[0].id
    const secondStudent = await pool!.query<{ id: string }>(
      `INSERT INTO users (school_id, first_name, last_name, username, email, password_hash, role, status)
       VALUES ($1, 'Grace', 'Other Student', $2, $3, NULL, 'student', 'active') RETURNING id`,
      [schoolId, `student_dashboard_other_${suffix}`, `student_dashboard_other_${suffix}@example.test`],
    )
    secondStudentId = secondStudent.rows[0].id
    const teacher = await pool!.query<{ id: string }>(
      `INSERT INTO users (school_id, first_name, last_name, username, email, password_hash, role, status)
       VALUES ($1, 'Grace', 'Teacher', $2, $3, NULL, 'teacher', 'active') RETURNING id`,
      [schoolId, `student_dashboard_teacher_${suffix}`, `student_dashboard_teacher_${suffix}@example.test`],
    )
    teacherId = teacher.rows[0].id

    const permissionAdmin = await pool!.query<{ id: string }>(
      `INSERT INTO platform_admins (username, email, password_hash, status)
       VALUES ($1, $2, 'test-only-hash', 'active') RETURNING id`,
      [`student-dashboard-admin_${suffix}`, `student-dashboard-admin_${suffix}@example.test`],
    )
    permissionAdminId = permissionAdmin.rows[0].id
    await pool!.query(
      `INSERT INTO user_access_permissions (user_id, role, permissions, granted_by)
       VALUES
         ($1, 'student', $3::jsonb, $5),
         ($2, 'teacher', $4::jsonb, $5)`,
      [
        studentId,
        teacherId,
        JSON.stringify({ 'dashboard.view': true, 'profile.view': true, 'student.courses.view': true }),
        JSON.stringify({ 'dashboard.view': true, 'profile.view': true }),
        permissionAdminId,
      ],
    )
    const course = await pool!.query<{ id: string }>(
      'INSERT INTO courses (school_id, name, description) VALUES ($1, $2, $3) RETURNING id',
      [schoolId, `Assigned Course ${suffix}`, 'A course assigned by the Platform Admin.'],
    )
    await pool!.query(
      'INSERT INTO student_course_assignments (school_id, course_id, student_id) VALUES ($1, $2, $3)',
      [schoolId, course.rows[0].id, studentId],
    )
    const otherCourse = await pool!.query<{ id: string }>(
      'INSERT INTO courses (school_id, name, description) VALUES ($1, $2, $3) RETURNING id',
      [schoolId, `Other Student Course ${suffix}`, 'Must not appear in another student dashboard.'],
    )
    await pool!.query(
      'INSERT INTO student_course_assignments (school_id, course_id, student_id) VALUES ($1, $2, $3)',
      [schoolId, otherCourse.rows[0].id, secondStudentId],
    )
    await pool!.query(
      `INSERT INTO school_user_sessions (school_id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour')`,
      [schoolId, studentId, tokenHash],
    )
    await pool!.query(
      `INSERT INTO school_user_sessions (school_id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour')`,
      [schoolId, teacherId, teacherTokenHash],
    )

    process.env.DATABASE_URL = process.env.TEST_APP_DATABASE_URL ?? connectionString!
    process.env.PLATFORM_DATABASE_URL = process.env.TEST_PLATFORM_DATABASE_URL ?? connectionString!
    const { default: app } = await import('../src/app.js')
    server = app.listen(0)
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}`

    const unauthorized = await fetch(`${baseUrl}/api/student/dashboard`)
    assert.equal(unauthorized.status, 401)

    const wrongRoleResponse = await fetch(`${baseUrl}/api/student/dashboard`, {
      headers: { Authorization: `Bearer ${teacherToken}`, Accept: 'application/json' },
    })
    assert.equal(wrongRoleResponse.status, 403)

    const response = await fetch(`${baseUrl}/api/student/dashboard?studentId=${encodeURIComponent(secondStudentId!)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    })
    assert.equal(response.status, 200)
    const body = await response.json() as {
      user: { id: string; studentId: string; firstName: string; schoolName: string; role: string }
      courses: { id: string; name: string; description: string }[]
    }
    assert.equal(body.user.id, studentId)
    assert.equal(body.user.studentId, studentId)
    assert.equal(body.user.firstName, 'Ada')
    assert.equal(body.user.schoolName, `Student Dashboard School ${suffix}`)
    assert.equal(body.user.role, 'student')
    assert.equal(body.courses.length, 1)
    assert.equal(body.courses[0].id, course.rows[0].id)
    assert.equal(body.courses[0].description, 'A course assigned by the Platform Admin.')
    assert.notEqual(body.user.id, secondStudentId)
    assert.equal(body.courses.some((assignedCourse) => assignedCourse.id === otherCourse.rows[0].id), false)
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()))
    if (schoolId) {
      await pool!.query('DELETE FROM school_user_sessions WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM student_course_assignments WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM users WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM courses WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM schools WHERE id = $1', [schoolId])
    }
    if (permissionAdminId) await pool!.query('DELETE FROM platform_admins WHERE id = $1', [permissionAdminId])
  }
})
