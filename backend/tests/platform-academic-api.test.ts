import assert from 'node:assert/strict'
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import pg from 'pg'

const connectionString = process.env.TEST_DATABASE_URL
const pool = connectionString ? new pg.Pool({ connectionString, max: 5 }) : null

async function assertStatus(response: Response, expected: number, action: string): Promise<void> {
  if (response.status === expected) return
  const body = await response.clone().text()
  assert.fail(`${action}: expected HTTP ${expected}, received ${response.status}. Response: ${body}`)
}

after(async () => { await pool?.end() })

test('Platform Admin academic API uses global catalogue and school-scoped assignments', {
  skip: !connectionString || !process.env.TEST_APP_DATABASE_URL || !process.env.TEST_PLATFORM_DATABASE_URL,
}, async () => {
  const suffix = randomUUID()
  const schoolIds: string[] = []
  let adminId: string | undefined
  let courseId: string | undefined
  let createdCourseId: string | undefined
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
      `INSERT INTO users
         (id, school_id, first_name, last_name, username, email, role, status, full_name, is_active)
       VALUES ($1, NULL, 'Platform', 'Test', $2, $3, 'platform_admin', 'active', 'Platform Test', TRUE)`,
      [adminId, `academic-api-${suffix}`, `academic-api-${suffix}@example.test`],
    )
    const membership = await pool!.query<{ id: string }>(
      `INSERT INTO school_memberships (user_id, school_id, role_id, status)
       SELECT $1, NULL, role.id, 'active'
       FROM roles AS role
       WHERE role.key = 'platform_admin' AND role.school_id IS NULL
       RETURNING id`,
      [adminId],
    )
    assert.equal(membership.rowCount, 1)
    await pool!.query(
      `INSERT INTO auth_sessions (user_id, membership_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour')`,
      [adminId, membership.rows[0].id, tokenHash],
    )

    const grants = [
      { key: 'platform.school.access', schoolId: schoolIds[0] },
      { key: 'platform.school.academic.manage', schoolId: schoolIds[0] },
      { key: 'platform.school.access', schoolId: schoolIds[1] },
      { key: 'platform.catalogue.manage', schoolId: null },
    ]
    for (const grant of grants) {
      const granted: { rowCount: number | null } = await pool!.query(
        `INSERT INTO user_permission_overrides (user_id, school_id, permission_id, effect, reason, created_by)
         SELECT $1, $2, permission.id, 'allow', 'test fixture', $1
         FROM permissions AS permission WHERE permission.key = $3
         ON CONFLICT DO NOTHING`,
        [adminId, grant.schoolId, grant.key],
      )
      const existingGrant: { rows: { effect: string }[] } = await pool!.query<{ effect: string }>(
        `SELECT override.effect
           FROM user_permission_overrides AS override
           JOIN permissions AS permission ON permission.id = override.permission_id
          WHERE override.user_id = $1
            AND override.school_id IS NOT DISTINCT FROM $2::uuid
            AND permission.key = $3`,
        [adminId, grant.schoolId, grant.key],
      )
      assert.equal(
        existingGrant.rows[0]?.effect,
        'allow',
        `Test fixture could not establish required permission: ${grant.key} (inserted ${granted.rowCount} row(s))`,
      )
    }

    const classes = await Promise.all(schoolIds.map((schoolId, index) => pool!.query<{ id: string }>(
      'INSERT INTO classes (school_id, name) VALUES ($1, $2) RETURNING id',
      [schoolId, `Academic API Class ${suffix} ${index}`],
    )))

    const course = await pool!.query<{ id: string; code: string }>(
      'INSERT INTO courses (code, name, description, status) VALUES ($1, $2, $3, \'active\') RETURNING id, code',
      [`TST-${suffix.slice(0, 8).toUpperCase()}`, `Academic API Course ${suffix}`, 'Global catalogue test course.'],
    )
    courseId = course.rows[0].id

    // Verify the exact global permission through the restricted platform role
    // before exercising the HTTP route. This distinguishes a fixture/context
    // defect from a route or SECURITY DEFINER write failure.
    const platformClient = new pg.Client({
      connectionString: process.env.TEST_PLATFORM_DATABASE_URL!,
      connectionTimeoutMillis: 5000,
    })
    await platformClient.connect()
    try {
      await platformClient.query('BEGIN')
      await platformClient.query(
        `SELECT set_config('app.current_user_id', $1, TRUE),
                set_config('app.current_school_id', '', TRUE),
                set_config('app.current_membership_id', $2, TRUE)`,
        [adminId, membership.rows[0].id],
      )
      const cataloguePermission = await platformClient.query<{ allowed: boolean }>(
        "SELECT app.has_platform_permission('platform.catalogue.manage') AS allowed",
      )
      assert.equal(cataloguePermission.rows[0]?.allowed, true,
        'Platform role must resolve the explicit global catalogue permission in its authenticated transaction.')
      await platformClient.query('ROLLBACK')
    } finally {
      await platformClient.end()
    }

    process.env.DATABASE_URL = process.env.TEST_APP_DATABASE_URL!
    process.env.PLATFORM_DATABASE_URL = process.env.TEST_PLATFORM_DATABASE_URL!
    const { withPlatformAdminTransaction } = await import('../src/config/database.js')
    const canManageCatalogue = await withPlatformAdminTransaction(adminId!, async (client) => {
      const permission = await client.query<{ allowed: boolean }>(
        "SELECT app.has_platform_permission('platform.catalogue.manage') AS allowed",
      )
      return permission.rows[0]?.allowed === true
    })
    assert.equal(
      canManageCatalogue,
      true,
      'Platform API fixture must have effective platform.catalogue.manage permission on the runtime connection.',
    )

    const { default: app } = await import('../src/app.js')
    server = app.listen(0)
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}`
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' }

    const unauthorized = await fetch(`${baseUrl}/api/platform/academic/schools/${schoolIds[0]}/courses`)
    await assertStatus(unauthorized, 401, 'unauthenticated Platform Admin course listing')

    const coursesResponse = await fetch(`${baseUrl}/api/platform/academic/schools/${schoolIds[0]}/courses`, { headers })
    await assertStatus(coursesResponse, 200, 'authorized Platform Admin course listing')
    const coursesBody = await coursesResponse.json() as { courses: { id: string; courseCode: string }[] }
    assert.ok(coursesBody.courses.some((item) => item.id === courseId && item.courseCode === course.rows[0].code))

    const catalogueResponse = await fetch(`${baseUrl}/api/platform/academic/schools/${schoolIds[1]}/courses`, {
      method: 'POST', headers,
      body: JSON.stringify({ name: `Global Catalogue Course ${suffix}`, description: 'Shared catalogue entry.' }),
    })
    await assertStatus(catalogueResponse, 201, 'Platform Admin creates a global catalogue course')
    const catalogueBody = await catalogueResponse.json() as { course: { id: string; courseCode: string; name: string } }
    assert.equal(catalogueBody.course.name, `Global Catalogue Course ${suffix}`)
    assert.match(catalogueBody.course.courseCode, /^COURSE-[A-F0-9]{32}$/)
    createdCourseId = catalogueBody.course.id

    const assignmentResponse = await fetch(`${baseUrl}/api/platform/academic/assignments`, {
      method: 'POST', headers,
      body: JSON.stringify({ schoolId: schoolIds[0], courseId, classId: classes[0].rows[0].id }),
    })
    await assertStatus(assignmentResponse, 201, 'Platform Admin assigns a course to a school class')

    const duplicateResponse = await fetch(`${baseUrl}/api/platform/academic/assignments`, {
      method: 'POST', headers,
      body: JSON.stringify({ schoolId: schoolIds[0], courseId, classId: classes[0].rows[0].id }),
    })
    await assertStatus(duplicateResponse, 409, 'duplicate Platform Admin course assignment')

    const schoolAccessWithoutAcademicPermission = await fetch(`${baseUrl}/api/platform/academic/assignments`, {
      method: 'POST', headers,
      body: JSON.stringify({ schoolId: schoolIds[1], courseId, classId: classes[1].rows[0].id }),
    })
    await assertStatus(schoolAccessWithoutAcademicPermission, 403, 'Platform Admin assignment without school academic permission')
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()))
    if (adminId) {
      await pool!.query('DELETE FROM audit_logs WHERE actor_user_id = $1', [adminId])
      await pool!.query('DELETE FROM user_permission_overrides WHERE user_id = $1', [adminId])
      await pool!.query('DELETE FROM auth_sessions WHERE user_id = $1', [adminId])
      await pool!.query('DELETE FROM school_memberships WHERE user_id = $1', [adminId])
    }
    if (schoolIds.length) {
      await pool!.query('DELETE FROM class_courses WHERE school_id = ANY($1::uuid[])', [schoolIds])
      await pool!.query('DELETE FROM classes WHERE school_id = ANY($1::uuid[])', [schoolIds])
    }
    if (courseId || createdCourseId) {
      await pool!.query('DELETE FROM courses WHERE id = ANY($1::uuid[])', [[courseId, createdCourseId].filter(Boolean)])
    }
    if (adminId) {
      await pool!.query('DELETE FROM users WHERE id = $1', [adminId])
      await pool!.query('DELETE FROM platform_admins WHERE id = $1', [adminId])
    }
    if (schoolIds.length) await pool!.query('DELETE FROM schools WHERE id = ANY($1::uuid[])', [schoolIds])
  }
})
