import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, randomInt, randomUUID, sign as signJwt } from 'node:crypto'
import { after, afterEach, test } from 'node:test'
import pg from 'pg'
import bcrypt from 'bcrypt'

const connectionString = process.env.TEST_DATABASE_URL
const pool = connectionString
  ? new pg.Pool({ connectionString, max: 5 })
  : null

const environmentKeys = ['DATABASE_URL', 'PLATFORM_DATABASE_URL', 'GOOGLE_CLIENT_ID'] as const
const originalEnvironment = new Map(environmentKeys.map((key) => [key, process.env[key]]))

afterEach(() => {
  for (const key of environmentKeys) {
    const value = originalEnvironment.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

async function assertStatus(response: Response, expected: number, action: string): Promise<void> {
  if (response.status === expected) return
  const body = await response.clone().text()
  assert.fail(`${action}: expected HTTP ${expected}, received ${response.status}. Response: ${body}`)
}

type Fixture = {
  schoolId: string
  platformAdminId: string
  emailPrefix: string
  ownsPlatformAdmin: boolean
}

async function createFixture(status = 'active', isSuperAdmin = true): Promise<Fixture> {
  if (!pool) throw new Error('TEST_DATABASE_URL is required.')
  const suffix = randomUUID()
  const emailPrefix = `approval-test-${suffix}`
  const school = await pool.query<{ id: string }>(
    `INSERT INTO schools (name, slug, school_code, registration_enabled, status)
     VALUES ($1, $2, $3, FALSE, $4)
     RETURNING id`,
    [`Approval Test ${suffix}`, `approval-test-${suffix}`, String(randomInt(100000, 1000000)), status],
  )

  let platformAdminId: string
  let ownsPlatformAdmin = false
  if (isSuperAdmin) {
    const existing = await pool.query<{ id: string; has_membership: boolean }>(
      `SELECT admin.id,
              EXISTS (
                SELECT 1
                FROM school_memberships AS membership
                JOIN roles AS role ON role.id = membership.role_id
                JOIN users AS account ON account.id = membership.user_id
                WHERE membership.user_id = admin.id
                  AND membership.school_id IS NULL
                  AND membership.status = 'active'
                  AND role.key = 'platform_admin'
                  AND account.role = 'platform_admin'
                  AND account.status = 'active'
              ) AS has_membership
       FROM platform_admins AS admin
       WHERE admin.is_super_admin = TRUE
       ORDER BY admin.created_at
       LIMIT 1`,
    )
    if (existing.rowCount) {
      if (!existing.rows[0].has_membership) {
        throw new Error('The existing Super Admin fixture lacks an active global Platform Admin membership.')
      }
      platformAdminId = existing.rows[0].id
    } else {
      const admin = await pool.query<{ id: string }>(
        `INSERT INTO platform_admins (username, email, password_hash, status, is_super_admin)
         VALUES ($1, $2, 'test-only-hash', 'active', TRUE)
         RETURNING id`,
        [`approval-test-${suffix}`, `${emailPrefix}@example.test`],
      )
      platformAdminId = admin.rows[0].id
      ownsPlatformAdmin = true
    }
  } else {
    const admin = await pool.query<{ id: string }>(
      `INSERT INTO platform_admins (username, email, password_hash, status, is_super_admin)
       VALUES ($1, $2, 'test-only-hash', 'active', FALSE)
       RETURNING id`,
      [`approval-test-${suffix}`, `${emailPrefix}@example.test`],
    )
    platformAdminId = admin.rows[0].id
    ownsPlatformAdmin = true
  }

  if (ownsPlatformAdmin) {
    await pool.query(
      `INSERT INTO users
         (id, school_id, first_name, last_name, username, email, role, status, full_name, is_active)
       VALUES ($1, NULL, 'Platform', 'Test', $2, $3, 'platform_admin', 'active', 'Platform Test', TRUE)`,
      [platformAdminId, `approval-test-${suffix}`, `${emailPrefix}@example.test`],
    )
    await pool.query(
      `INSERT INTO school_memberships (user_id, school_id, role_id, status)
       SELECT $1, NULL, role.id, 'active'
       FROM roles AS role WHERE role.key = 'platform_admin' AND role.school_id IS NULL`,
      [platformAdminId],
    )
  }

  return { schoolId: school.rows[0].id, platformAdminId, emailPrefix, ownsPlatformAdmin }
}

async function assignSchoolAdmin(fixture: Fixture, applicationId: string, schoolId: string, permissions: Record<string, boolean>) {
  if (!pool) throw new Error('TEST_DATABASE_URL is required.')
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      `SELECT set_config('app.current_user_id', $1, TRUE),
              set_config('app.current_school_id', '', TRUE),
              set_config('app.current_membership_id', '', TRUE)`,
      [fixture.platformAdminId],
    )
    const result = await client.query<{ assigned: boolean }>(
      'SELECT public.platform_assign_school_admin($1, $2, $3::jsonb) AS assigned',
      [applicationId, schoolId, JSON.stringify(permissions)],
    )
    if (result.rows[0]?.assigned === true) {
      const identity = await client.query<{ id: string }>(
        `SELECT account.id
           FROM public.users AS account
           JOIN public.school_admin_applications AS application
             ON application.assigned_school_id = account.school_id
            AND application.id = $1
          WHERE account.role = 'school_admin'
            AND account.school_id = $2
            AND (
              (application.auth_method = 'google' AND account.google_sub = application.google_sub)
              OR (application.auth_method = 'kids_tech' AND LOWER(account.username) = LOWER(application.username))
            )
          LIMIT 1`,
        [applicationId, schoolId],
      )
      if (identity.rowCount !== 1) throw new Error('Assigned School Admin account could not be resolved.')
      await client.query('SELECT app.sync_school_admin_membership($1, $2)', [identity.rows[0].id, schoolId])
    }
    await client.query('COMMIT')
    return result.rows[0].assigned
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

async function addUnassignedSchoolAdmin(fixture: Fixture, index: number) {
  if (!pool) throw new Error('TEST_DATABASE_URL is required.')
  const email = `${fixture.emailPrefix}-${index}@example.test`
  const googleSub = randomUUID()
  const mobileNumber = `+234${randomInt(7000000000, 9999999999)}`
  const application = await pool.query<{ id: string }>(
    `INSERT INTO school_admin_applications
      (country, state, city, first_name, middle_name, last_name, gender,
       job_title, mobile_number, google_email, google_sub, status)
     VALUES ('Nigeria', 'Lagos', 'Lagos', 'Test', 'Admin', 'User', 'Other',
             'Principal', $3, $1, $2, 'approved')
     RETURNING id`,
    [email, googleSub, mobileNumber],
  )
  const user = await pool.query<{ id: string }>(
    `INSERT INTO users
      (school_id, first_name, middle_name, last_name, username, email,
       password_hash, google_sub, role, status, approved_at)
     VALUES (NULL,
             'Test', 'Admin', 'User', $1, $2, NULL, $3,
             'school_admin', 'active', NOW())
     RETURNING id`,
    [`sa-test-${fixture.emailPrefix.slice(-18)}-${index}`, email, googleSub],
  )
  const membership = await pool.query<{ id: string }>(
    `INSERT INTO school_memberships (user_id, school_id, role_id, status)
     SELECT $1, NULL, role.id, 'active'
     FROM roles AS role
     WHERE role.key = 'school_admin' AND role.school_id IS NULL
     RETURNING id`,
    [user.rows[0].id],
  )
  assert.equal(
    membership.rowCount,
    1,
    'Unassigned School Admin fixture must have an active global School Admin membership.',
  )
  return { applicationId: application.rows[0].id, userId: user.rows[0].id, email, googleSub }
}

async function cleanFixture(fixture: Fixture) {
  if (!pool) return
  await pool.query(
    'DELETE FROM school_user_sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)',
    [`${fixture.emailPrefix}%`],
  )
  await pool.query(
    'DELETE FROM auth_sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)',
    [`${fixture.emailPrefix}%`],
  )
  await pool.query(
    'DELETE FROM user_permission_overrides WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)',
    [`${fixture.emailPrefix}%`],
  )
  await pool.query('DELETE FROM user_access_permissions WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)', [`${fixture.emailPrefix}%`])
  if (fixture.ownsPlatformAdmin) {
    await pool.query('DELETE FROM audit_logs WHERE actor_user_id = $1', [fixture.platformAdminId])
  }
  await pool.query(
    `DELETE FROM school_admin_identity_phone_keys AS phone_key
     USING school_admin_identity_registry AS identity
     WHERE phone_key.identity_id = identity.id
       AND identity.user_id IN (SELECT id FROM users WHERE email LIKE $1)`,
    [`${fixture.emailPrefix}%`],
  )
  await pool.query('DELETE FROM school_admin_identity_registry WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)', [`${fixture.emailPrefix}%`])
  await pool.query('DELETE FROM school_admin_applications WHERE google_email LIKE $1', [`${fixture.emailPrefix}%`])
  await pool.query(
    'DELETE FROM school_memberships WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)',
    [`${fixture.emailPrefix}%`],
  )
  if (fixture.ownsPlatformAdmin) {
    await pool.query('DELETE FROM platform_admin_sessions WHERE platform_admin_id = $1', [fixture.platformAdminId])
    await pool.query('DELETE FROM platform_admins WHERE id = $1', [fixture.platformAdminId])
    await pool.query('DELETE FROM users WHERE id = $1', [fixture.platformAdminId])
  }
  await pool.query('DELETE FROM users WHERE school_id = $1 OR email LIKE $2', [fixture.schoolId, `${fixture.emailPrefix}%`])
  await pool.query('DELETE FROM schools WHERE id = $1', [fixture.schoolId])
}

after(async () => {
  await pool?.end()
})

test('approved unassigned School Admin accounts can be found for Google sign-in', {
  skip: !connectionString,
}, async () => {
  const fixture = await createFixture()
  try {
    const account = await addUnassignedSchoolAdmin(fixture, 1)
    const lookup = await pool!.query<{ user_id: string; school_id: string | null; account_role: string }>(
      'SELECT user_id, school_id, account_role FROM find_staff_login_account($1, $2)',
      [account.email, 'school_admin'],
    )
    assert.equal(
      lookup.rowCount,
      1,
      `Login lookup should find the approved unassigned School Admin with an active global membership (email ${account.email}).`,
    )
    assert.equal(lookup.rows[0]?.user_id, account.userId)
    assert.equal(lookup.rows[0]?.school_id, null)
    assert.equal(lookup.rows[0]?.account_role, 'school_admin')
  } finally {
    await cleanFixture(fixture)
  }
})

test('Platform Admin assignment connects an approved account and revokes its old sessions', {
  skip: !connectionString,
}, async () => {
  const fixture = await createFixture()
  try {
    const account = await addUnassignedSchoolAdmin(fixture, 2)
    const tokenHash = randomUUID().replaceAll('-', '').padEnd(64, 'a').slice(0, 64)
    await pool!.query(
      `INSERT INTO school_user_sessions (school_id, user_id, token_hash, expires_at)
       VALUES (NULL, $1, $2, NOW() + INTERVAL '8 hours')`,
      [account.userId, tokenHash],
    )
    const permissions = {
      viewDashboard: true, viewStudents: true, registerStudents: false,
      editStudents: false, deleteStudents: false, resetStudentPasswords: false,
      viewTeachers: false, approveTeachers: false, rejectTeachers: false,
      manageClasses: false, manageExaminations: false, viewResults: false,
      manageSchoolSettings: false,
    }
    const assigned = await assignSchoolAdmin(fixture, account.applicationId, fixture.schoolId, permissions)
    assert.equal(assigned, true)

    const user = await pool!.query<{ school_id: string }>(
      'SELECT school_id FROM users WHERE id = $1',
      [account.userId],
    )
    assert.equal(user.rows[0].school_id, fixture.schoolId)

    const application = await pool!.query<{ assigned_school_id: string; permissions: Record<string, boolean> }>(
      'SELECT assigned_school_id, permissions FROM school_admin_applications WHERE id = $1',
      [account.applicationId],
    )
    assert.equal(application.rows[0].assigned_school_id, fixture.schoolId)
    assert.equal(application.rows[0].permissions.viewDashboard, true)

    const session = await pool!.query<{ revoked_at: Date | null }>(
      'SELECT revoked_at FROM school_user_sessions WHERE token_hash = $1',
      [tokenHash],
    )
    assert.ok(session.rows[0].revoked_at)
  } finally {
    await cleanFixture(fixture)
  }
})

test('an approved School Admin cannot be assigned to an inactive school', {
  skip: !connectionString,
}, async () => {
  const fixture = await createFixture('suspended')
  try {
    const account = await addUnassignedSchoolAdmin(fixture, 3)
    const permissions = { viewDashboard: true }
    const assigned = await assignSchoolAdmin(fixture, account.applicationId, fixture.schoolId, permissions)
    assert.equal(assigned, false)
    const application = await pool!.query<{ assigned_school_id: string | null }>(
      'SELECT assigned_school_id FROM school_admin_applications WHERE id = $1',
      [account.applicationId],
    )
    assert.equal(application.rows[0].assigned_school_id, null)
  } finally {
    await cleanFixture(fixture)
  }
})

test('School Admin access is restricted to the assigned school and granted permissions', {
  skip: !connectionString,
}, async () => {
  const firstFixture = await createFixture()
  const secondFixture = await createFixture('active', false)
  let server: ReturnType<import('express').Express['listen']> | undefined
  const token = randomBytes(32).toString('base64url')
  const tokenHash = createHash('sha256').update(token).digest('hex')

  try {
    const firstAdmin = await addUnassignedSchoolAdmin(firstFixture, 10)
    const secondAdmin = await addUnassignedSchoolAdmin(secondFixture, 11)
    const permissions = {
      viewDashboard: true, viewStudents: true, registerStudents: false,
      editStudents: false, deleteStudents: false, resetStudentPasswords: false,
      viewTeachers: false, approveTeachers: false, rejectTeachers: false,
      manageClasses: false, manageExaminations: false, viewResults: false,
      manageSchoolSettings: false,
    }
    const firstAssignment = await assignSchoolAdmin(firstFixture, firstAdmin.applicationId, firstFixture.schoolId, permissions)
    const secondAssignment = await assignSchoolAdmin(firstFixture, secondAdmin.applicationId, secondFixture.schoolId, permissions)
    assert.equal(firstAssignment, true)
    assert.equal(secondAssignment, true)

    const accessPermissions = {
      'dashboard.view': true,
      'students.view': true,
      'students.create': false,
      'students.edit': false,
      'students.delete': false,
      'students.reset_password': false,
      'teachers.view': false,
      'teachers.approve': false,
      'teachers.reject': false,
      'academics.view': false,
      'academics.manage_courses': false,
      'academics.manage_subjects': false,
      'academics.assign_students': false,
      'academics.assign_teachers': false,
      'exams.manage': false,
      'results.view': false,
      'settings.manage': false,
    }
    for (const [account, fixture] of [[firstAdmin, firstFixture], [secondAdmin, secondFixture]] as const) {
      await pool!.query(
        `INSERT INTO user_access_permissions (user_id, role, permissions, granted_by)
         VALUES ($1, 'school_admin', $2::jsonb, $3)`,
        [account.userId, JSON.stringify(accessPermissions), fixture.platformAdminId],
      )
    }

    const firstStudent = await pool!.query<{ id: string }>(
      `INSERT INTO users
        (school_id, first_name, last_name, username, email, password_hash, role, status)
       VALUES ($1, 'Ada', 'Local Student', $2, $3, NULL, 'student', 'active')
       RETURNING id`,
      [firstFixture.schoolId, `sa_local_student_${randomUUID()}`, `sa-local-${randomUUID()}@example.test`],
    )
    const secondStudent = await pool!.query<{ id: string }>(
      `INSERT INTO users
        (school_id, first_name, last_name, username, email, password_hash, role, status)
       VALUES ($1, 'Grace', 'Foreign Student', $2, $3, NULL, 'student', 'active')
       RETURNING id`,
      [secondFixture.schoolId, `sa_foreign_student_${randomUUID()}`, `sa-foreign-${randomUUID()}@example.test`],
    )

    for (const [studentId, schoolId] of [
      [firstStudent.rows[0].id, firstFixture.schoolId],
      [secondStudent.rows[0].id, secondFixture.schoolId],
    ]) {
      await pool!.query(
        `INSERT INTO school_memberships (user_id, school_id, role_id, status)
         SELECT $1, $2, role.id, 'active'
         FROM roles AS role
         WHERE role.key = 'student' AND role.school_id IS NULL`,
        [studentId, schoolId],
      )
    }

    const membership = await pool!.query<{ id: string }>(
      `SELECT membership.id
       FROM school_memberships AS membership
       JOIN roles AS role ON role.id = membership.role_id
       WHERE membership.user_id = $1
         AND membership.school_id = $2
         AND membership.status = 'active'
         AND role.key = 'school_admin'
       LIMIT 1`,
      [firstAdmin.userId, firstFixture.schoolId],
    )
    assert.equal(membership.rowCount, 1, 'Assigned School Admin must have an active canonical membership.')
    await pool!.query(
      `INSERT INTO auth_sessions (user_id, membership_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour')`,
      [firstAdmin.userId, membership.rows[0].id, tokenHash],
    )

    process.env.DATABASE_URL = process.env.TEST_APP_DATABASE_URL ?? connectionString!
    process.env.PLATFORM_DATABASE_URL = process.env.TEST_PLATFORM_DATABASE_URL ?? connectionString!
    const { default: app } = await import('../src/app.js')
    server = app.listen(0)
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const address = server!.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}`
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' }

    const ownStudentResponse = await fetch(
      `${baseUrl}/api/school-admin/students/${firstStudent.rows[0].id}`,
      { headers },
    )
    await assertStatus(ownStudentResponse, 200, 'School Admin reads a student in the assigned school')

    const otherSchoolStudentResponse = await fetch(
      `${baseUrl}/api/school-admin/students/${secondStudent.rows[0].id}`,
      { headers },
    )
    await assertStatus(otherSchoolStudentResponse, 404, 'School Admin cannot read a student in another school')

    await pool!.query(
      `DELETE FROM user_permission_overrides AS override
       USING permissions AS permission
       WHERE override.permission_id = permission.id
         AND override.user_id = $1
         AND override.school_id = $2
         AND permission.key = 'students.view'`,
      [firstAdmin.userId, firstFixture.schoolId],
    )
    await pool!.query(
      `INSERT INTO user_permission_overrides
         (user_id, school_id, permission_id, effect, reason, created_by)
       SELECT $1, $2, permission.id, 'deny', 'school-admin permission revocation test', $1
       FROM permissions AS permission
       WHERE permission.key = 'students.view'`,
      [firstAdmin.userId, firstFixture.schoolId],
    )
    const deniedPermissionResponse = await fetch(
      `${baseUrl}/api/school-admin/students/${firstStudent.rows[0].id}`,
      { headers },
    )
    await assertStatus(deniedPermissionResponse, 403, 'School Admin is denied after students.view is revoked')

    const platformApiResponse = await fetch(
      `${baseUrl}/api/platform/academic/schools/${secondFixture.schoolId}/courses`,
      { headers },
    )
    await assertStatus(platformApiResponse, 403, 'School Admin is denied Platform Admin API access')
  } finally {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => error ? reject(error) : resolve())
      })
    }
    await cleanFixture(firstFixture)
    await cleanFixture(secondFixture)
  }
})

test('School Admin registration stores a pending application in PostgreSQL', {
  skip: !connectionString,
}, async () => {
  process.env.GOOGLE_CLIENT_ID = 'kidstech-test-client'
  process.env.DATABASE_URL = process.env.TEST_APP_DATABASE_URL ?? connectionString!
  let server: ReturnType<import('express').Express['listen']> | undefined
  const originalFetch = globalThis.fetch
  const googleSubject = randomUUID()
  const registeredEmail = `database-admin-${googleSubject}@example.test`
  const registeredMobileNumber = `+234${randomInt(7000000000, 9999999999)}`
  const registeredAlternateMobileNumber = `+234${randomInt(7000000000, 9999999999)}`
  const registeredSchoolName = `st. mary's school ${googleSubject.slice(0, 8)}`

  try {
    const { default: app } = await import('../src/app.js')
    server = app.listen(0)
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const address = server!.address()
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
        schoolName: registeredSchoolName,
        contactEmail: registeredEmail,
        country: 'Nigeria',
        state: 'Lagos',
        city: 'Lagos',
        address: '1 Test Street',
        postalCode: '100001',
        website: '',
        firstName: 'ada',
        middleName: 'Augusta',
        lastName: 'lovelace',
        gender: 'Female',
        jobTitle: 'Principal',
        mobileNumber: registeredMobileNumber,
        alternateMobileNumber: registeredAlternateMobileNumber,
        authMethod: 'google',
        googleCredential,
        termsVersion: '2026-12-26',
        privacyVersion: '2026-12-26',
        acceptableUseVersion: '2026-12-26',
        agreeTerms: true,
      }),
    })
    assert.equal(registrationResponse.status, 201)

    const crossMethodDuplicate = await fetch(`${baseUrl}/api/school-admins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schoolName: `ST MARYS SCHOOL ${googleSubject.slice(0, 8)}`,
        contactEmail: `different-${googleSubject}@example.test`,
        country: 'nigeria',
        state: 'LAGOS',
        city: 'Lagos',
        address: '1 Test Street',
        postalCode: '100001',
        website: '',
        firstName: 'Grace',
        middleName: '',
        lastName: 'Hopper',
        gender: 'Female',
        jobTitle: 'Principal',
        mobileNumber: '+234 800 000 0099',
        alternateMobileNumber: '',
        authMethod: 'kids_tech',
        username: `duplicate-${googleSubject.slice(0, 12)}`,
        password: 'A-secure-test-password-123',
        confirmPassword: 'A-secure-test-password-123',
        termsVersion: '2026-12-26',
        privacyVersion: '2026-12-26',
        acceptableUseVersion: '2026-12-26',
        agreeTerms: true,
      }),
    })
    assert.equal(crossMethodDuplicate.status, 409)
    const duplicateResult = await crossMethodDuplicate.json() as { message?: string }
    assert.match(duplicateResult.message ?? '', /already registered.*Google/i)

    const crossEmailDuplicate = await fetch(`${baseUrl}/api/school-admins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schoolName: 'Different School',
        contactEmail: registeredEmail,
        country: 'Nigeria',
        state: 'Lagos',
        city: 'Ikeja',
        address: '99 Other Road',
        postalCode: '',
        website: '',
        firstName: 'Grace',
        middleName: '',
        lastName: 'Hopper',
        gender: 'Female',
        jobTitle: 'Principal',
        mobileNumber: '+2348000000098',
        alternateMobileNumber: '',
        authMethod: 'kids_tech',
        username: `email-duplicate-${googleSubject.slice(0, 10)}`,
        password: 'A-secure-test-password-123',
        confirmPassword: 'A-secure-test-password-123',
        termsVersion: '2026-12-26',
        privacyVersion: '2026-12-26',
        acceptableUseVersion: '2026-12-26',
        agreeTerms: true,
      }),
    })
    assert.equal(crossEmailDuplicate.status, 409)
    const emailDuplicateResult = await crossEmailDuplicate.json() as { message?: string }
    assert.match(emailDuplicateResult.message ?? '', /already registered.*Google/i)

    const crossPhoneDuplicate = await fetch(`${baseUrl}/api/school-admins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schoolName: 'Another Different School',
        contactEmail: `phone-${googleSubject}@example.test`,
        country: 'Nigeria',
        state: 'Ogun',
        city: 'Abeokuta',
        address: '20 Other Road',
        postalCode: '',
        website: '',
        firstName: 'Grace',
        middleName: '',
        lastName: 'Hopper',
        gender: 'Female',
        jobTitle: 'Principal',
        mobileNumber: registeredAlternateMobileNumber,
        alternateMobileNumber: '',
        authMethod: 'kids_tech',
        username: `phone-duplicate-${googleSubject.slice(0, 10)}`,
        password: 'A-secure-test-password-123',
        confirmPassword: 'A-secure-test-password-123',
        termsVersion: '2026-12-26',
        privacyVersion: '2026-12-26',
        acceptableUseVersion: '2026-12-26',
        agreeTerms: true,
      }),
    })
    assert.equal(crossPhoneDuplicate.status, 409)
    const phoneDuplicateResult = await crossPhoneDuplicate.json() as { message?: string }
    assert.match(phoneDuplicateResult.message ?? '', /already registered.*Google/i)

    const saved = await pool!.query<{
      google_email: string
      school_name: string
      first_name: string
      last_name: string
      google_sub: string
      auth_method: string
      status: string
      assigned_school_id: string | null
      gender: string
      job_title: string
    }>(
      `SELECT google_email, school_name, first_name, last_name, google_sub, auth_method, status, assigned_school_id, gender, job_title
       FROM school_admin_applications WHERE google_sub = $1`,
      [googleSubject],
    )
    assert.equal(saved.rowCount, 1)
    assert.equal(saved.rows[0].google_email, registeredEmail)
    const expectedSchoolName = `St. Mary's School ${googleSubject.slice(0, 1).toUpperCase()}${googleSubject.slice(1, 8)}`
    assert.equal(saved.rows[0].school_name, expectedSchoolName)
    assert.equal(saved.rows[0].first_name, 'Ada')
    assert.equal(saved.rows[0].last_name, 'Lovelace')
    assert.equal(saved.rows[0].auth_method, 'google')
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


test('School Admin Keystech registration stores only a password hash and the selected method', {
  skip: !connectionString,
}, async () => {
  process.env.DATABASE_URL = process.env.TEST_APP_DATABASE_URL ?? connectionString!
  let server: ReturnType<import('express').Express['listen']> | undefined
  const username = `keystech-admin-${randomUUID().slice(0, 12)}`
  const password = 'A-secure-test-password-123'

  try {
    const { default: app } = await import('../src/app.js')
    server = app.listen(0)
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const address = server!.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}`

    const response = await fetch(`${baseUrl}/api/school-admins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schoolName: `Keystech School ${username}`,
        contactEmail: `contact-${username}@example.test`,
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
        mobileNumber: `+234${randomInt(7000000000, 9999999999)}`,
        alternateMobileNumber: '',
        authMethod: 'kids_tech',
        username,
        password,
        confirmPassword: password,
        termsVersion: '2026-12-26',
        privacyVersion: '2026-12-26',
        acceptableUseVersion: '2026-12-26',
        agreeTerms: true,
      }),
    })
    assert.equal(response.status, 201)

    const saved = await pool!.query<{
      auth_method: string
      username: string
      password_hash: string
      google_email: string | null
      google_sub: string | null
    }>(
      `SELECT auth_method, username, password_hash, google_email, google_sub
       FROM school_admin_applications WHERE username = $1`,
      [username],
    )
    assert.equal(saved.rowCount, 1)
    assert.equal(saved.rows[0].auth_method, 'kids_tech')
    assert.equal(saved.rows[0].username, username)
    assert.notEqual(saved.rows[0].password_hash, password)
    assert.equal(await bcrypt.compare(password, saved.rows[0].password_hash), true)
    assert.equal(saved.rows[0].google_email, null)
    assert.equal(saved.rows[0].google_sub, null)
  } finally {
    await pool!.query('DELETE FROM school_admin_applications WHERE username = $1', [username])
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => error ? reject(error) : resolve())
      })
    }
  }
})


