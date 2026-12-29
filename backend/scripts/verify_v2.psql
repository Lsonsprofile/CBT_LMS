-- Read-only post-migration verification for KidsTech v2.
-- Run against the isolated test database after npm run migrate.
-- Any missing table, unsafe role flag, unforced tenant table, or unmigrated
-- active legacy session must be investigated before application testing.

WITH expected_tables(name) AS (
  VALUES
    ('public.users'),
    ('public.user_profiles'),
    ('public.school_memberships'),
    ('public.auth_sessions'),
    ('public.schools'),
    ('public.school_invitations'),
    ('public.academic_years'),
    ('public.roles'),
    ('public.permissions'),
    ('public.role_permissions'),
    ('public.user_permission_overrides'),
    ('public.classes'),
    ('public.student_enrolments'),
    ('public.courses'),
    ('public.class_courses'),
    ('public.subjects'),
    ('public.teacher_assignments'),
    ('public.learning_materials'),
    ('public.assignments'),
    ('public.assignment_submissions'),
    ('public.assignment_grades'),
    ('public.question_banks'),
    ('public.questions'),
    ('public.question_options'),
    ('public.examinations'),
    ('public.exam_questions'),
    ('public.exam_attempts'),
    ('public.student_answers'),
    ('public.result_records'),
    ('public.report_cards'),
    ('public.report_card_subjects'),
    ('public.conversations'),
    ('public.conversation_participants'),
    ('public.messages'),
    ('public.notifications'),
    ('public.audit_logs'),
    ('public.file_assets'),
    ('public.school_settings'),
    ('public.platform_settings'),
    ('public.schema_migrations')
)
SELECT name, to_regclass(name) IS NOT NULL AS present
FROM expected_tables
ORDER BY name;

WITH tenant_tables(name) AS (
  VALUES
    ('school_memberships'),
    ('school_invitations'),
    ('academic_years'),
    ('user_permission_overrides'),
    ('classes'),
    ('student_enrolments'),
    ('class_courses'),
    ('teacher_assignments'),
    ('learning_materials'),
    ('assignments'),
    ('assignment_submissions'),
    ('assignment_grades'),
    ('question_banks'),
    ('questions'),
    ('question_options'),
    ('examinations'),
    ('exam_questions'),
    ('exam_attempts'),
    ('student_answers'),
    ('result_records'),
    ('report_cards'),
    ('report_card_subjects'),
    ('conversations'),
    ('conversation_participants'),
    ('messages'),
    ('notifications'),
    ('audit_logs'),
    ('file_assets'),
    ('school_settings'),
    ('roles')
)
SELECT expected.name,
       COALESCE(actual.relrowsecurity, FALSE) AS rls_enabled,
       COALESCE(actual.relforcerowsecurity, FALSE) AS rls_forced
FROM tenant_tables AS expected
LEFT JOIN pg_class AS actual
  ON actual.oid = to_regclass('public.' || expected.name)
ORDER BY expected.name;

SELECT 'users' AS table_name,
       relrowsecurity AS rls_enabled,
       relforcerowsecurity AS rls_forced
FROM pg_class
WHERE oid = 'public.users'::regclass;

SELECT rolname, rolcanlogin, rolsuper, rolbypassrls
FROM pg_roles
WHERE rolname IN ('app_api', 'app_internal', 'kidstech_app', 'kidstech_platform')
ORDER BY rolname;

SELECT 'school_user_sessions' AS source,
       COUNT(*) FILTER (
         WHERE legacy.revoked_at IS NULL
           AND legacy.expires_at > NOW()
           AND NOT EXISTS (
             SELECT 1 FROM public.auth_sessions AS canonical
             WHERE canonical.refresh_token_hash = legacy.token_hash
           )
       ) AS active_sessions_missing_from_auth_sessions
FROM public.school_user_sessions AS legacy
UNION ALL
SELECT 'teacher_sessions',
       COUNT(*) FILTER (
         WHERE legacy.revoked_at IS NULL
           AND legacy.expires_at > NOW()
           AND NOT EXISTS (
             SELECT 1 FROM public.auth_sessions AS canonical
             WHERE canonical.refresh_token_hash = legacy.token_hash
           )
       )
FROM public.teacher_sessions AS legacy
UNION ALL
SELECT 'platform_admin_sessions',
       COUNT(*) FILTER (
         WHERE legacy.revoked_at IS NULL
           AND legacy.expires_at > NOW()
           AND NOT EXISTS (
             SELECT 1 FROM public.auth_sessions AS canonical
             WHERE canonical.refresh_token_hash = legacy.token_hash
           )
       )
FROM public.platform_admin_sessions AS legacy;

SELECT account.role,
       COUNT(*) FILTER (
         WHERE account.status = 'active'
           AND NOT EXISTS (
             SELECT 1
               FROM public.school_memberships AS membership
               JOIN public.roles AS membership_role ON membership_role.id = membership.role_id
              WHERE membership.user_id = account.id
                AND membership.school_id IS NOT DISTINCT FROM account.school_id
                AND membership.status = 'active'
                AND membership_role.key = account.role
           )
       ) AS active_accounts_missing_primary_membership
FROM public.users AS account
WHERE account.role IN ('student', 'teacher', 'school_admin', 'platform_admin')
GROUP BY account.role
ORDER BY account.role;

SELECT role.key, COUNT(membership.id) AS membership_count
FROM public.roles AS role
LEFT JOIN public.school_memberships AS membership
  ON membership.role_id = role.id
WHERE role.school_id IS NULL
GROUP BY role.key
ORDER BY role.key;

-- Confirm that the legacy timetable table was not added to the v2 model.
SELECT to_regclass('public.timetable_entries') IS NOT NULL AS legacy_timetable_table_retained;
