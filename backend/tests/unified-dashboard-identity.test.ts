import assert from 'node:assert/strict'
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import pg from 'pg'

const connectionString = process.env.TEST_DATABASE_URL
const pool = connectionString ? new pg.Pool({ connectionString, max: 5 }) : null

after(async () => { await pool?.end() })

test('unified dashboard identity resolves school, teacher and platform sessions server-side', {
  skip: !connectionString,
}, async () => {
  const suffix = randomUUID()
  let schoolId: string | undefined
  let studentId: string | undefined
  let teacherId: string | undefined
  let adminId: string | undefined
  let server: import('node:http').Server | undefined
  const studentToken = randomBytes(32).toString('base64url')
  const teacherToken = randomBytes(32).toString('base64url')
  const platformToken = randomBytes(32).toString('base64url')
  const hash = (token: string) => createHash('sha256').update(token).digest('hex')

  try {
    const school = await pool!.query<{ id: string }>(
      `INSERT INTO schools (name, slug, school_code, registration_enabled, status)
       VALUES ($1, $2, $3, FALSE, 'active') RETURNING id`,
      [`Unified Identity School ${suffix}`, `unified-identity-${suffix}`, String(randomInt(100000, 1000000))],
    )
    schoolId = school.rows[0].id

    const student = await pool!.query<{ id: string }>(
      `INSERT INTO users (school_id, first_name, middle_name, last_name, username, email, role, status)
       VALUES ($1, 'Ada', 'L', 'Student', $2, $3, 'student', 'active') RETURNING id`,
      [schoolId, `unified_student_${suffix}`, `unified_student_${suffix}@example.test`],
    )
    studentId = student.rows[0].id

    const teacher = await pool!.query<{ id: string }>(
      `INSERT INTO users (school_id, first_name, last_name, username, email, role, status)
       VALUES ($1, 'Grace', 'Teacher', $2, $3, 'teacher', 'active') RETURNING id`,
      [schoolId, `unified_teacher_${suffix}`, `unified_teacher_${suffix}@example.test`],
    )
    teacherId = teacher.rows[0].id

    await pool!.query(
      `INSERT INTO school_memberships (user_id, school_id, role_id, status)
       SELECT $1, $2, role.id, 'active'
         FROM roles AS role
        WHERE role.key = 'student' AND role.school_id IS NULL`,
      [studentId, schoolId],
    )
    await pool!.query(
      `INSERT INTO school_memberships (user_id, school_id, role_id, status)
       SELECT $1, $2, role.id, 'active'
         FROM roles AS role
        WHERE role.key = 'teacher' AND role.school_id IS NULL`,
      [teacherId, schoolId],
    )

    const admin = await pool!.query<{ id: string }>(
      `INSERT INTO platform_admins (username, email, password_hash, status)
       VALUES ($1, $2, 'test-only-hash', 'active') RETURNING id`,
      [`unified_identity_admin_${suffix}`, `unified_identity_admin_${suffix}@example.test`],
    )
    adminId = admin.rows[0].id

    await pool!.query(
      `INSERT INTO user_access_permissions (user_id, role, permissions, granted_by)
       VALUES
         ($1, 'student', $3::jsonb, $5),
         ($2, 'teacher', $4::jsonb, $5)`,
      [
        studentId,
        teacherId,
        JSON.stringify({ 'dashboard.view': true, 'profile.view': true, 'student.courses.view': true }),
        JSON.stringify({ 'dashboard.view': true, 'profile.view': true, 'teacher.subjects.view': true }),
        adminId,
      ],
    )

    await pool!.query(
      `INSERT INTO school_user_sessions (school_id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour')`,
      [schoolId, studentId, hash(studentToken)],
    )
    await pool!.query(
      `INSERT INTO teacher_sessions (teacher_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour')`,
      [teacherId, hash(teacherToken)],
    )
    await pool!.query(
      `INSERT INTO platform_admin_sessions (platform_admin_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour')`,
      [adminId, hash(platformToken)],
    )

    process.env.DATABASE_URL = process.env.TEST_APP_DATABASE_URL ?? connectionString!
    process.env.PLATFORM_DATABASE_URL = process.env.TEST_PLATFORM_DATABASE_URL ?? connectionString!
    const { default: app } = await import('../src/app.js')
    server = app.listen(0)
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}/api/dashboard/identity`

    const unauthorized = await fetch(baseUrl)
    assert.equal(unauthorized.status, 401)

    const studentResponse = await fetch(`${baseUrl}?userId=${encodeURIComponent(teacherId)}`, {
      headers: { Authorization: `Bearer ${studentToken}`, Accept: 'application/json' },
    })
    assert.equal(studentResponse.status, 200)
    const studentBody = await studentResponse.json() as {
      identity: { id: string; role: string; schoolId: string }
      permissions: Record<string, boolean>
      capabilities: string[]
    }
    assert.equal(studentBody.identity.id, studentId)
    assert.equal(studentBody.identity.role, 'student')
    assert.equal(studentBody.identity.schoolId, schoolId)
    assert.equal(studentBody.permissions['student.courses.view'], true)
    assert.equal(studentBody.capabilities.includes('student.courses.view'), true)

    const teacherResponse = await fetch(baseUrl, {
      headers: { Authorization: `Bearer ${teacherToken}`, Accept: 'application/json' },
    })
    assert.equal(teacherResponse.status, 200)
    const teacherBody = await teacherResponse.json() as {
      identity: { id: string; role: string; schoolId: string }
      permissions: Record<string, boolean>
    }
    assert.equal(teacherBody.identity.id, teacherId)
    assert.equal(teacherBody.identity.role, 'teacher')
    assert.equal(teacherBody.identity.schoolId, schoolId)
    assert.equal(teacherBody.permissions['teacher.subjects.view'], true)

    const platformResponse = await fetch(baseUrl, {
      headers: { Authorization: `Bearer ${platformToken}`, Accept: 'application/json' },
    })
    assert.equal(platformResponse.status, 200)
    const platformBody = await platformResponse.json() as {
      identity: { id: string; role: string }
      permissions: Record<string, boolean>
      capabilities: string[]
    }
    assert.equal(platformBody.identity.id, adminId)
    assert.equal(platformBody.identity.role, 'platform_admin')
    assert.equal(platformBody.permissions['dashboard.view'], true)
    assert.equal(platformBody.capabilities.includes('platform.access_control.view'), false)
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()))
    if (studentId) {
      await pool!.query('DELETE FROM user_access_permissions WHERE user_id = $1', [studentId])
      await pool!.query('DELETE FROM school_memberships WHERE user_id = $1', [studentId])
    }
    if (teacherId) {
      await pool!.query('DELETE FROM user_access_permissions WHERE user_id = $1', [teacherId])
      await pool!.query('DELETE FROM teacher_sessions WHERE teacher_id = $1', [teacherId])
      await pool!.query('DELETE FROM school_memberships WHERE user_id = $1', [teacherId])
    }
    if (schoolId) {
      await pool!.query('DELETE FROM school_user_sessions WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM users WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM schools WHERE id = $1', [schoolId])
    }
    if (adminId) {
      await pool!.query('DELETE FROM platform_admin_sessions WHERE platform_admin_id = $1', [adminId])
      await pool!.query('DELETE FROM platform_admins WHERE id = $1', [adminId])
    }
  }
})
