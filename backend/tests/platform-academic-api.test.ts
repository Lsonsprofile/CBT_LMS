import assert from 'node:assert/strict'
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import pg from 'pg'

const connectionString = process.env.TEST_DATABASE_URL
const pool = connectionString ? new pg.Pool({ connectionString, max: 5 }) : null

after(async () => { await pool?.end() })

test('Platform Admin academic API lists course codes and controls student course assignment', {
  skip: !connectionString,
}, async () => {
  const suffix = randomUUID()
  const schoolIds: string[] = []
  let adminId: string | undefined
  let server: import('node:http').Server | undefined
  const token = randomBytes(32).toString('base64url')
  const tokenHash = createHash('sha256').update(token).digest('hex')

  try {
    for (let index = 0; index < 2; index += 1) {
      const school = await pool!.query<{ id: string }>(
        `INSERT INTO schools (name, slug, school_code, registration_enabled, status)
         VALUES ($1, $2, $3, FALSE, 'active') RETURNING id`,
        [`Academic API School ${suffix} ${index}`, `academic-api-${suffix}-${index}`, String(randomInt(100000, 1000000))],
      )
      schoolIds.push(school.rows[0].id)
    }
    const admin = await pool!.query<{ id: string }>(
      `INSERT INTO platform_admins (username, email, password_hash, status)
       VALUES ($1, $2, 'test-only-hash', 'active') RETURNING id`,
      [`academic-api-${suffix}`, `academic-api-${suffix}@example.test`],
    )
    adminId = admin.rows[0].id
    await pool!.query(
      `INSERT INTO platform_admin_sessions (platform_admin_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour')`,
      [adminId, tokenHash],
    )
    const student = await pool!.query<{ id: string }>(
      `INSERT INTO users (school_id, first_name, last_name, username, email, password_hash, role, status)
       VALUES ($1, 'Test', 'Student', $2, $3, NULL, 'student', 'active') RETURNING id`,
      [schoolIds[0], `academic_api_student_${suffix}`, `academic_api_student_${suffix}@example.test`],
    )
    const course = await pool!.query<{ id: string; course_code: string }>(
      'INSERT INTO courses (school_id, name) VALUES ($1, $2) RETURNING id, course_code',
      [schoolIds[0], `Academic API Course ${suffix}`],
    )

    process.env.DATABASE_URL = connectionString!
    process.env.PLATFORM_DATABASE_URL = connectionString!
    const { default: app } = await import('../src/app.js')
    server = app.listen(0)
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}`
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' }

    const unauthorized = await fetch(`${baseUrl}/api/platform/academic/schools/${schoolIds[0]}/courses`)
    assert.equal(unauthorized.status, 401)

    const coursesResponse = await fetch(`${baseUrl}/api/platform/academic/schools/${schoolIds[0]}/courses`, { headers })
    assert.equal(coursesResponse.status, 200)
    const coursesBody = await coursesResponse.json() as { courses: { id: string; courseCode: string }[] }
    assert.equal(coursesBody.courses[0]?.id, course.rows[0].id)
    assert.equal(coursesBody.courses[0]?.courseCode, course.rows[0].course_code)

    const schoolCourseResponse = await fetch(`${baseUrl}/api/platform/academic/schools/${schoolIds[1]}/courses`, {
      method: 'POST', headers,
      body: JSON.stringify({ name: `School Catalogue Course ${suffix}`, description: 'Available to students after individual assignment.' }),
    })
    assert.equal(schoolCourseResponse.status, 201)
    const schoolCourseBody = await schoolCourseResponse.json() as { course: { id: string; schoolId: string; courseCode: string } }
    assert.equal(schoolCourseBody.course.schoolId, schoolIds[1])
    assert.match(schoolCourseBody.course.courseCode, /^KT-[A-F0-9]{10}$/)

    const duplicateSchoolCourseResponse = await fetch(`${baseUrl}/api/platform/academic/schools/${schoolIds[1]}/courses`, {
      method: 'POST', headers,
      body: JSON.stringify({ name: `School Catalogue Course ${suffix}` }),
    })
    assert.equal(duplicateSchoolCourseResponse.status, 409)

    const assignmentResponse = await fetch(`${baseUrl}/api/platform/academic/assignments`, {
      method: 'POST', headers,
      body: JSON.stringify({ schoolId: schoolIds[0], courseId: course.rows[0].id, studentId: student.rows[0].id }),
    })
    assert.equal(assignmentResponse.status, 201)

    const duplicateResponse = await fetch(`${baseUrl}/api/platform/academic/assignments`, {
      method: 'POST', headers,
      body: JSON.stringify({ schoolId: schoolIds[0], courseId: course.rows[0].id, studentId: student.rows[0].id }),
    })
    assert.equal(duplicateResponse.status, 409)

    const crossSchoolResponse = await fetch(`${baseUrl}/api/platform/academic/assignments`, {
      method: 'POST', headers,
      body: JSON.stringify({ schoolId: schoolIds[1], courseId: course.rows[0].id, studentId: student.rows[0].id }),
    })
    assert.equal(crossSchoolResponse.status, 404)
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()))
    if (schoolIds.length) {
      await pool!.query('DELETE FROM student_course_assignments WHERE school_id = ANY($1::uuid[])', [schoolIds])
      await pool!.query('DELETE FROM users WHERE school_id = ANY($1::uuid[])', [schoolIds])
      await pool!.query('DELETE FROM courses WHERE school_id = ANY($1::uuid[])', [schoolIds])
    }
    if (adminId) await pool!.query('DELETE FROM platform_admins WHERE id = $1', [adminId])
    if (schoolIds.length) await pool!.query('DELETE FROM schools WHERE id = ANY($1::uuid[])', [schoolIds])
  }
})