test('Keystech School Admin accounts authenticate with their registered username and password', {
  skip: !connectionString,
}, async () => {
  process.env.DATABASE_URL = process.env.TEST_APP_DATABASE_URL ?? connectionString!
  process.env.PLATFORM_DATABASE_URL = process.env.TEST_PLATFORM_DATABASE_URL ?? connectionString!
  const registryPrivilege = await pool!.query<{
    can_select_identity_columns: boolean
    has_broad_table_select: boolean
  }>(
    `SELECT
       has_column_privilege(
         'kidstech_platform',
         'public.school_admin_identity_registry',
         'application_id',
         'SELECT'
       )
       AND has_column_privilege(
         'kidstech_platform',
         'public.school_admin_identity_registry',
         'user_id',
         'SELECT'
       ) AS can_select_identity_columns,
       has_table_privilege(
         'kidstech_platform',
         'public.school_admin_identity_registry',
         'SELECT'
       ) AS has_broad_table_select`,
  )
  assert.equal(
    registryPrivilege.rows[0]?.can_select_identity_columns,
    true,
    'kidstech_platform must have the narrow application_id and user_id SELECT grants for School Admin login.',
  )
  assert.equal(
    registryPrivilege.rows[0]?.has_broad_table_select,
    false,
    'kidstech_platform must not have broad SELECT on school_admin_identity_registry.',
  )

  let server: ReturnType<import('express').Express['listen']> | undefined
  const username = `keystech-login-${randomUUID().slice(0, 12)}`
  const password = 'A-secure-login-password-123'
  const passwordHash = await bcrypt.hash(password, 4)
  const account = await pool!.query<{ id: string }>(
    `INSERT INTO users
      (school_id, first_name, last_name, username, email, password_hash,
       google_sub, auth_method, role, status, approved_at)
     VALUES (NULL, 'Test', 'Keystech Admin', $1, NULL, $2, NULL,
             'kids_tech', 'school_admin', 'active', NOW())
     RETURNING id`,
    [username, passwordHash],
  )
  await pool!.query(
    `INSERT INTO school_admin_identity_registry (user_id, auth_method, normalized_username)
     VALUES ($1, 'kids_tech', public.normalize_school_admin_identity($2))`,
    [account.rows[0].id, username],
  )
  await pool!.query(
    `INSERT INTO school_memberships (user_id, school_id, role_id, status)
     SELECT $1, NULL, role.id, 'active'
     FROM roles AS role WHERE role.key = 'school_admin' AND role.school_id IS NULL`,
    [account.rows[0].id],
  )

  try {
    const { default: app } = await import('../src/app.js')
    server = app.listen(0)
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const address = server!.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}`

    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'school_admin', identity: username, password }),
    })
    await assertStatus(response, 200, 'Keystech School Admin login')
    const result = await response.json() as { token?: string; user?: { id?: string; role?: string } }
    assert.equal(typeof result.token, 'string')
    assert.equal(result.user?.id, account.rows[0].id)
    assert.equal(result.user?.role, 'school_admin')
  } finally {
    await pool!.query('DELETE FROM school_user_sessions WHERE user_id = $1', [account.rows[0].id])
    await pool!.query('DELETE FROM auth_sessions WHERE user_id = $1', [account.rows[0].id])
    await pool!.query('DELETE FROM school_admin_identity_registry WHERE user_id = $1', [account.rows[0].id])
    await pool!.query('DELETE FROM school_memberships WHERE user_id = $1', [account.rows[0].id])
    await pool!.query('DELETE FROM users WHERE id = $1', [account.rows[0].id])
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => error ? reject(error) : resolve())
      })
    }
  }
})


test('Keystech School Admin applications can be assigned to an active school', {
  skip: !connectionString,
}, async () => {
  const fixture = await createFixture()
  const username = `keystech-assign-${randomUUID().slice(0, 12)}`
  const mobileNumber = `+234${randomInt(7000000000, 9999999999)}`
  const passwordHash = await bcrypt.hash('Assignment-test-password-123', 4)
  let applicationId: string | null = null
  let userId: string | null = null

  try {
    const application = await pool!.query<{ id: string }>(
      `INSERT INTO school_admin_applications
        (country, state, city, first_name, middle_name, last_name, gender,
         job_title, mobile_number, auth_method, username, password_hash, status)
       VALUES ('Nigeria', 'Lagos', 'Lagos', 'Test', '', 'Admin', 'Other',
               'Principal', $3, 'kids_tech', $1, $2, 'approved')
       RETURNING id`,
      [username, passwordHash, mobileNumber],
    )
    applicationId = application.rows[0].id

    const user = await pool!.query<{ id: string }>(
      `INSERT INTO users
        (school_id, first_name, last_name, username, email, password_hash,
         google_sub, auth_method, role, status, approved_at)
       VALUES (NULL, 'Test', 'Admin', $1, NULL, $2, NULL,
               'kids_tech', 'school_admin', 'active', NOW())
       RETURNING id`,
      [username, passwordHash],
    )
    userId = user.rows[0].id

    const permissions = {
      viewDashboard: true, viewStudents: false, registerStudents: false,
      editStudents: false, deleteStudents: false, resetStudentPasswords: false,
      viewTeachers: false, approveTeachers: false, rejectTeachers: false,
      manageClasses: false, manageCourses: false, manageSubjects: false,
      assignStudentsToClasses: false, manageTeacherSubjects: false,
      manageExaminations: false, viewResults: false, manageSchoolSettings: false,
    }
    const assigned = await assignSchoolAdmin(
      { ...fixture, platformAdminId: fixture.platformAdminId },
      applicationId,
      fixture.schoolId,
      permissions,
    )
    assert.equal(assigned, true)

    const savedUser = await pool!.query<{ school_id: string }>(
      'SELECT school_id FROM users WHERE id = $1',
      [userId],
    )
    assert.equal(savedUser.rows[0].school_id, fixture.schoolId)
  } finally {
    if (userId) {
      await pool!.query('DELETE FROM school_user_sessions WHERE user_id = $1', [userId])
      await pool!.query('DELETE FROM auth_sessions WHERE user_id = $1', [userId])
      await pool!.query('DELETE FROM user_permission_overrides WHERE user_id = $1', [userId])
      await pool!.query('DELETE FROM user_access_permissions WHERE user_id = $1', [userId])
      await pool!.query(
        `DELETE FROM school_admin_identity_phone_keys AS phone_key
         USING school_admin_identity_registry AS identity
         WHERE phone_key.identity_id = identity.id AND identity.user_id = $1`,
        [userId],
      )
      await pool!.query('DELETE FROM school_admin_identity_registry WHERE user_id = $1', [userId])
      await pool!.query('DELETE FROM school_memberships WHERE user_id = $1', [userId])
      await pool!.query('DELETE FROM users WHERE id = $1', [userId])
    }
    if (applicationId) {
      await pool!.query('DELETE FROM school_admin_applications WHERE id = $1', [applicationId])
    }
    await cleanFixture(fixture)
  }
})


test('Google School Admin accounts cannot authenticate with Keystech credentials', {
  skip: !connectionString,
}, async () => {
  process.env.DATABASE_URL = process.env.TEST_APP_DATABASE_URL ?? connectionString!
  process.env.PLATFORM_DATABASE_URL = process.env.TEST_PLATFORM_DATABASE_URL ?? connectionString!
  let server: ReturnType<import('express').Express['listen']> | undefined
  const email = `google-method-${randomUUID()}@example.test`
  const account = await pool!.query<{ id: string }>(
    `INSERT INTO users
      (school_id, first_name, last_name, username, email, password_hash,
       google_sub, auth_method, role, status, approved_at)
     VALUES (NULL, 'Google', 'Admin', $1, $2, NULL, $3,
             'google', 'school_admin', 'active', NOW())
     RETURNING id`,
    [`google-admin-${randomUUID().slice(0, 12)}`, email, randomUUID()],
  )
  await pool!.query(
    `INSERT INTO school_admin_identity_registry
       (user_id, auth_method, normalized_email, normalized_username, google_sub)
     SELECT $1, 'google', public.normalize_school_admin_identity($2),
            public.normalize_school_admin_identity(username), google_sub
     FROM users WHERE id = $1`,
    [account.rows[0].id, email],
  )
  await pool!.query(
    `INSERT INTO school_memberships (user_id, school_id, role_id, status)
     SELECT $1, NULL, role.id, 'active'
     FROM roles AS role WHERE role.key = 'school_admin' AND role.school_id IS NULL`,
    [account.rows[0].id],
  )

  try {
    const { default: app } = await import('../src/app.js')
    server = app.listen(0)
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const address = server!.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}`

    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'school_admin', identity: email, password: 'Some-password-123' }),
    })
    assert.equal(response.status, 401)
    const result = await response.json() as { message?: string }
    assert.match(result.message ?? '', /registered with Google/i)
  } finally {
    await pool!.query('DELETE FROM school_user_sessions WHERE user_id = $1', [account.rows[0].id])
    await pool!.query('DELETE FROM auth_sessions WHERE user_id = $1', [account.rows[0].id])
    await pool!.query('DELETE FROM school_admin_identity_registry WHERE user_id = $1', [account.rows[0].id])
    await pool!.query('DELETE FROM school_memberships WHERE user_id = $1', [account.rows[0].id])
    await pool!.query('DELETE FROM users WHERE id = $1', [account.rows[0].id])
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => error ? reject(error) : resolve())
      })
    }
  }
})
