import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import pg from 'pg'

const connectionString = process.env.TEST_DATABASE_URL
const pool = connectionString ? new pg.Pool({ connectionString, max: 4 }) : null

after(async () => { await pool?.end() })

test('global courses receive unique catalogue codes', { skip: !connectionString }, async () => {
  const suffix = randomUUID()
  const courseIds: string[] = []
  try {
    const first = await pool!.query<{ id: string; code: string }>(
      'INSERT INTO courses (name, description) VALUES ($1, $2) RETURNING id, code',
      [`Course One ${suffix}`, 'Global catalogue test course.'],
    )
    courseIds.push(first.rows[0].id)
    const second = await pool!.query<{ id: string; code: string }>(
      'INSERT INTO courses (name, description) VALUES ($1, $2) RETURNING id, code',
      [`Course Two ${suffix}`, 'Global catalogue test course.'],
    )
    courseIds.push(second.rows[0].id)
    assert.match(first.rows[0].code, /^COURSE-[A-F0-9]{32}$/)
    assert.match(second.rows[0].code, /^COURSE-[A-F0-9]{32}$/)
    assert.notEqual(first.rows[0].code, second.rows[0].code)
  } finally {
    if (courseIds.length) await pool!.query('DELETE FROM courses WHERE id = ANY($1::uuid[])', [courseIds])
  }
})

test('class course distribution and student enrolment enforce school ownership and uniqueness', {
  skip: !connectionString,
}, async () => {
  const suffix = randomUUID()
  const schoolIds: string[] = []
  const classIds: string[] = []
  const studentIds: string[] = []
  let courseId: string | undefined
  try {
    for (let index = 0; index < 2; index += 1) {
      const school = await pool!.query<{ id: string }>(
        `INSERT INTO schools (name, slug, school_code, registration_enabled, status)
         VALUES ($1, $2, $3, FALSE, 'active') RETURNING id`,
        [`Academic Assignment Test ${suffix} ${index}`, `academic-assignment-${suffix}-${index}`, String(randomInt(100000, 1000000))],
      )
      schoolIds.push(school.rows[0].id)
      const classRow = await pool!.query<{ id: string }>(
        'INSERT INTO classes (school_id, name) VALUES ($1, $2) RETURNING id',
        [schoolIds[index], `Class ${suffix} ${index}`],
      )
      classIds.push(classRow.rows[0].id)
      const student = await pool!.query<{ id: string }>(
        `INSERT INTO users (school_id, first_name, last_name, username, email, role, status)
         VALUES ($1, 'Test', 'Student', $2, $3, 'student', 'active') RETURNING id`,
        [schoolIds[index], `academic_student_${suffix}_${index}`, `academic_student_${suffix}_${index}@example.test`],
      )
      studentIds.push(student.rows[0].id)
      await pool!.query(
        `INSERT INTO school_memberships (user_id, school_id, role_id, status)
         SELECT $1, $2, role.id, 'active'
         FROM roles AS role WHERE role.key = 'student' AND role.school_id IS NULL`,
        [studentIds[index], schoolIds[index]],
      )
    }

    const course = await pool!.query<{ id: string }>(
      'INSERT INTO courses (name, description) VALUES ($1, $2) RETURNING id',
      [`Assigned Course ${suffix}`, 'Global course distributed to a class.'],
    )
    courseId = course.rows[0].id

    const assigned = await pool!.query(
      'INSERT INTO class_courses (school_id, class_id, course_id) VALUES ($1, $2, $3) RETURNING class_id',
      [schoolIds[0], classIds[0], courseId],
    )
    assert.equal(assigned.rowCount, 1)
    await assert.rejects(
      pool!.query(
        'INSERT INTO class_courses (school_id, class_id, course_id) VALUES ($1, $2, $3)',
        [schoolIds[0], classIds[0], courseId],
      ),
      (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === '23505',
    )

    const enrolment = await pool!.query(
      `INSERT INTO student_enrolments (school_id, class_id, student_id, status)
       VALUES ($1, $2, $3, 'active') RETURNING student_id`,
      [schoolIds[0], classIds[0], studentIds[0]],
    )
    assert.equal(enrolment.rowCount, 1)
    await assert.rejects(
      pool!.query(
        `INSERT INTO student_enrolments (school_id, class_id, student_id, status)
         VALUES ($1, $2, $3, 'active')`,
        [schoolIds[1], classIds[1], studentIds[0]],
      ),
      (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === '23503',
    )
  } finally {
    if (schoolIds.length) {
      await pool!.query('DELETE FROM student_enrolments WHERE school_id = ANY($1::uuid[])', [schoolIds])
      await pool!.query('DELETE FROM class_courses WHERE school_id = ANY($1::uuid[])', [schoolIds])
      await pool!.query('DELETE FROM school_memberships WHERE user_id = ANY($1::uuid[])', [studentIds])
      await pool!.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [studentIds])
      await pool!.query('DELETE FROM classes WHERE school_id = ANY($1::uuid[])', [schoolIds])
      await pool!.query('DELETE FROM schools WHERE id = ANY($1::uuid[])', [schoolIds])
    }
    if (courseId) await pool!.query('DELETE FROM courses WHERE id = $1', [courseId])
  }
})
