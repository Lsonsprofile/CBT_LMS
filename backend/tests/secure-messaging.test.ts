import assert from 'node:assert/strict'
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import dotenv from 'dotenv'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const envFilePath = fileURLToPath(new URL('../.env', import.meta.url))
const envFileValues = existsSync(envFilePath)
  ? dotenv.parse(readFileSync(envFilePath))
  : {}
const testDatabaseVariables = [
  'TEST_DATABASE_URL',
  'TEST_APP_DATABASE_URL',
  'TEST_PLATFORM_DATABASE_URL',
] as const

for (const name of testDatabaseVariables) {
  const processValue = process.env[name]
  const fileValue = envFileValues[name]
  if (processValue && fileValue && processValue !== fileValue) {
    throw new Error(`${name} conflicts between the process environment and backend .env.`)
  }
  if (!processValue && fileValue) {
    process.env[name] = fileValue
  }
}

function assertIsolatedTestUrl(name: string, value: string | undefined): void {
  if (!value) return

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} is not a valid PostgreSQL URL.`)
  }

  if (
    (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') ||
    url.hostname !== '127.0.0.1' ||
    url.port !== '5433' ||
    url.pathname !== '/kidstech_v2_test'
  ) {
    throw new Error(`${name} must target the isolated test database at 127.0.0.1:5433.`)
  }
}

const connectionString = process.env.TEST_DATABASE_URL
const appConnectionString = process.env.TEST_APP_DATABASE_URL
const platformConnectionString = process.env.TEST_PLATFORM_DATABASE_URL

for (const [name, value] of [
  ['TEST_DATABASE_URL', connectionString],
  ['TEST_APP_DATABASE_URL', appConnectionString],
  ['TEST_PLATFORM_DATABASE_URL', platformConnectionString],
] as const) {
  assertIsolatedTestUrl(name, value)
}

const pool = connectionString ? new pg.Pool({ connectionString, max: 8 }) : null
const appPool = appConnectionString ? new pg.Pool({ connectionString: appConnectionString, max: 2 }) : null
const platformPool = platformConnectionString ? new pg.Pool({ connectionString: platformConnectionString, max: 2 }) : null

async function assertDatabaseIdentity(
  connectionPool: pg.Pool,
  variableName: string,
  expectedRole: string,
  restricted: boolean,
): Promise<void> {
  const result = await connectionPool.query<{
    database_name: string
    role_name: string
    is_superuser: boolean
    bypass_rls: boolean
  }>(
    `SELECT current_database() AS database_name,
            current_user AS role_name,
            role.rolsuper AS is_superuser,
            role.rolbypassrls AS bypass_rls
       FROM pg_catalog.pg_roles AS role
      WHERE role.rolname = current_user`,
  )
  const identity = result.rows[0]
  if (
    !identity ||
    identity.database_name !== 'kidstech_v2_test' ||
    identity.role_name !== expectedRole ||
    (restricted && (identity.is_superuser || identity.bypass_rls))
  ) {
    throw new Error(`${variableName} did not connect with the expected isolated database role.`)
  }
}

async function assertStatus(response: Response, expected: number, action: string): Promise<void> {
  if (response.status === expected) return
  const body = await response.clone().text()
  assert.fail(`${action}: expected HTTP ${expected}, received ${response.status}. Response: ${body}`)
}

after(async () => {
  await Promise.all([platformPool?.end(), appPool?.end(), pool?.end()])
})

test('secure messaging enforces authenticated participants, school isolation, and role-aware sessions', {
  skip: !connectionString || !process.env.TEST_APP_DATABASE_URL || !process.env.TEST_PLATFORM_DATABASE_URL,
}, async () => {
  const suffix = randomUUID()
  const tokens = {
    student: randomBytes(32).toString('base64url'),
    schoolAdmin: randomBytes(32).toString('base64url'),
    outsider: randomBytes(32).toString('base64url'),
    teacher: randomBytes(32).toString('base64url'),
    platformAdmin: randomBytes(32).toString('base64url'),
    otherSchoolStudent: randomBytes(32).toString('base64url'),
  }
  const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex')
  let schoolId: string | undefined
  let otherSchoolId: string | undefined
  let studentId: string | undefined
  let schoolAdminId: string | undefined
  let outsiderId: string | undefined
  let teacherId: string | undefined
  let otherSchoolStudentId: string | undefined
  let platformAdminId: string | undefined
  let server: import('node:http').Server | undefined

  try {
    await assertDatabaseIdentity(pool!, 'TEST_DATABASE_URL', 'postgres', false)
    await assertDatabaseIdentity(appPool!, 'TEST_APP_DATABASE_URL', 'kidstech_app', true)
    await assertDatabaseIdentity(platformPool!, 'TEST_PLATFORM_DATABASE_URL', 'kidstech_platform', true)

    const school = await pool!.query<{ id: string }>(
      `INSERT INTO schools (name, slug, school_code, registration_enabled, status)
       VALUES ($1, $2, $3, FALSE, 'active') RETURNING id`,
      [`Messaging School ${suffix}`, `messaging-${suffix}`, String(randomInt(100000, 1000000))],
    )
    schoolId = school.rows[0].id

    const otherSchool = await pool!.query<{ id: string }>(
      `INSERT INTO schools (name, slug, school_code, registration_enabled, status)
       VALUES ($1, $2, $3, FALSE, 'active') RETURNING id`,
      [`Other Messaging School ${suffix}`, `other-messaging-${suffix}`, String(randomInt(100000, 1000000))],
    )
    otherSchoolId = otherSchool.rows[0].id

    const createSchoolUser = async (role: 'student' | 'school_admin' | 'teacher', label: string, tenantId: string) => {
      const result = await pool!.query<{ id: string }>(
        `INSERT INTO users (school_id, first_name, last_name, username, email, role, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'active') RETURNING id`,
        [tenantId, label, 'Messaging Test', `msg_${label.toLowerCase()}_${suffix}`, `msg_${label.toLowerCase()}_${suffix}@example.test`, role],
      )
      const userId = result.rows[0].id
      await pool!.query(
        `INSERT INTO school_memberships (user_id, school_id, role_id, status)
         SELECT $1, $2, role.id, 'active'
         FROM roles AS role WHERE role.key = $3 AND role.school_id IS NULL`,
        [userId, tenantId, role],
      )
      return userId
    }

    studentId = await createSchoolUser('student', 'Student', schoolId)
    schoolAdminId = await createSchoolUser('school_admin', 'SchoolAdmin', schoolId)
    outsiderId = await createSchoolUser('student', 'Outsider', schoolId)
    teacherId = await createSchoolUser('teacher', 'Teacher', schoolId)
    otherSchoolStudentId = await createSchoolUser('student', 'OtherStudent', otherSchoolId)

    await pool!.query(
      `INSERT INTO school_user_sessions (school_id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour'),
              ($1, $4, $5, NOW() + INTERVAL '1 hour'),
              ($1, $6, $7, NOW() + INTERVAL '1 hour')`,
      [schoolId, studentId, tokenHash(tokens.student), schoolAdminId, tokenHash(tokens.schoolAdmin), outsiderId, tokenHash(tokens.outsider)],
    )
    await pool!.query(
      `INSERT INTO school_user_sessions (school_id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour')`,
      [otherSchoolId, otherSchoolStudentId, tokenHash(tokens.otherSchoolStudent)],
    )

    const legacyLookup = await appPool!.query<{
      session_id: string
      school_id: string
      user_id: string
    }>(
      `SELECT session_id, school_id, user_id
       FROM app.resolve_legacy_school_user_session($1)`,
      [tokenHash(tokens.student)],
    )
    assert.equal(legacyLookup.rowCount, 1)
    assert.equal(legacyLookup.rows[0].user_id, studentId)
    assert.equal(legacyLookup.rows[0].school_id, schoolId)

    const unknownLegacyLookup = await appPool!.query(
      `SELECT * FROM app.resolve_legacy_school_user_session($1)`,
      [tokenHash('unknown-legacy-session-token')],
    )
    assert.equal(unknownLegacyLookup.rowCount, 0)

    const lookupPrivileges = await appPool!.query<{
      can_use_scoped_lookup: boolean
      can_use_legacy_compatibility_lookup: boolean
    }>(
      `SELECT
         has_function_privilege(
           current_user,
           'app.resolve_legacy_school_user_session(text)',
           'EXECUTE'
         ) AS can_use_scoped_lookup,
         has_function_privilege(
           current_user,
           'public.find_school_user_session(text)',
           'EXECUTE'
         ) AS can_use_legacy_compatibility_lookup`,
    )
    assert.equal(lookupPrivileges.rows[0].can_use_scoped_lookup, true)
    assert.equal(lookupPrivileges.rows[0].can_use_legacy_compatibility_lookup, false)
    await pool!.query(
      `INSERT INTO teacher_sessions (teacher_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour')`,
      [teacherId, tokenHash(tokens.teacher)],
    )
    const platformAdmin = await pool!.query<{ id: string }>(
      `INSERT INTO platform_admins (username, email, password_hash, status)
       VALUES ($1, $2, 'test-password-hash', 'active') RETURNING id`,
      [`msg_platform_${suffix}`, `msg_platform_${suffix}@example.test`],
    )
    platformAdminId = platformAdmin.rows[0].id
    await pool!.query(
      `INSERT INTO users
         (id, school_id, first_name, last_name, username, email, role, status, full_name, is_active)
       VALUES ($1, NULL, 'Platform', 'Messaging', $2, $3, 'platform_admin', 'active', 'Platform Messaging', TRUE)`,
      [platformAdminId, `msg_platform_${suffix}`, `msg_platform_${suffix}@example.test`],
    )
    await pool!.query(
      `INSERT INTO school_memberships (user_id, school_id, role_id, status)
       SELECT $1, NULL, role.id, 'active'
       FROM roles AS role WHERE role.key = 'platform_admin' AND role.school_id IS NULL`,
      [platformAdminId],
    )
    await pool!.query(
      `INSERT INTO user_permission_overrides (user_id, school_id, permission_id, effect, reason, created_by)
       SELECT $1, $2, permission.id, 'allow', 'messaging test fixture', $1
       FROM permissions AS permission WHERE permission.key = 'platform.school.access'`,
      [platformAdminId, schoolId],
    )
    await pool!.query(
      `INSERT INTO platform_admin_sessions (platform_admin_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour')`,
      [platformAdminId, tokenHash(tokens.platformAdmin)],
    )

    const messagingPermissions = {
      'messages.view': true,
      'messages.send': true,
      'messages.manage': true,
    }
    for (const [userId, role] of [
      [studentId, 'student'],
      [schoolAdminId, 'school_admin'],
      [outsiderId, 'student'],
      [teacherId, 'teacher'],
      [otherSchoolStudentId, 'student'],
    ] as const) {
      await pool!.query(
        `INSERT INTO user_access_permissions (user_id, role, permissions, granted_by)
         VALUES ($1, $2, $3::jsonb, $4)`,
        [userId, role, JSON.stringify(messagingPermissions), platformAdminId],
      )
    }

    // RLS uses canonical permission overrides, not the legacy JSON permission cache.
    for (const [userId, tenantId] of [
      [studentId, schoolId],
      [schoolAdminId, schoolId],
      [outsiderId, schoolId],
      [teacherId, schoolId],
      [otherSchoolStudentId, otherSchoolId],
    ] as const) {
      const grants: { rowCount: number | null } = await pool!.query(
        `INSERT INTO user_permission_overrides
           (user_id, school_id, permission_id, effect, reason, created_by)
         SELECT $1, $2, permission.id, 'allow', 'messaging test fixture', $3
         FROM permissions AS permission
         WHERE permission.key = ANY($4::text[])
         ON CONFLICT (user_id, school_id, permission_id)
         WHERE school_id IS NOT NULL
         DO UPDATE SET
           effect = EXCLUDED.effect,
           reason = EXCLUDED.reason,
           created_by = EXCLUDED.created_by`,
        [userId, tenantId, platformAdminId, Object.keys(messagingPermissions)],
      )
      assert.equal(grants.rowCount, 3, 'canonical messaging permissions must exist for the test fixture')
    }

    // Resolve the canonical membership used by the app-role transaction probe.
    const studentMembership = await pool!.query<{ id: string }>(
      `SELECT id FROM school_memberships
       WHERE user_id = $1 AND school_id = $2 AND status = 'active'`,
      [studentId, schoolId],
    )
    assert.equal(studentMembership.rowCount, 1, 'student must have exactly one active canonical membership')

    process.env.DATABASE_URL = appConnectionString!
    process.env.PLATFORM_DATABASE_URL = platformConnectionString!
    const { withMembershipTransaction } = await import('../src/config/database.js')
    const rollbackProbe = new Error('rollback after messaging creation preflight')
    let probeStage = 'membership context'
    try {
      await withMembershipTransaction(studentId!, studentMembership.rows[0].id, async (client, context) => {
        assert.equal(context.schoolId, schoolId, 'messaging transaction must select the student school')
        assert.equal(context.role, 'student', 'messaging transaction must resolve the student role')

        probeStage = 'recipient lookup'
        const recipients = await client.query<{ id: string; role: string }>(
          `SELECT id, role
             FROM public.users
            WHERE school_id = $1 AND id = ANY($2::UUID[]) AND status = 'active'
              AND role IN ('student', 'teacher', 'school_admin')
            ORDER BY id`,
          [schoolId, [schoolAdminId]],
        )
        assert.equal(recipients.rowCount, 1, 'recipient lookup must return the active School Admin')

        let conversationId = ''
        probeStage = 'conversation INSERT'

        await client.query(
          `INSERT INTO public.conversations
             (school_id, conversation_type, title, created_by_type, created_by_id)
           VALUES ($1, 'direct', NULL, 'student', $2)`,
          [schoolId, studentId],
        )
        const createdConversation = await client.query<{ id: string }>(
          `SELECT id
             FROM public.conversations
            WHERE school_id = $1
              AND created_by_type = 'student'
              AND created_by_id = $2
              AND xmin = pg_current_xact_id()::xid
            ORDER BY id DESC
            LIMIT 1`,
          [schoolId, studentId],
        )
        assert.equal(createdConversation.rowCount, 1, 'the inserted conversation must be visible to its creator')
        conversationId = createdConversation.rows[0].id

        const participants = [
          { id: studentId!, type: 'student' },
          ...recipients.rows.map((recipient) => ({ id: recipient.id, type: recipient.role })),
        ]
        for (const participant of participants) {
          probeStage = `conversation participant INSERT (${participant.type})`
          await client.query(
            `INSERT INTO public.conversation_participants
               (conversation_id, school_id, participant_type, participant_id, school_user_id, platform_admin_id)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              conversationId,
              schoolId,
              participant.type,
              participant.id,
              participant.type === 'platform_admin' ? null : participant.id,
              participant.type === 'platform_admin' ? participant.id : null,
            ],
          )
        }

        throw rollbackProbe
      })
      assert.fail('Messaging creation preflight should roll back its probe transaction.')
    } catch (error) {
      if (error !== rollbackProbe) {
        const errorCode = (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          typeof error.code === 'string'
        ) ? error.code : 'unknown'
        assert.fail(`${probeStage} failed in the verified app-role transaction (error code ${errorCode}).`)
      }
    }

    const { default: app } = await import('../src/app.js')
    server = app.listen(0)
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}`
    const request = (
      path: string,
      token: string,
      method = 'GET',
      body?: unknown,
      extraHeaders: Record<string, string> = {},
    ) => fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...extraHeaders,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

    const unauthenticated = await fetch(`${baseUrl}/api/messages/conversations`)
    await assertStatus(unauthenticated, 401, 'unauthenticated conversation listing')

    const studentDirectory = await request('/api/messages/directory', tokens.student)
    await assertStatus(studentDirectory, 200, 'student messaging directory')
    const studentDirectoryBody = await studentDirectory.json() as { directory: { id: string; role: string }[] }
    assert.equal(studentDirectoryBody.directory.some((member) => member.id === schoolAdminId), true)
    assert.equal(studentDirectoryBody.directory.some((member) => member.id === otherSchoolStudentId), false)

    const platformDirectory = await request('/api/messages/directory?schoolId=' + schoolId, tokens.platformAdmin)
    await assertStatus(platformDirectory, 200, 'authorized Platform Admin directory')
    const platformDirectoryBody = await platformDirectory.json() as { directory: { id: string }[] }
    assert.equal(platformDirectoryBody.directory.some((member) => member.id === studentId), true)
    const unauthorizedPlatformDirectory = await request(
      `/api/messages/directory?schoolId=${otherSchoolId}`,
      tokens.platformAdmin,
    )
    await assertStatus(unauthorizedPlatformDirectory, 403, 'unauthorized Platform Admin directory')

    const created = await request('/api/messages/conversations', tokens.student, 'POST', {
      participantIds: [schoolAdminId],
      conversationType: 'direct',
    })
    await assertStatus(created, 201, 'student creates direct conversation')
    const createdBody = await created.json() as { conversation: { id: string } }
    const directConversationId = createdBody.conversation.id

    const sent = await request(`/api/messages/conversations/${directConversationId}/messages`, tokens.student, 'POST', {
      body: 'A private message for the School Admin.',
    })
    await assertStatus(sent, 201, 'student sends message')

    const adminInbox = await request('/api/messages/conversations?folder=inbox', tokens.schoolAdmin)
    await assertStatus(adminInbox, 200, 'School Admin inbox')
    const adminInboxBody = await adminInbox.json() as { conversations: { id: string; unreadCount: number }[] }
    assert.equal(adminInboxBody.conversations.length, 1)
    assert.equal(adminInboxBody.conversations[0].id, directConversationId)
    assert.equal(adminInboxBody.conversations[0].unreadCount, 1)

    const readByAdmin = await request(`/api/messages/conversations/${directConversationId}/messages`, tokens.schoolAdmin)
    await assertStatus(readByAdmin, 200, 'School Admin reads conversation')
    const readBody = await readByAdmin.json() as { messages: { body: string; senderId: string }[] }
    assert.equal(readBody.messages.length, 1)
    assert.equal(readBody.messages[0].body, 'A private message for the School Admin.')
    assert.equal(readBody.messages[0].senderId, studentId)

    const outsiderRead = await request(`/api/messages/conversations/${directConversationId}/messages`, tokens.outsider)
    await assertStatus(outsiderRead, 404, 'unassigned student conversation read')
    const spoofedActorRead = await request(
      `/api/messages/conversations/${directConversationId}/messages`,
      tokens.outsider,
      'GET',
      undefined,
      { 'X-User-Id': studentId!, 'X-School-Id': schoolId! },
    )
    await assertStatus(spoofedActorRead, 404, 'spoofed actor conversation read')
    const outsiderSend = await request(`/api/messages/conversations/${directConversationId}/messages`, tokens.outsider, 'POST', {
      body: 'This must not be sent.',
    })
    await assertStatus(outsiderSend, 404, 'unassigned student message send')

    const wrongSchoolRead = await request(`/api/messages/conversations/${directConversationId}/messages`, tokens.otherSchoolStudent)
    await assertStatus(wrongSchoolRead, 404, 'cross-school conversation read')

    const archived = await request(`/api/messages/conversations/${directConversationId}/state`, tokens.student, 'PATCH', {
      archived: true,
    })
    await assertStatus(archived, 200, 'student archives conversation')
    const studentInbox = await request('/api/messages/conversations?folder=inbox', tokens.student)
    const studentInboxBody = await studentInbox.json() as { conversations: { id: string }[] }
    assert.equal(studentInboxBody.conversations.length, 0)
    const studentArchive = await request('/api/messages/conversations?folder=archived', tokens.student)
    const studentArchiveBody = await studentArchive.json() as { conversations: { id: string }[] }
    assert.equal(studentArchiveBody.conversations.length, 1)

    const teacherConversation = await request('/api/messages/conversations', tokens.teacher, 'POST', {
      participantIds: [studentId, schoolAdminId],
      conversationType: 'group',
      title: 'Teacher and school updates',
    })
    await assertStatus(teacherConversation, 201, 'teacher creates group conversation')
    const teacherConversationBody = await teacherConversation.json() as { conversation: { id: string } }
    const teacherMessage = await request(
      `/api/messages/conversations/${teacherConversationBody.conversation.id}/messages`,
      tokens.teacher,
      'POST',
      { body: 'Class update from the teacher.' },
    )
    await assertStatus(teacherMessage, 201, 'teacher sends group message')

    const platformConversation = await request('/api/messages/conversations', tokens.platformAdmin, 'POST', {
      schoolId,
      participantIds: [studentId],
      conversationType: 'direct',
    })
    await assertStatus(platformConversation, 201, 'Platform Admin creates school conversation')
    const platformConversationBody = await platformConversation.json() as { conversation: { id: string } }
    const platformMessage = await request(
      `/api/messages/conversations/${platformConversationBody.conversation.id}/messages?schoolId=${schoolId}`,
      tokens.platformAdmin,
      'POST',
      { body: 'Platform notice for this school.' },
    )
    await assertStatus(platformMessage, 201, 'Platform Admin sends school message')
    const platformInbox = await request(`/api/messages/conversations?schoolId=${schoolId}`, tokens.platformAdmin)
    await assertStatus(platformInbox, 200, 'Platform Admin school inbox')
    const platformInboxBody = await platformInbox.json() as { conversations: { id: string }[] }
    assert.equal(platformInboxBody.conversations.some((conversation) => conversation.id === platformConversationBody.conversation.id), true)

    const platformRead = await request(
      `/api/messages/conversations/${platformConversationBody.conversation.id}/messages?schoolId=${schoolId}`,
      tokens.platformAdmin,
    )
    await assertStatus(platformRead, 200, 'Platform Admin reads school conversation')
    const platformReadBody = await platformRead.json() as { messages: { senderType: string; senderId: string }[] }
    assert.equal(platformReadBody.messages[0].senderType, 'platform_admin')
    assert.equal(platformReadBody.messages[0].senderId, platformAdminId)
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()))
    if (schoolId) {
      await pool!.query('DELETE FROM conversations WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM school_user_sessions WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM teacher_sessions WHERE teacher_id = $1', [teacherId])
      await pool!.query('DELETE FROM user_access_permissions WHERE user_id = ANY($1::uuid[])', [[studentId, schoolAdminId, outsiderId, teacherId].filter(Boolean)])
      await pool!.query('DELETE FROM user_permission_overrides WHERE user_id = ANY($1::uuid[]) OR created_by = $2', [[studentId, schoolAdminId, outsiderId, teacherId].filter(Boolean), platformAdminId])
      await pool!.query('DELETE FROM school_memberships WHERE user_id = ANY($1::uuid[])', [[studentId, schoolAdminId, outsiderId, teacherId].filter(Boolean)])
      await pool!.query('DELETE FROM users WHERE school_id = $1', [schoolId])
      await pool!.query('DELETE FROM schools WHERE id = $1', [schoolId])
    }
    if (otherSchoolId) {
      await pool!.query('DELETE FROM school_user_sessions WHERE school_id = $1', [otherSchoolId])
      await pool!.query('DELETE FROM user_access_permissions WHERE user_id = $1', [otherSchoolStudentId])
      await pool!.query('DELETE FROM user_permission_overrides WHERE user_id = $1', [otherSchoolStudentId])
      await pool!.query('DELETE FROM school_memberships WHERE user_id = $1', [otherSchoolStudentId])
      await pool!.query('DELETE FROM users WHERE school_id = $1', [otherSchoolId])
      await pool!.query('DELETE FROM schools WHERE id = $1', [otherSchoolId])
    }
    if (platformAdminId) {
      await pool!.query('DELETE FROM platform_admin_sessions WHERE platform_admin_id = $1', [platformAdminId])
      await pool!.query('DELETE FROM user_permission_overrides WHERE user_id = $1 OR created_by = $1', [platformAdminId])
      await pool!.query('DELETE FROM school_memberships WHERE user_id = $1', [platformAdminId])
      await pool!.query('DELETE FROM users WHERE id = $1', [platformAdminId])
      await pool!.query('DELETE FROM platform_admins WHERE id = $1', [platformAdminId])
    }
  }
})
