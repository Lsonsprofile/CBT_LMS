import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import pg from 'pg'

const setupUrl = process.env.TEST_DATABASE_URL
const appUrl = process.env.TEST_APP_DATABASE_URL
const platformUrl = process.env.TEST_PLATFORM_DATABASE_URL
const setupPool = setupUrl ? new pg.Pool({ connectionString: setupUrl, max: 4 }) : null
const appPool = appUrl ? new pg.Pool({ connectionString: appUrl, max: 4 }) : null
const platformPool = platformUrl ? new pg.Pool({ connectionString: platformUrl, max: 2 }) : null

after(async () => {
  await Promise.all([setupPool?.end(), appPool?.end(), platformPool?.end()])
})

test('application roles enforce school, student, teacher, invitation, and revocation boundaries', {
  skip: !setupUrl || !appUrl || !platformUrl,
}, async () => {
  const suffix = randomUUID()
  const schoolIds: string[] = []
  const userIds: string[] = []
  const classIds: string[] = []
  const courseIds: string[] = []
  const membershipIds: Record<string, string> = {}
  const invitationHash = randomUUID().replaceAll('-', '').padEnd(64, 'a')
  const sessionHash = randomUUID().replaceAll('-', '').padEnd(64, 'b')
  const schoolSessionHash = randomUUID().replaceAll('-', '').padEnd(64, 'c')
  const teacherSessionHash = randomUUID().replaceAll('-', '').padEnd(64, 'd')
  const platformSessionHash = randomUUID().replaceAll('-', '').padEnd(64, 'e')
  let platformAdminId: string | undefined
  let invitationId: string | undefined
  let acceptedTeacherId: string | undefined
  let teacherSessionId: string | undefined
  let platformSessionId: string | undefined

  const createSchool = async (index: number) => {
    const result = await setupPool!.query<{ id: string }>(
      `INSERT INTO public.schools (name, slug, school_code, registration_enabled, status)
       VALUES ($1, $2, $3, FALSE, 'active') RETURNING id`,
      [`M0011 RLS ${suffix} ${index}`, `m0011-rls-${suffix}-${index}`, String(randomInt(100000, 1000000))],
    )
    schoolIds.push(result.rows[0].id)
    return result.rows[0].id
  }

  const createUser = async (
    schoolId: string,
    roleKey: 'school_admin' | 'teacher' | 'student',
    label: string,
  ) => {
    const user = await setupPool!.query<{ id: string }>(
      `INSERT INTO public.users
         (school_id, first_name, last_name, username, email, role, status)
       VALUES ($1, $2, 'RLS Test', $3, $4, $5, 'active') RETURNING id`,
      [schoolId, label, `m0011_${label}_${suffix}`, `m0011_${label}_${suffix}@example.test`, roleKey],
    )
    const userId = user.rows[0].id
    userIds.push(userId)
    const membership = await setupPool!.query<{ id: string }>(
      `INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
       SELECT $1, $2, role.id, 'active'
         FROM public.roles AS role
        WHERE role.key = $3 AND role.school_id IS NULL
       RETURNING id`,
      [userId, schoolId, roleKey],
    )
    assert.equal(membership.rowCount, 1)
    membershipIds[userId] = membership.rows[0].id
    return userId
  }

  const createClass = async (schoolId: string, label: string) => {
    const result = await setupPool!.query<{ id: string }>(
      'INSERT INTO public.classes (school_id, name) VALUES ($1, $2) RETURNING id',
      [schoolId, `${label} ${suffix}`],
    )
    classIds.push(result.rows[0].id)
    return result.rows[0].id
  }

  const asAppUser = async <T>(
    userId: string,
    schoolId: string,
    work: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T> => {
    const client = await appPool!.connect()
    try {
      await client.query('BEGIN')
      await client.query(
        `SELECT set_config('app.current_user_id', $1, TRUE),
                set_config('app.current_school_id', $2, TRUE),
                set_config('app.current_membership_id', $3, TRUE)`,
        [userId, schoolId, membershipIds[userId]],
      )
      const result = await work(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  try {
    const appRole = await appPool!.query<{ current_user: string; bypass_rls: boolean; superuser: boolean }>(
      `SELECT current_user,
              role.rolbypassrls AS bypass_rls,
              role.rolsuper AS superuser
         FROM pg_roles AS role
        WHERE role.rolname = current_user`,
    )
    assert.equal(appRole.rows[0]?.current_user, 'kidstech_app')
    assert.equal(appRole.rows[0]?.bypass_rls, false)
    assert.equal(appRole.rows[0]?.superuser, false)

    const firstSchool = await createSchool(1)
    const secondSchool = await createSchool(2)
    const classA = await createClass(firstSchool, 'Class A')
    const classB = await createClass(firstSchool, 'Class B')
    const classOtherSchool = await createClass(secondSchool, 'Other school class')

    const student = await createUser(firstSchool, 'student', 'student')
    const otherStudent = await createUser(firstSchool, 'student', 'other_student')
    const otherSchoolStudent = await createUser(secondSchool, 'student', 'other_school_student')
    const teacher = await createUser(firstSchool, 'teacher', 'teacher')
    const otherTeacher = await createUser(firstSchool, 'teacher', 'other_teacher')
    const crossSchoolTeacher = await createUser(firstSchool, 'teacher', 'cross_school_teacher')
    const unassignedTeacher = await createUser(firstSchool, 'teacher', 'unassigned_teacher')
    const schoolAdmin = await createUser(firstSchool, 'school_admin', 'school_admin')

    await setupPool!.query(
      `INSERT INTO public.student_enrolments (school_id, class_id, student_id, status)
       VALUES ($1, $2, $3, 'active'), ($1, $4, $5, 'active'),
              ($6, $7, $8, 'active')`,
      [firstSchool, classA, student, classB, otherStudent, secondSchool, classOtherSchool, otherSchoolStudent],
    )
    await setupPool!.query(
      `INSERT INTO public.teacher_assignments
         (school_id, teacher_id, role_type, class_id)
       VALUES ($1, $2, 'class_teacher', $3),
              ($1, $4, 'class_teacher', $5)`,
      [firstSchool, teacher, classA, otherTeacher, classB],
    )
    await setupPool!.query(
      `INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
       SELECT $1, $2, role.id, 'active'
         FROM public.roles AS role
        WHERE role.key = 'teacher' AND role.school_id IS NULL`,
      [crossSchoolTeacher, secondSchool],
    )
    await setupPool!.query(
      `INSERT INTO public.teacher_assignments (school_id, teacher_id, role_type, class_id)
       VALUES ($1, $2, 'class_teacher', $3)`,
      [secondSchool, crossSchoolTeacher, classOtherSchool],
    )

    const studentRows = await asAppUser(student, firstSchool, (client) =>
      client.query<{ student_id: string }>(
        'SELECT student_id FROM public.student_enrolments WHERE school_id = $1 ORDER BY student_id',
        [firstSchool],
      ),
    )
    assert.deepEqual(studentRows.rows.map((row) => row.student_id), [student])

    const studentClasses = await asAppUser(student, firstSchool, (client) =>
      client.query<{ id: string }>(
        'SELECT id FROM public.classes WHERE school_id = $1 ORDER BY id',
        [firstSchool],
      ),
    )
    assert.deepEqual(studentClasses.rows.map((row) => row.id), [classA])

    const teacherAssignments = await asAppUser(teacher, firstSchool, (client) =>
      client.query<{ teacher_id: string; class_id: string }>(
        'SELECT teacher_id, class_id FROM public.teacher_assignments WHERE school_id = $1',
        [firstSchool],
      ),
    )
    assert.deepEqual(teacherAssignments.rows, [{ teacher_id: teacher, class_id: classA }])

    const assignedCourse = await setupPool!.query<{ id: string }>(
      'INSERT INTO public.courses (name, description) VALUES ($1, $2) RETURNING id',
      [`M0011 assigned course ${suffix}`, 'RLS regression fixture.'],
    )
    courseIds.push(assignedCourse.rows[0].id)

    const otherCourse = await setupPool!.query<{ id: string }>(
      'INSERT INTO public.courses (name, description) VALUES ($1, $2) RETURNING id',
      [`M0011 other course ${suffix}`, 'RLS regression fixture.'],
    )
    courseIds.push(otherCourse.rows[0].id)

    const assignedSubject = await setupPool!.query<{ id: string }>(
      'INSERT INTO public.subjects (course_id, name) VALUES ($1, $2) RETURNING id',
      [assignedCourse.rows[0].id, `M0011 assigned subject ${suffix}`],
    )

    await setupPool!.query(
      `INSERT INTO public.class_courses (school_id, class_id, course_id)
       VALUES ($1, $2, $3), ($1, $2, $4)`,
      [firstSchool, classA, assignedCourse.rows[0].id, otherCourse.rows[0].id],
    )

    await setupPool!.query(
      `INSERT INTO public.teacher_assignments
         (school_id, teacher_id, role_type, class_id, subject_id, course_id)
       VALUES ($1, $2, 'subject_teacher', $3, $4, $5)`,
      [
        firstSchool,
        teacher,
        classA,
        assignedSubject.rows[0].id,
        assignedCourse.rows[0].id,
      ],
    )

    const teacherCourseAllocations = await asAppUser(teacher, firstSchool, (client) =>
      client.query<{ course_id: string }>(
        `SELECT course_id
           FROM public.class_courses
          WHERE school_id = $1 AND class_id = $2
          ORDER BY course_id`,
        [firstSchool, classA],
      ),
    )
    assert.deepEqual(
      teacherCourseAllocations.rows.map((row) => row.course_id),
      [assignedCourse.rows[0].id],
    )

    const adminCrossSchoolRead = await asAppUser(schoolAdmin, firstSchool, (client) =>
      client.query('SELECT id FROM public.classes WHERE id = $1', [classOtherSchool]),
    )
    assert.equal(adminCrossSchoolRead.rowCount, 0)
    const adminCrossSchoolUpdate = await asAppUser(schoolAdmin, firstSchool, (client) =>
      client.query('UPDATE public.classes SET name = $2 WHERE id = $1', [classOtherSchool, 'Unauthorized']),
    )
    assert.equal(adminCrossSchoolUpdate.rowCount, 0)

    const platformRole = await platformPool!.query<{ current_user: string; bypass_rls: boolean; superuser: boolean }>(
      `SELECT current_user,
              role.rolbypassrls AS bypass_rls,
              role.rolsuper AS superuser
         FROM pg_roles AS role
        WHERE role.rolname = current_user`,
    )
    assert.equal(platformRole.rows[0]?.current_user, 'kidstech_platform')
    assert.equal(platformRole.rows[0]?.bypass_rls, false)
    assert.equal(platformRole.rows[0]?.superuser, false)
    await assert.rejects(
      platformPool!.query('SELECT id FROM public.classes LIMIT 1'),
      (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === '42501',
    )

    const platformAdmin = await setupPool!.query<{ id: string }>(
      `INSERT INTO public.platform_admins (username, email, password_hash, status)
       VALUES ($1, $2, 'test-only-hash', 'active') RETURNING id`,
      [`m0011-platform-${suffix}`, `m0011-platform-${suffix}@example.test`],
    )
    platformAdminId = platformAdmin.rows[0].id
    const platformAdminVisible = await platformPool!.query<{
      id: string
      username: string
      email: string
      password_hash: string
      google_sub: string | null
    }>(
      `SELECT id, username, email, password_hash, google_sub
         FROM public.platform_admins
        WHERE id = $1 AND status = $2`,
      [platformAdminId, 'active'],
    )
    assert.equal(platformAdminVisible.rowCount, 1)
    assert.equal(platformAdminVisible.rows[0].password_hash, 'test-only-hash')
    const linkedGoogleIdentity = `m0011_google_${suffix}`
    const linkedIdentity = await platformPool!.query<{ google_sub: string }>(
      `UPDATE public.platform_admins SET google_sub = $1
        WHERE id = $2 AND google_sub IS NULL
        RETURNING google_sub`,
      [linkedGoogleIdentity, platformAdminId],
    )
    assert.equal(linkedIdentity.rows[0]?.google_sub, linkedGoogleIdentity)
    await setupPool!.query(
      `INSERT INTO public.users
         (id, school_id, first_name, last_name, username, email, role, status, full_name, is_active)
       VALUES ($1, NULL, 'Platform', 'M0011 Test', $2, $3, 'platform_admin', 'active', 'Platform M0011 Test', TRUE)`,
      [platformAdminId, `m0011-platform-${suffix}`, `m0011-platform-${suffix}@example.test`],
    )
    const platformMembership = await setupPool!.query<{ id: string }>(
      `INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
       SELECT $1, NULL, role.id, 'active'
         FROM public.roles AS role
        WHERE role.key = 'platform_admin' AND role.school_id IS NULL
       RETURNING id`,
      [platformAdminId],
    )
    assert.equal(platformMembership.rowCount, 1)
    await setupPool!.query(
      `INSERT INTO public.user_permission_overrides
         (user_id, school_id, permission_id, effect, reason, created_by)
       SELECT $1, $2, permission.id, 'allow', 'M0011 assignment test', $1
         FROM public.permissions AS permission
        WHERE permission.key IN ('platform.school.academic.manage', 'platform.school.access')`,
      [platformAdminId, firstSchool],
    )
    await setupPool!.query(
      `INSERT INTO public.user_permission_overrides
         (user_id, school_id, permission_id, effect, reason, created_by)
       SELECT $1, $2, permission.id, 'allow', 'M0011 access-only test', $1
         FROM public.permissions AS permission
        WHERE permission.key = 'platform.school.access'`,
      [platformAdminId, secondSchool],
    )
    await setupPool!.query(
      `INSERT INTO public.user_permission_overrides
         (user_id, school_id, permission_id, effect, reason, created_by)
       SELECT $1, $2, permission.id, 'deny', 'M0011 explicit deny test', $1
         FROM public.permissions AS permission
        WHERE permission.key = 'platform.school.academic.manage'`,
      [platformAdminId, secondSchool],
    )

    const assignTeacher = async (teacherId: string, schoolId: string, classId: string) => {
      const assignmentClient = await platformPool!.connect()
      try {
        await assignmentClient.query('BEGIN')
        await assignmentClient.query(
          `SELECT set_config('app.current_user_id', $1, TRUE),
                  set_config('app.current_school_id', '', TRUE),
                  set_config('app.current_membership_id', $2, TRUE)`,
          [platformAdminId, platformMembership.rows[0].id],
        )
        await assignmentClient.query(
          'SELECT app.assign_teacher($1, $2, $3, TRUE)',
          [teacherId, schoolId, classId],
        )
        await assignmentClient.query('COMMIT')
      } catch (error) {
        await assignmentClient.query('ROLLBACK')
        throw error
      } finally {
        assignmentClient.release()
      }
    }

    await assignTeacher(crossSchoolTeacher, firstSchool, classB)
    await assignTeacher(unassignedTeacher, firstSchool, classA)
    await assert.rejects(
      assignTeacher(unassignedTeacher, secondSchool, classOtherSchool),
      (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === '42501',
    )

    const scopedAudit = await setupPool!.query<{
      before_data: { prior_assignment_scope: string; school_id: string | null; class_id: string | null }
    }>(
      `SELECT before_data
         FROM public.audit_logs
        WHERE actor_user_id = $1
          AND school_id = $2
          AND action = 'teacher.assignment.updated'
          AND resource_id = $3
        ORDER BY created_at DESC
        LIMIT 1`,
      [platformAdminId, firstSchool, crossSchoolTeacher],
    )
    assert.deepEqual(scopedAudit.rows[0]?.before_data, {
      prior_assignment_scope: 'other_school',
      school_id: null,
      class_id: null,
    })
    const noPriorAssignmentAudit = await setupPool!.query<{ before_data: { prior_assignment_scope: string } }>(
      `SELECT before_data
         FROM public.audit_logs
        WHERE actor_user_id = $1
          AND school_id = $2
          AND action = 'teacher.assignment.updated'
          AND resource_id = $3
        ORDER BY created_at DESC
        LIMIT 1`,
      [platformAdminId, firstSchool, unassignedTeacher],
    )
    assert.equal(noPriorAssignmentAudit.rows[0]?.before_data.prior_assignment_scope, 'none')
    const assignmentOutcome = await setupPool!.query<{ school_id: string; class_id: string }>(
      `SELECT school_id, class_id FROM public.teacher_assignments
        WHERE teacher_id = $1 AND role_type = 'class_teacher'
        ORDER BY school_id`,
      [crossSchoolTeacher],
    )
    const expectedAssignments = [
      { school_id: firstSchool, class_id: classB },
      { school_id: secondSchool, class_id: classOtherSchool },
    ].sort((left, right) => left.school_id.localeCompare(right.school_id))
    assert.deepEqual(assignmentOutcome.rows, expectedAssignments)
    const membershipOutcome = await setupPool!.query<{ school_id: string; status: string }>(
      `SELECT membership.school_id, membership.status
         FROM public.school_memberships AS membership
         JOIN public.roles AS role ON role.id = membership.role_id
        WHERE membership.user_id = $1 AND role.key = 'teacher'
          AND membership.school_id IS NOT NULL
        ORDER BY membership.school_id`,
      [crossSchoolTeacher],
    )
    const expectedMemberships = [
      { school_id: firstSchool, status: 'active' },
      { school_id: secondSchool, status: 'active' },
    ].sort((left, right) => left.school_id.localeCompare(right.school_id))
    assert.deepEqual(membershipOutcome.rows, expectedMemberships)

    const invitation = await platformPool!.query<{ id: string }>(
      `INSERT INTO public.teacher_invitations
         (email, first_name, last_name, token_hash, expires_at, created_by)
       VALUES ($1, 'Invite', 'Test', $2, NOW() + INTERVAL '1 hour', $3)
       RETURNING id`,
      [`m0011-invite-${suffix}@example.test`, invitationHash, randomUUID()],
    )
    invitationId = invitation.rows[0].id
    const invitationToken = await platformPool!.query<{ token_hash: string }>(
      'SELECT token_hash FROM public.teacher_invitations WHERE id = $1',
      [invitationId],
    )
    assert.equal(invitationToken.rows[0]?.token_hash.trim(), invitationHash)
    const acceptedUsername = `m0011_accepted_${suffix}`
    const acceptedTeacher = await platformPool!.query<{
      id: string
      first_name: string
      last_name: string
      email: string
      username: string
    }>(
      `SELECT accepted.id, accepted.first_name, accepted.last_name,
              accepted.email, accepted.username
         FROM app.accept_teacher_invitation(
           $1::uuid, $2::char(64), $3::text, $4::text, NULL
         ) AS accepted`,
      [invitationId, invitationHash, acceptedUsername, 'test-only-password-hash'],
    )
    acceptedTeacherId = acceptedTeacher.rows[0].id
    assert.equal(acceptedTeacher.rows[0].first_name, 'Invite')
    assert.equal(acceptedTeacher.rows[0].last_name, 'Test')
    assert.equal(acceptedTeacher.rows[0].email, `m0011-invite-${suffix}@example.test`)
    assert.equal(acceptedTeacher.rows[0].username, acceptedUsername)
    assert.ok(acceptedTeacherId)

    const platformSession = await platformPool!.query<{ id: string }>(
      `INSERT INTO public.platform_admin_sessions
         (platform_admin_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour') RETURNING id`,
      [platformAdminId, platformSessionHash],
    )
    platformSessionId = platformSession.rows[0].id
    const routeSessionLookup = await platformPool!.query<{ id: string; username: string; is_super_admin: boolean }>(
      `SELECT admin.id, admin.username, admin.email, admin.is_super_admin AS is_super_admin
         FROM public.platform_admin_sessions AS session
         JOIN public.platform_admins AS admin
           ON admin.id = session.platform_admin_id
        WHERE session.token_hash = $1
          AND session.revoked_at IS NULL
          AND session.expires_at > NOW()
          AND admin.status = 'active'
        LIMIT 1`,
      [platformSessionHash],
    )
    assert.equal(routeSessionLookup.rows[0]?.id, platformAdminId)
    await platformPool!.query(
      'UPDATE public.platform_admin_sessions SET last_used_at = NOW() WHERE token_hash = $1',
      [platformSessionHash],
    )
    await platformPool!.query(
      'UPDATE public.platform_admin_sessions SET revoked_at = NOW() WHERE token_hash = $1',
      [platformSessionHash],
    )
    await platformPool!.query(
      'UPDATE public.platform_admin_sessions SET last_used_at = NOW() WHERE token_hash = $1',
      [platformSessionHash],
    )
    const stillRevokedPlatformSession = await setupPool!.query<{ revoked_at: Date | null }>(
      'SELECT revoked_at FROM public.platform_admin_sessions WHERE id = $1',
      [platformSessionId],
    )
    assert.equal(stillRevokedPlatformSession.rowCount, 1)
    assert.notEqual(stillRevokedPlatformSession.rows[0]?.revoked_at, null)
    await assert.rejects(
      platformPool!.query(
        'UPDATE public.platform_admin_sessions SET revoked_at = NULL WHERE token_hash = $1',
        [platformSessionHash],
      ),
      (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === '42501',
    )

    const teacherSession = await platformPool!.query<{ id: string }>(
      `INSERT INTO public.teacher_sessions (teacher_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour') RETURNING id`,
      [teacher, teacherSessionHash],
    )
    teacherSessionId = teacherSession.rows[0].id
    await platformPool!.query(
      'UPDATE public.teacher_sessions SET last_used_at = NOW() WHERE token_hash = $1',
      [teacherSessionHash],
    )
    await platformPool!.query(
      'UPDATE public.teacher_sessions SET revoked_at = NOW() WHERE token_hash = $1',
      [teacherSessionHash],
    )
    await platformPool!.query(
      'UPDATE public.teacher_sessions SET last_used_at = NOW() WHERE token_hash = $1',
      [teacherSessionHash],
    )
    const stillRevokedTeacherSession = await setupPool!.query<{ revoked_at: Date | null }>(
      'SELECT revoked_at FROM public.teacher_sessions WHERE id = $1',
      [teacherSessionId],
    )
    assert.equal(stillRevokedTeacherSession.rowCount, 1)
    assert.notEqual(stillRevokedTeacherSession.rows[0]?.revoked_at, null)
    await assert.rejects(
      platformPool!.query(
        'UPDATE public.teacher_sessions SET revoked_at = NULL WHERE token_hash = $1',
        [teacherSessionHash],
      ),
      (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === '42501',
    )

    await setupPool!.query(
      `INSERT INTO public.school_user_sessions (school_id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour')`,
      [firstSchool, student, schoolSessionHash],
    )
    const schoolSessionRevoked = await asAppUser(student, firstSchool, (client) =>
      client.query(
        'UPDATE public.school_user_sessions SET revoked_at = NOW() WHERE token_hash = $1',
        [schoolSessionHash],
      ),
    )
    assert.equal(schoolSessionRevoked.rowCount, 1)
    await asAppUser(student, firstSchool, (client) =>
      client.query(
        'UPDATE public.school_user_sessions SET last_used_at = NOW() WHERE token_hash = $1',
        [schoolSessionHash],
      ),
    )
    const stillRevokedSchoolSession = await setupPool!.query<{ revoked_at: Date | null }>(
      'SELECT revoked_at FROM public.school_user_sessions WHERE token_hash = $1',
      [schoolSessionHash],
    )
    assert.equal(stillRevokedSchoolSession.rowCount, 1)
    assert.notEqual(stillRevokedSchoolSession.rows[0]?.revoked_at, null)
    await assert.rejects(
      asAppUser(student, firstSchool, (client) =>
        client.query(
          'UPDATE public.school_user_sessions SET revoked_at = NULL WHERE token_hash = $1',
          [schoolSessionHash],
        ),
      ),
      (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === '42501',
    )

    await setupPool!.query(
      `INSERT INTO public.auth_sessions
         (user_id, membership_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour')`,
      [student, membershipIds[student], sessionHash],
    )
    const revoked = await asAppUser(student, firstSchool, (client) =>
      client.query(
        `UPDATE public.auth_sessions SET revoked_at = NOW()
         WHERE user_id = $1 AND refresh_token_hash = $2 AND revoked_at IS NULL`,
        [student, sessionHash],
      ),
    )
    assert.equal(revoked.rowCount, 1)
    await asAppUser(student, firstSchool, (client) =>
      client.query(
        'UPDATE public.auth_sessions SET last_used_at = NOW() WHERE user_id = $1 AND refresh_token_hash = $2',
        [student, sessionHash],
      ),
    )
    const stillRevokedAuthSession = await asAppUser(student, firstSchool, (client) =>
      client.query<{ revoked_at: Date | null }>(
        'SELECT revoked_at FROM public.auth_sessions WHERE user_id = $1 AND refresh_token_hash = $2',
        [student, sessionHash],
      ),
    )
    assert.equal(stillRevokedAuthSession.rowCount, 1)
    assert.notEqual(stillRevokedAuthSession.rows[0]?.revoked_at, null)
    await assert.rejects(
      asAppUser(student, firstSchool, (client) =>
        client.query(
          'UPDATE public.auth_sessions SET revoked_at = NULL WHERE user_id = $1 AND refresh_token_hash = $2',
          [student, sessionHash],
        ),
      ),
      (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === '42501',
    )
  } finally {
    if (invitationId) {
      await platformPool!.query('DELETE FROM public.teacher_invitations WHERE id = $1', [invitationId])
    }
    if (acceptedTeacherId) {
      await setupPool!.query('DELETE FROM public.user_access_permissions WHERE user_id = $1', [acceptedTeacherId])
      await setupPool!.query('DELETE FROM public.school_memberships WHERE user_id = $1', [acceptedTeacherId])
      await setupPool!.query('DELETE FROM public.users WHERE id = $1', [acceptedTeacherId])
    }
    if (teacherSessionId) await setupPool!.query('DELETE FROM public.teacher_sessions WHERE id = $1', [teacherSessionId])
    if (platformSessionId) await setupPool!.query('DELETE FROM public.platform_admin_sessions WHERE id = $1', [platformSessionId])
    if (platformAdminId) await setupPool!.query('DELETE FROM public.platform_admins WHERE id = $1', [platformAdminId])
    if (userIds.length) {
      await setupPool!.query('DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])', [userIds])
      await setupPool!.query('DELETE FROM public.school_user_sessions WHERE user_id = ANY($1::uuid[])', [userIds])
      await setupPool!.query('DELETE FROM public.teacher_assignments WHERE teacher_id = ANY($1::uuid[])', [userIds])
      await setupPool!.query('DELETE FROM public.student_enrolments WHERE student_id = ANY($1::uuid[])', [userIds])
      await setupPool!.query('DELETE FROM public.school_memberships WHERE user_id = ANY($1::uuid[])', [userIds])
      await setupPool!.query('DELETE FROM public.users WHERE id = ANY($1::uuid[])', [userIds])
    }
    if (platformAdminId) {
      await setupPool!.query('DELETE FROM public.audit_logs WHERE actor_user_id = $1', [platformAdminId])
      await setupPool!.query('DELETE FROM public.user_permission_overrides WHERE user_id = $1 OR created_by = $1', [platformAdminId])
      await setupPool!.query('DELETE FROM public.school_memberships WHERE user_id = $1', [platformAdminId])
      await setupPool!.query('DELETE FROM public.users WHERE id = $1', [platformAdminId])
      await setupPool!.query('DELETE FROM public.platform_admins WHERE id = $1', [platformAdminId])
    }
    if (schoolIds.length) {
      await setupPool!.query('DELETE FROM public.classes WHERE school_id = ANY($1::uuid[])', [schoolIds])
    }
    if (courseIds.length) {
      await setupPool!.query(
        'DELETE FROM public.subjects WHERE course_id = ANY($1::uuid[])',
        [courseIds],
      )
      await setupPool!.query(
        'DELETE FROM public.courses WHERE id = ANY($1::uuid[])',
        [courseIds],
      )
    }
    if (schoolIds.length) {
      await setupPool!.query('DELETE FROM public.schools WHERE id = ANY($1::uuid[])', [schoolIds])
    }
  }
})
