import assert from 'node:assert/strict'
import { generateKeyPairSync, randomInt, randomUUID, sign as signJwt } from 'node:crypto'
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
    `INSERT INTO schools (name, slug, school_code, registration_enabled, status)
     VALUES ($1, $2, $3, FALSE, $4)
     RETURNING id`,
    [`Approval Test ${suffix}`, `approval-test-${suffix}`, String(randomInt(100000, 1000000)), status],
  )
  const admin = await pool.query<{ id: string }>(
    `INSERT INTO platform_admins (username, email, password_hash, status)
     VALUES ($1, $2, 'test-only-hash', 'active')
     RETURNING id`,
    [`approval-test-${suffix}`, `${emailPrefix}@example.test`],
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
  status: 'pending_approval' | 'active' | 'locked' | 'deactivated' = 'pending_approval',
): Promise<string> {
  if (!pool) throw new Error('TEST_DATABASE_URL is required.')
  const email = `${fixture.emailPrefix}-${index}@example.test`
  const username = `approval-${fixture.emailPrefix.slice(-36)}-${index}`
  const result = await pool.query<{ id: string }>(
    `INSERT INTO users (
       school_id, first_name, last_name, username, email, phone_number,
       password_hash, role, status, password_changed_at, approved_at
     )
     VALUES ($1, 'Test', 'Administrator', $2, $3, '+2348000000000',
             NULL, 'school_admin', $4, NOW(),
             CASE WHEN $4::varchar = 'pending_approval' THEN NULL ELSE NOW() END)
     RETURNING id`,
    [fixture.schoolId, username, email, status],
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
    await addSchoolAdmin(fixture, 2, 'deactivated')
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
       WHERE school_id = $1 AND role = 'school_admin' AND approved_at IS NOT NULL`,
      [fixture.schoolId],
    )
    assert.equal(count.rows[0].total, 3)

    const school = await pool!.query<{ status: string }>(
      'SELECT status FROM schools WHERE id = $1',
      [fixture.schoolId],
    )
    assert.equal(school.rows[0].status, 'active')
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

    const rejectedAccount = await pool!.query<{ status: string; rejection_reason: string }>(
      'SELECT status, rejection_reason FROM users WHERE id = $1',
      [pendingId],
    )
    assert.equal(rejectedAccount.rows[0].status, 'rejected')
    assert.equal(rejectedAccount.rows[0].rejection_reason, 'Unable to verify school authority.')
  } finally {
    await cleanFixture(fixture)
  }
})


test('School Admin registration stores a pending application in PostgreSQL', {
  skip: !connectionString,
}, async () => {
  process.env.GOOGLE_CLIENT_ID = 'kidstech-test-client'
  process.env.DATABASE_URL = connectionString!
  let server: import('node:http').Server | undefined
  const originalFetch = globalThis.fetch
  const googleSubject = randomUUID()
  const registeredEmail = `database-admin-${googleSubject}@example.test`

  try {
    const { default: app } = await import('../src/app.js')
    server = app.listen(0)
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}`

    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const publicJwk = publicKey.export({ format: 'jwk' })
    const keyId = 'kidstech-database-test-signing-key'
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === 'https://www.googleapis.com/oauth2/v3/certs') {
        return new Response(JSON.stringify({
          keys: [{ ...publicJwk, kid: keyId, kty: 'RSA', alg: 'RS256', use: 'sig' }],
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=300' },
        })
      }
      return originalFetch(input, init)
    }) as typeof fetch

    const now = Math.floor(Date.now() / 1000)
    const encodedHeader = Buffer.from(JSON.stringify({ alg: 'RS256', kid: keyId, typ: 'JWT' })).toString('base64url')
    const encodedPayload = Buffer.from(JSON.stringify({
      iss: 'https://accounts.google.com',
      aud: process.env.GOOGLE_CLIENT_ID,
      exp: now + 300,
      iat: now,
      sub: googleSubject,
      email: registeredEmail,
      email_verified: true,
    })).toString('base64url')
    const unsignedCredential = `${encodedHeader}.${encodedPayload}`
    const signature = signJwt('RSA-SHA256', Buffer.from(unsignedCredential), privateKey).toString('base64url')
    const googleCredential = `${unsignedCredential}.${signature}`

    const registrationResponse = await fetch(`${baseUrl}/api/school-admins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        country: 'Nigeria',
        state: 'Lagos',
        city: 'Lagos',
        address: '1 Test Street',
        postalCode: '100001',
        website: '',
        firstName: 'Ada',
        middleName: 'Augusta',
        lastName: 'Lovelace',
        gender: 'Female',
        jobTitle: 'Principal',
        mobileNumber: '+2348000000000',
        alternateMobileNumber: '+2348000000002',
        googleCredential,
        agreeTerms: true,
      }),
    })
    assert.equal(registrationResponse.status, 201)

    const saved = await pool!.query<{
      google_email: string
      google_sub: string
      status: string
      assigned_school_id: string | null
      gender: string
      job_title: string
    }>(
      `SELECT google_email, google_sub, status, assigned_school_id, gender, job_title
       FROM school_admin_applications WHERE google_sub = $1`,
      [googleSubject],
    )
    assert.equal(saved.rowCount, 1)
    assert.equal(saved.rows[0].google_email, registeredEmail)
    assert.equal(saved.rows[0].status, 'pending_approval')
    assert.equal(saved.rows[0].assigned_school_id, null)
    assert.equal(saved.rows[0].gender, 'Female')
    assert.equal(saved.rows[0].job_title, 'Principal')
  } finally {
    globalThis.fetch = originalFetch
    await pool!.query('DELETE FROM school_admin_applications WHERE google_sub = $1', [googleSubject])
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => error ? reject(error) : resolve())
      })
    }
  }
})
