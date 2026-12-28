import assert from 'node:assert/strict'
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import pg from 'pg'

const connectionString = process.env.TEST_DATABASE_URL
const pool = connectionString ? new pg.Pool({ connectionString, max: 8 }) : null
const appConnectionString = process.env.TEST_APP_DATABASE_URL
const appPool = appConnectionString ? new pg.Pool({ connectionString: appConnectionString, max: 2 }) : null

after(async () => {
  await appPool?.end()
  await pool?.end()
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
      const grants = await pool!.query(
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

    // Verify the exact RLS context before exercising the HTTP route. Keep this
    // diagnostic on the restricted app connection, not the superuser fixture pool.
    const studentMembership = await pool!.query<{ id: string }>(
      `SELECT id FROM school_memberships
       WHERE user_id = $1 AND school_id = $2 AND status = 'active'`,
      [studentId, schoolId],
    )
    assert.equal(studentMembership.rowCount, 1, 'student must have exactly one active canonical membership')
    const rlsClient = await appPool!.connect()
    try {
      await rlsClient.query('BEGIN')
      await rlsClient.query(
        "SELECT set_config('app.current_user_id', $1, TRUE), set_config('app.current_school_id', $2, TRUE), set_config('app.current_membership_id', $3, TRUE)",
        [studentId, schoolId, studentMembership.rows[0].id],
      )
      const rlsContext = await rlsClient.query<{
        current_user: string
        current_school: string
        current_role: string
        is_member: boolean
        can_send: boolean
      }>(
        `SELECT app.current_user_id()::text AS current_user,
                app.current_school_id()::text AS current_school,
                app.current_role_key() AS current_role,
                app.is_member_of($1::uuid) AS is_member,
                app.has_current_permission('messages.send') AS can_send`,
        [schoolId],
      )
      assert.deepEqual(rlsContext.rows[0], {
        current_user: studentId,
        current_school: schoolId,
        current_role: 'student',
        is_member: true,
        can_send: true,
      }, 'canonical messaging RLS context must authorize conversation creation')

      // Exercise the exact INSERT policy on the same restricted connection
      // used by the API pool. Roll it back so this diagnostic leaves no row.
      const policyDiagnostics = await rlsClient.query(
        `SELECT current_user AS db_role, session_user AS session_role,
                policyname, permissive, roles::text AS policy_roles,
                cmd, qual, with_check
           FROM pg_policies
          WHERE schemaname = 'public' AND tablename = 'conversations'
          ORDER BY policyname`,
      )
      console.error('Conversation RLS diagnostics:', JSON.stringify(policyDiagnostics.rows, null, 2))

      const insertCheckDiagnostics = await rlsClient.query(
        `SELECT
           app.current_user_id()::text AS context_user_id,
           $2::uuid::text AS proposed_creator_id,
           ($2::uuid = app.current_user_id()) AS creator_matches,
           app.current_role_key() AS context_role,
           'student'::text AS proposed_creator_type,
           ('student' = app.current_role_key()) AS creator_type_matches,
           app.current_school_id()::text AS context_school_id,
           $1::uuid::text AS proposed_school_id,
           ($1::uuid = app.current_school_id()) AS school_matches,
           app.is_member_of($1::uuid) AS membership_matches,
           app.has_current_permission('messages.send') AS send_permission,
           (
             $2::uuid = app.current_user_id()
             AND 'student' = app.current_role_key()
             AND $1::uuid = app.current_school_id()
             AND app.is_member_of($1::uuid)
             AND app.has_current_permission('messages.send')
           ) AS complete_student_policy_check,
           COALESCE((
             SELECT json_agg(json_build_object(
               'trigger', trigger.tgname,
               'enabled', trigger.tgenabled,
               'definition', pg_get_triggerdef(trigger.oid),
               'function', pg_get_functiondef(trigger.tgfoid)
             ))
             FROM pg_trigger AS trigger
             WHERE trigger.tgrelid = 'public.conversations'::regclass
               AND NOT trigger.tgisinternal
           ), '[]'::json) AS conversation_triggers`,
        [schoolId, studentId],
      )
      console.error('Conversation INSERT check diagnostics:', JSON.stringify(insertCheckDiagnostics.rows, null, 2))

      // Evaluate the policy against a row-shaped relation, not only literals.
      // This preserves the column names and varchar types used by the policy.
      const rowPolicyDiagnostics = await rlsClient.query(
        `WITH candidate AS (
           SELECT $1::uuid AS school_id,
                  'student'::varchar AS created_by_type,
                  $2::uuid AS created_by_id
         )
         SELECT
           pg_typeof(candidate.school_id)::text AS school_id_type,
           pg_typeof(candidate.created_by_type)::text AS creator_type_type,
           pg_typeof(candidate.created_by_id)::text AS creator_id_type,
           candidate.created_by_id = app.current_user_id() AS creator_matches,
           (
             (candidate.created_by_type = 'platform_admin'
               AND candidate.school_id = app.current_school_id()
               AND app.has_platform_school_permission(candidate.school_id, 'platform.school.access'))
             OR
             (candidate.created_by_type IN ('student', 'teacher', 'school_admin')
               AND candidate.created_by_type = app.current_role_key()
               AND candidate.school_id = app.current_school_id()
               AND app.is_member_of(candidate.school_id)
               AND app.has_current_permission('messages.send'))
           ) AS exact_policy_branch,
           (
             candidate.created_by_id = app.current_user_id()
             AND (
               (candidate.created_by_type = 'platform_admin'
                 AND candidate.school_id = app.current_school_id()
                 AND app.has_platform_school_permission(candidate.school_id, 'platform.school.access'))
               OR
               (candidate.created_by_type IN ('student', 'teacher', 'school_admin')
                 AND candidate.created_by_type = app.current_role_key()
                 AND candidate.school_id = app.current_school_id()
                 AND app.is_member_of(candidate.school_id)
                 AND app.has_current_permission('messages.send'))
             )
           ) AS exact_policy_check
         FROM candidate`,
        [schoolId, studentId],
      )
      console.error('Conversation row-shaped policy diagnostics:', JSON.stringify(rowPolicyDiagnostics.rows, null, 2))

      const schemaDiagnostics = await rlsClient.query(
        `SELECT column_name, data_type, udt_schema, udt_name, is_nullable,
                column_default, is_generated
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'conversations'
          ORDER BY ordinal_position`,
      )
      console.error('Conversation column diagnostics:', JSON.stringify(schemaDiagnostics.rows, null, 2))

      const policyFunctionDiagnostics = await rlsClient.query(
        `SELECT namespace.nspname AS schema_name,
                procedure.proname AS function_name,
                pg_get_function_identity_arguments(procedure.oid) AS arguments,
                procedure.provolatile AS volatility,
                procedure.prosecdef AS security_definer,
                procedure.proconfig AS function_settings,
                pg_get_functiondef(procedure.oid) AS definition
           FROM pg_proc AS procedure
           JOIN pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
          WHERE namespace.nspname = 'app'
            AND procedure.proname IN (
              'current_user_id', 'current_school_id', 'current_role_key',
              'has_current_permission', 'is_member_of',
              'has_platform_school_permission'
            )
          ORDER BY procedure.proname, arguments`,
      )
      console.error('Conversation policy function diagnostics:', JSON.stringify(policyFunctionDiagnostics.rows, null, 2))

      const relationDiagnostics = await rlsClient.query(
        `SELECT relation.oid::regclass::text AS relation_name,
                relation.relkind, relation.relispartition,
                relation.relrowsecurity, relation.relforcerowsecurity,
                pg_get_partkeydef(relation.oid) AS partition_key,
                pg_get_expr(relation.relpartbound, relation.oid) AS partition_bound,
                COALESCE((
                  SELECT json_agg(json_build_object(
                    'policy', policy.polname, 'command', policy.polcmd,
                    'roles', policy.polroles::regrole[],
                    'using', pg_get_expr(policy.polqual, policy.polrelid),
                    'check', pg_get_expr(policy.polwithcheck, policy.polrelid)
                  ) ORDER BY policy.polname)
                  FROM pg_policy AS policy WHERE policy.polrelid = relation.oid
                ), '[]'::json) AS policies
           FROM pg_class AS relation
          WHERE relation.oid = 'public.conversations'::regclass
          UNION ALL
         SELECT child.oid::regclass::text, child.relkind, child.relispartition,
                child.relrowsecurity, child.relforcerowsecurity,
                pg_get_partkeydef(child.oid),
                pg_get_expr(child.relpartbound, child.oid),
                COALESCE((
                  SELECT json_agg(json_build_object(
                    'policy', policy.polname, 'command', policy.polcmd,
                    'roles', policy.polroles::regrole[],
                    'using', pg_get_expr(policy.polqual, policy.polrelid),
                    'check', pg_get_expr(policy.polwithcheck, policy.polrelid)
                  ) ORDER BY policy.polname)
                  FROM pg_policy AS policy WHERE policy.polrelid = child.oid
                ), '[]'::json)
           FROM pg_inherits AS inheritance
           JOIN pg_class AS child ON child.oid = inheritance.inhrelid
          WHERE inheritance.inhparent = 'public.conversations'::regclass`
      )
      console.error('Conversation relation/partition diagnostics:', JSON.stringify(relationDiagnostics.rows, null, 2))

      const insertPlan = await rlsClient.query(
        `EXPLAIN (VERBOSE, COSTS OFF)
         INSERT INTO public.conversations
           (school_id, conversation_type, title, created_by_type, created_by_id)
         VALUES ($1, 'direct', NULL, 'student', $2)`,
        [schoolId, studentId],
      )
      console.error('Conversation INSERT execution plan:', JSON.stringify(insertPlan.rows, null, 2))

      // Separate INSERT WITH CHECK from SELECT-policy evaluation caused by RETURNING.
      await rlsClient.query('SAVEPOINT conversation_insert_without_returning')
      try {
        await rlsClient.query(
          `INSERT INTO public.conversations
             (school_id, conversation_type, title, created_by_type, created_by_id)
           VALUES ($1, 'direct', NULL, 'student', $2)`,
          [schoolId, studentId],
        )
        console.error('Conversation INSERT without RETURNING: PASS')
      } catch (error) {
        console.error('Conversation INSERT without RETURNING: FAIL', error)
      } finally {
        await rlsClient.query('ROLLBACK TO SAVEPOINT conversation_insert_without_returning')
        await rlsClient.query('RELEASE SAVEPOINT conversation_insert_without_returning')
      }

      await rlsClient.query('SAVEPOINT conversation_insert_with_returning')
      try {
        const insertProbe = await rlsClient.query(
          `INSERT INTO public.conversations
             (school_id, conversation_type, title, created_by_type, created_by_id)
           VALUES ($1, 'direct', NULL, 'student', $2)
           RETURNING id`,
          [schoolId, studentId],
        )
        console.error('Conversation INSERT with RETURNING: PASS', insertProbe.rows)
      } catch (error) {
        console.error('Conversation INSERT with RETURNING: FAIL', error)
      } finally {
        await rlsClient.query('ROLLBACK TO SAVEPOINT conversation_insert_with_returning')
        await rlsClient.query('RELEASE SAVEPOINT conversation_insert_with_returning')
      }

      // Diagnostic outcomes are printed above; stop here without persisting probe rows.
      await rlsClient.query('ROLLBACK')
    } catch (error) {
      await rlsClient.query('ROLLBACK')
      throw error
    } finally {
      rlsClient.release()
    }

    process.env.DATABASE_URL = process.env.TEST_APP_DATABASE_URL!
    process.env.PLATFORM_DATABASE_URL = process.env.TEST_PLATFORM_DATABASE_URL!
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
    assert.equal(unauthenticated.status, 401)

    const studentDirectory = await request('/api/messages/directory', tokens.student)
    assert.equal(studentDirectory.status, 200)
    const studentDirectoryBody = await studentDirectory.json() as { directory: { id: string; role: string }[] }
    assert.equal(studentDirectoryBody.directory.some((member) => member.id === schoolAdminId), true)
    assert.equal(studentDirectoryBody.directory.some((member) => member.id === otherSchoolStudentId), false)

    const platformDirectory = await request('/api/messages/directory?schoolId=' + schoolId, tokens.platformAdmin)
    assert.equal(platformDirectory.status, 200)
    const platformDirectoryBody = await platformDirectory.json() as { directory: { id: string }[] }
    assert.equal(platformDirectoryBody.directory.some((member) => member.id === studentId), true)
    const unauthorizedPlatformDirectory = await request(
      `/api/messages/directory?schoolId=${otherSchoolId}`,
      tokens.platformAdmin,
    )
    assert.equal(unauthorizedPlatformDirectory.status, 403)

    const created = await request('/api/messages/conversations', tokens.student, 'POST', {
      participantIds: [schoolAdminId],
      conversationType: 'direct',
    })
    assert.equal(created.status, 201)
    const createdBody = await created.json() as { conversation: { id: string } }
    const directConversationId = createdBody.conversation.id

    const sent = await request(`/api/messages/conversations/${directConversationId}/messages`, tokens.student, 'POST', {
      body: 'A private message for the School Admin.',
    })
    assert.equal(sent.status, 201)

    const adminInbox = await request('/api/messages/conversations?folder=inbox', tokens.schoolAdmin)
    assert.equal(adminInbox.status, 200)
    const adminInboxBody = await adminInbox.json() as { conversations: { id: string; unreadCount: number }[] }
    assert.equal(adminInboxBody.conversations.length, 1)
    assert.equal(adminInboxBody.conversations[0].id, directConversationId)
    assert.equal(adminInboxBody.conversations[0].unreadCount, 1)

    const readByAdmin = await request(`/api/messages/conversations/${directConversationId}/messages`, tokens.schoolAdmin)
    assert.equal(readByAdmin.status, 200)
    const readBody = await readByAdmin.json() as { messages: { body: string; senderId: string }[] }
    assert.equal(readBody.messages.length, 1)
    assert.equal(readBody.messages[0].body, 'A private message for the School Admin.')
    assert.equal(readBody.messages[0].senderId, studentId)

    const outsiderRead = await request(`/api/messages/conversations/${directConversationId}/messages`, tokens.outsider)
    assert.equal(outsiderRead.status, 404)
    const spoofedActorRead = await request(
      `/api/messages/conversations/${directConversationId}/messages`,
      tokens.outsider,
      'GET',
      undefined,
      { 'X-User-Id': studentId!, 'X-School-Id': schoolId! },
    )
    assert.equal(spoofedActorRead.status, 404)
    const outsiderSend = await request(`/api/messages/conversations/${directConversationId}/messages`, tokens.outsider, 'POST', {
      body: 'This must not be sent.',
    })
    assert.equal(outsiderSend.status, 404)

    const wrongSchoolRead = await request(`/api/messages/conversations/${directConversationId}/messages`, tokens.otherSchoolStudent)
    assert.equal(wrongSchoolRead.status, 404)

    const archived = await request(`/api/messages/conversations/${directConversationId}/state`, tokens.student, 'PATCH', {
      archived: true,
    })
    assert.equal(archived.status, 200)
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
    assert.equal(teacherConversation.status, 201)
    const teacherConversationBody = await teacherConversation.json() as { conversation: { id: string } }
    const teacherMessage = await request(
      `/api/messages/conversations/${teacherConversationBody.conversation.id}/messages`,
      tokens.teacher,
      'POST',
      { body: 'Class update from the teacher.' },
    )
    assert.equal(teacherMessage.status, 201)

    const platformConversation = await request('/api/messages/conversations', tokens.platformAdmin, 'POST', {
      schoolId,
      participantIds: [studentId],
      conversationType: 'direct',
    })
    assert.equal(platformConversation.status, 201)
    const platformConversationBody = await platformConversation.json() as { conversation: { id: string } }
    const platformMessage = await request(
      `/api/messages/conversations/${platformConversationBody.conversation.id}/messages?schoolId=${schoolId}`,
      tokens.platformAdmin,
      'POST',
      { body: 'Platform notice for this school.' },
    )
    assert.equal(platformMessage.status, 201)
    const platformInbox = await request(`/api/messages/conversations?schoolId=${schoolId}`, tokens.platformAdmin)
    assert.equal(platformInbox.status, 200)
    const platformInboxBody = await platformInbox.json() as { conversations: { id: string }[] }
    assert.equal(platformInboxBody.conversations.some((conversation) => conversation.id === platformConversationBody.conversation.id), true)

    const platformRead = await request(
      `/api/messages/conversations/${platformConversationBody.conversation.id}/messages?schoolId=${schoolId}`,
      tokens.platformAdmin,
    )
    assert.equal(platformRead.status, 200)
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
