import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import pg from 'pg'

const connectionString = process.env.TEST_DATABASE_URL
const pool = connectionString
  ? new pg.Pool({ connectionString, max: 5 })
  : null

type Fixture = {
  schoolId: string
  platformAdminId: string
  emailPrefix: string
}

async function createFixture(status = 'active'): Promise<Fixture> {
  if (!pool) throw new Error('TEST_DATABASE_URL is required.')
  const suffix = randomUUID()
  const emailPrefix = `approval-test-${suffix}`
  const school = await pool.query<{ id: string }>(
    `INSERT INTO schools (name, slug, registration_enabled, status)
     VALUES ($1, $2, FALSE, $3)
     RETURNING id`,
    [`Approval Test ${suffix}`, `approval-test-${suffix}`, status],
  )
  const admin = await pool.query<{ id: string }>(
    `INSERT INTO platform_admins (email, password_hash, status)
     VALUES ($1, 'test-only-hash', 'active')
     RETURNING id`,
    [`${emailPrefix}@example.test`],
  )
  return {
    schoolId: school.rows[0].id,
    platformAdminId: admin.rows[0].id,
    emailPrefix,
  }
}

async function addSchoolAdmin(
  fixture: Fixture,
  index: number,
  status: 'pending_approval' | 'active' = 'pending_approval',
): Promise<string> {
  if (!pool) throw new Error('TEST_DATABASE_URL is required.')
  const email = `${fixture.emailPrefix}-${index}@example.test`
  const result = await pool.query<{ id: string }>(
    `INSERT INTO users (
       school_id, first_name, last_name, username, email, phone_number,
       password_hash, role, status, password_changed_at, approved_at
     )
     VALUES ($1, 'Test', 'Administrator', $2, $2, '+2348000000000',
             NULL, 'school_admin', $3, NOW(),
             CASE WHEN $3 = 'active' THEN NOW() ELSE NULL END)
     RETURNING id`,
    [fixture.schoolId, email, status],
  )
  return result.rows[0].id
}

async function cleanFixture(fixture: Fixture) {
  if (!pool) return
  await pool.query('DELETE FROM users WHERE school_id = $1', [fixture.schoolId])
  await pool.query('DELETE FROM schools WHERE id = $1', [fixture.schoolId])
  await pool.query('DELETE FROM platform_admins WHERE id = $1', [fixture.platformAdminId])
}

after(async () => {
  await pool?.end()
})

test('pending School Admin queue and staff login lookup use current school status', {
  skip: !connectionString,
}, async () => {
  const fixture = await createFixture()
  try {
    const pendingId = await addSchoolAdmin(fixture, 1)
    await addSchoolAdmin(fixture, 2, 'active')

    const queue = await pool!.query<{ user_id: string }>(
      'SELECT user_id FROM list_pending_school_admin_applications() WHERE school_id = $1',
      [fixture.schoolId],
    )
    assert.deepEqual(queue.rows.map((row) => row.user_id), [pendingId])

    const loginLookup = await pool!.query<{ user_id: string }>(
      'SELECT user_id FROM find_staff_login_account($1, $2)',
      [`${fixture.emailPrefix}-1@example.test`, 'school_admin'],
    )
    assert.equal(loginLookup.rows[0]?.user_id, pendingId)
  } finally {
    await cleanFixture(fixture)
  }
})

test('concurrent approvals cannot exceed three approved School Admins', {
  skip: !connectionString,
}, async () => {
  const fixture = await createFixture()
  try {
    await addSchoolAdmin(fixture, 1, 'active')
    await addSchoolAdmin(fixture, 2, 'active')
    const pendingOne = await addSchoolAdmin(fixture, 3)
    const pendingTwo = await addSchoolAdmin(fixture, 4)

    const decisions = await Promise.all([pendingOne, pendingTwo].map((userId) =>
      pool!.query<{ outcome: string }>(
        'SELECT review_school_admin_application($1, $2, TRUE, NULL) AS outcome',
        [userId, fixture.platformAdminId],
      ),
    ))
    const outcomes = decisions.map((result) => result.rows[0].outcome).sort()
    assert.deepEqual(outcomes, ['approved', 'limit_reached'])

    const count = await pool!.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM users
       WHERE school_id = $1 AND role = 'school_admin' AND status = 'active'`,
      [fixture.schoolId],
    )
    assert.equal(count.rows[0].total, 3)
  } finally {
    await cleanFixture(fixture)
  }
})

test('approval requires an active school, while rejection remains available', {
  skip: !connectionString,
}, async () => {
  const fixture = await createFixture('suspended')
  try {
    const pendingId = await addSchoolAdmin(fixture, 1)
    const approval = await pool!.query<{ outcome: string }>(
      'SELECT review_school_admin_application($1, $2, TRUE, NULL) AS outcome',
      [pendingId, fixture.platformAdminId],
    )
    assert.equal(approval.rows[0].outcome, 'school_inactive')

    const rejection = await pool!.query<{ outcome: string }>(
      'SELECT review_school_admin_application($1, $2, FALSE, $3) AS outcome',
      [pendingId, fixture.platformAdminId, 'Unable to verify school authority.'],
    )
    assert.equal(rejection.rows[0].outcome, 'rejected')
  } finally {
    await cleanFixture(fixture)
  }
})


test('School Admin registration options expose active schools only and invalid submissions create no school', {
  skip: !connectionString,
}, async () => {
  process.env.DATABASE_URL = connectionString!
  const activeFixture = await createFixture('active')
  const suspendedFixture = await createFixture('suspended')
  let server: import('node:http').Server | undefined

  try {
    const { default: app } = await import('../src/app.js')
    server = app.listen(0)
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}`

    const optionsResponse = await fetch(`${baseUrl}/api/schools/registration-options`)
    assert.equal(optionsResponse.status, 200)
    const options = await optionsResponse.json() as { schools: Array<{ id: string }> }
    const schoolIds = options.schools.map((school) => school.id)
    assert.ok(schoolIds.includes(activeFixture.schoolId))
    assert.ok(!schoolIds.includes(suspendedFixture.schoolId))

    const before = await pool!.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM schools
       WHERE slug LIKE 'approval-test-%'`,
    )
    const registrationResponse = await fetch(`${baseUrl}/api/school-admins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schoolId: activeFixture.schoolId }),
    })
    assert.equal(registrationResponse.status, 400)

    const afterCount = await pool!.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM schools
       WHERE slug LIKE 'approval-test-%'`,
    )
    assert.equal(afterCount.rows[0].total, before.rows[0].total)
  } finally {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => error ? reject(error) : resolve())
      })
      const database = await import('../src/config/database.js')
      await Promise.all([database.pool.end(), database.platformPool?.end()])
    }
    await cleanFixture(activeFixture)
    await cleanFixture(suspendedFixture)
  }
})
