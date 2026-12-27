import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import pg from 'pg'

const connectionString = process.env.TEST_DATABASE_URL
const pool = connectionString ? new pg.Pool({ connectionString, max: 4 }) : null

after(async () => { await pool?.end() })

test('new courses receive unique school-scoped course codes', { skip: !connectionString }, async () => {
  const suffix = randomUUID()
  const school = await pool!.query<{ id: string }>(
    `INSERT INTO schools (name, slug, school_code, registration_enabled, status)
     VALUES ($1, $2, $3, FALSE, 'active') RETURNING id`,
    [`Academic Code Test ${suffix}`, `academic-code-${suffix}`, String(randomInt(100000, 1000000))],
  )
  try {
    const first = await pool!.query<{ course_code: string }>(
      'INSERT INTO courses (school_id, name) VALUES ($1, $2) RETURNING course_code',
      [school.rows[0].id, `Course One ${suffix}`],
    )
    const second = await pool!.query<{ course_code: string }>(
      'INSERT INTO courses (school_id, name) VALUES ($1, $2) RETURNING course_code',
      [school.rows[0].id, `Course Two ${suffix}`],
    )
    assert.match(first.rows[0].course_code, /^KT-[A-F0-9]{10}$/)
    assert.match(second.rows[0].course_code, /^KT-[A-F0-9]{10}$/)
    assert.notEqual(first.rows[0].course_code, second.rows[0].course_code)
  } finally {
    await pool!.query('DELETE FROM schools WHERE id = $1', [school.rows[0].id])
  }
})

test('student course assignments enforce same-school ownership and prevent duplicates', { skip: !connectionString }, async () => {
  const suffix = randomUUID()
  const schoolIds: string[] = []
  const studentIds: string[] = []
  try {
    for (let index = 0; index < 2; index += 1) {
      const school = await pool!.query<{ id: string }>(
        `INSERT INTO schools (name, slug, school_code, registration_enabled, status)
         VALUES ($1, $2, $3, FALSE, 'active') RETURNING id`,
        [`Academic Assignment Test ${suffix} ${index}`, `academic-assignment-${suffix}-${index}`, String(randomInt(100000, 1000000))],
      )
      schoolIds.push(school.rows[0].id)
      const student = await pool!.query<{ id: string }>(
        `INSERT INTO users (school_id, first_name, last_name, username, email, password_hash, role, status)
         VALUES ($1, 'Test', 'Student', $2, $3, NULL, 'student', 'active') RETURNING id`,
        [schoolIds[index], `academic_student_${suffix}_${index}`, `academic_student_${suffix}_${index}@example.test`],
      )
      studentIds.push(student.rows[0].id)
    }
    const course = await pool!.query<{ id: string }>(
      'INSERT INTO courses (school_id, name) VALUES ($1, $2) RETURNING id',
      [schoolIds[0], `Assigned Course ${suffix}`],
    )
    const inserted = await pool!.query(
      `INSERT INTO student_course_assignments (school_id, course_id, student_id)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING student_id`,
      [schoolIds[0], course.rows[0].id, studentIds[0]],
    )
    assert.equal(inserted.rowCount, 1)
    const duplicate = await pool!.query(
      `INSERT INTO student_course_assignments (school_id, course_id, student_id)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING student_id`,
      [schoolIds[0], course.rows[0].id, studentIds[0]],
    )
    assert.equal(duplicate.rowCount, 0)
    await assert.rejects(
      pool!.query(
        `INSERT INTO student_course_assignments (school_id, course_id, student_id)
         VALUES ($1, $2, $3)`,
        [schoolIds[1], course.rows[0].id, studentIds[1]],
      ),
      (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === '23503',
    )
  } finally {
    if (schoolIds.length) {
      await pool!.query('DELETE FROM student_course_assignments WHERE school_id = ANY($1::uuid[])', [schoolIds])
      await pool!.query('DELETE FROM users WHERE school_id = ANY($1::uuid[])', [schoolIds])
      await pool!.query('DELETE FROM courses WHERE school_id = ANY($1::uuid[])', [schoolIds])
      await pool!.query('DELETE FROM schools WHERE id = ANY($1::uuid[])', [schoolIds])
    }
  }
})
