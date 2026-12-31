import assert from 'node:assert/strict'
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import pg from 'pg'

const connectionString = process.env.TEST_DATABASE_URL
const pool = connectionString ? new pg.Pool({ connectionString, max: 5 }) : null

after(async () => { await pool?.end() })

test('student dashboard returns only the authenticated student profile and class-distributed courses', {
  skip: !connectionString || !process.env.TEST_APP_DATABASE_URL,
}, async () => {
  const suffix = randomUUID()
  let schoolId: string | undefined
  let studentId: string | undefined
  let secondStudentId: string | undefined
  let teacherId: string | undefined
  let permissionAdminId: string | undefined
  const classIds: string[] = []
  const courseIds: string[] = []
  const subjectIds: string[] = []
  const userIds: string[] = []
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

    const createUser = async (firstName: string, lastName: string, role: 'student' | 'teacher', label: string) => {
      const result = await pool!.query<{ id: string }>(
        `INSERT INTO users (school_id, first_name, last_name, username, email, role, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'active') RETURNING id`,
        [schoolId, firstName, lastName, `student_dashboard_${label}_${suffix}`, `student_dashboard_${label}_${suffix}@example.test`, role],
      )
      const id = result.rows[0].id
      userIds.push(id)
      await pool!.query(
        `INSERT INTO school_memberships (user_id, school_id, role_id, status)
         SELECT $1, $2, role.id, 'active'
         FROM roles AS role WHERE role.key = $3 AND role.school_id IS NULL`,
        [id, schoolId, role],
      )
      return id
    }

    studentId = await createUser('Ada', 'Student', 'student', 'primary')
    secondStudentId = await createUser('Grace', 'Other Student', 'student', 'secondary')
    teacherId = await createUser('Grace', 'Teacher', 'teacher', 'teacher')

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
        JSON.stringify({ 'dashboard.view': true, 'profile.view': true, 'student.courses.view': true, 'student.materials.view': true }),
        JSON.stringify({ 'dashboard.view': true, 'profile.view': true }),
        permissionAdminId,
      ],
    )

    const firstClass = await pool!.query<{ id: string }>(
      'INSERT INTO classes (school_id, name) VALUES ($1, $2) RETURNING id',
      [schoolId, `Primary Class ${suffix}`],
    )
    classIds.push(firstClass.rows[0].id)
    const secondClass = await pool!.query<{ id: string }>(
      'INSERT INTO classes (school_id, name) VALUES ($1, $2) RETURNING id',
      [schoolId, `Secondary Class ${suffix}`],
    )
    classIds.push(secondClass.rows[0].id)

    const course = await pool!.query<{ id: string }>(
      'INSERT INTO courses (name, description) VALUES ($1, $2) RETURNING id',
      [`Assigned Course ${suffix}`, 'A course assigned to the primary class.'],
    )
    courseIds.push(course.rows[0].id)
    const otherCourse = await pool!.query<{ id: string }>(
      'INSERT INTO courses (name, description) VALUES ($1, $2) RETURNING id',
      [`Other Student Course ${suffix}`, 'Distributed to the secondary class only.'],
    )
    courseIds.push(otherCourse.rows[0].id)

    await pool!.query(
      'INSERT INTO class_courses (school_id, class_id, course_id) VALUES ($1, $2, $3), ($1, $4, $5)',
      [schoolId, classIds[0], courseIds[0], classIds[1], courseIds[1]],
    )
    const subject = await pool!.query<{ id: string }>(
      'INSERT INTO subjects (course_id, name) VALUES ($1, $2) RETURNING id',
      [courseIds[0], `Mathematics ${suffix}`],
    )
    subjectIds.push(subject.rows[0].id)
    await pool!.query(
      `INSERT INTO student_enrolments (school_id, class_id, student_id, status)
       VALUES ($1, $2, $3, 'active'), ($1, $4, $5, 'active')`,
      [schoolId, classIds[0], studentId, classIds[1], secondStudentId],
    )
    await pool!.query(
      `INSERT INTO learning_materials
         (school_id, subject_id, class_id, title, description, created_by)
       VALUES
         ($1, $2, $3, $4, $5, $6),
         ($1, $2, $7, $8, $9, $6)`,
      [schoolId, subjectIds[0], classIds[0], `Algebra Notes ${suffix}`, 'Primary class learning resource.', studentId,
       classIds[1], `Secondary Notes ${suffix}`, 'Must not be visible to the primary student.'],
    )
    await pool!.query(
      `INSERT INTO timetable_entries
         (school_id, class_id, subject_id, teacher_id, day_of_week,
          start_time, end_time, status, created_by)
       VALUES ($1, $2, $3, $4, 1, '09:00', '10:00', 'published', $4)`,
      [schoolId, classIds[0], subjectIds[0], teacherId],
    )
    await pool!.query(
      `INSERT INTO user_permission_overrides
         (user_id, school_id, permission_id, effect, reason, created_by)
       SELECT $1, $2, permission.id, 'deny', 'Timetable names are not messaging directory access', $3
         FROM permissions AS permission
        WHERE permission.key = 'messages.view'
       ON CONFLICT DO NOTHING`,
      [studentId, schoolId, studentId],
    )

    await pool!.query(
      `INSERT INTO school_user_sessions (school_id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour'),
              ($1, $4, $5, NOW() + INTERVAL '1 hour')`,
      [schoolId, studentId, tokenHash, teacherId, teacherTokenHash],
    )

    process.env.DATABASE_URL = process.env.TEST_APP_DATABASE_URL!
    process.env.PLATFORM_DATABASE_URL = process.env.TEST_PLATFORM_DATABASE_URL ?? ''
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
    assert.equal(body.courses[0].id, courseIds[0])
    assert.equal(body.courses[0].description, 'A course assigned to the primary class.')
    assert.notEqual(body.user.id, secondStudentId)
    assert.equal(body.courses.some((assignedCourse) => assignedCourse.id === courseIds[1]), false)

    const materialsResponse = await fetch(`${baseUrl}/api/student/materials`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    })
    assert.equal(materialsResponse.status, 200)
    const materialsBody = await materialsResponse.json() as {
      materials: { title: string; subjectName: string; courseName: string; className: string }[]
    }
    assert.equal(materialsBody.materials.length, 1)
    assert.equal(materialsBody.materials[0].title, `Algebra Notes ${suffix}`)
    assert.equal(materialsBody.materials[0].subjectName, `Mathematics ${suffix}`)
    assert.equal(materialsBody.materials[0].courseName, `Assigned Course ${suffix}`)
    assert.equal(materialsBody.materials[0].className, `Primary Class ${suffix}`)

    const timetableResponse = await fetch(`${baseUrl}/api/student/timetable`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    })
    assert.equal(timetableResponse.status, 200)
    const timetableBody = await timetableResponse.json() as { entries: { teacherName: string; subjectName: string }[] }
    assert.equal(timetableBody.entries.length, 1)
    assert.equal(timetableBody.entries[0].teacherName, 'Grace Teacher')
    assert.equal(timetableBody.entries[0].subjectName, `Mathematics ${suffix}`)
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()))
    if (schoolId) {
      await pool!.query('DELETE FROM school_user_sessions WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM timetable_entries WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM learning_materials WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM student_enrolments WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM class_courses WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM user_access_permissions WHERE user_id = ANY($1::uuid[])', [userIds])
      await pool!.query('DELETE FROM user_permission_overrides WHERE user_id = ANY($1::uuid[])', [userIds])
      await pool!.query('DELETE FROM school_memberships WHERE user_id = ANY($1::uuid[])', [userIds])
      await pool!.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      await pool!.query('DELETE FROM classes WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM schools WHERE id = $1', [schoolId])
    }
    if (subjectIds.length) await pool!.query('DELETE FROM subjects WHERE id = ANY($1::uuid[])', [subjectIds])
    if (courseIds.length) await pool!.query('DELETE FROM courses WHERE id = ANY($1::uuid[])', [courseIds])
    if (permissionAdminId) await pool!.query('DELETE FROM platform_admins WHERE id = $1', [permissionAdminId])
  }
})
