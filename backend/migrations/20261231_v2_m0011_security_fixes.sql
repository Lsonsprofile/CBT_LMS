-- KidsTech Global Production Model v2
-- Additive follow-up: replace broad tenant access, restore scoped workflows,
-- close invitation/runtime privilege gaps, and make revocation monotonic.

DO $preflight$
DECLARE
  missing_roles TEXT[];
  missing_functions TEXT[];
  missing_tables TEXT[];
BEGIN
  SELECT array_agg(required.role_name ORDER BY required.role_name)
    INTO missing_roles
    FROM unnest(ARRAY[
      'app_internal',
      'app_api',
      'kidstech_app',
      'kidstech_platform'
    ]::TEXT[]) AS required(role_name)
   WHERE NOT EXISTS (
     SELECT 1
       FROM pg_catalog.pg_roles AS existing
      WHERE existing.rolname = required.role_name
   );

  IF missing_roles IS NOT NULL THEN
    RAISE EXCEPTION 'M0011 prerequisite roles are missing: %',
      array_to_string(missing_roles, ', ');
  END IF;

  SELECT array_agg(required.signature ORDER BY required.signature)
    INTO missing_functions
    FROM unnest(ARRAY[
      'app.current_user_id()',
      'app.current_school_id()',
      'app.current_role_key()',
      'app.has_current_permission(text)',
      'app.is_member_of(uuid)',
      'app.has_platform_school_permission(uuid,text)',
      'app.accept_teacher_invitation(uuid,character,text,text,text)',
      'app.assign_teacher(uuid,uuid,uuid,boolean)'
    ]::TEXT[]) AS required(signature)
   WHERE pg_catalog.to_regprocedure(required.signature) IS NULL;

  IF missing_functions IS NOT NULL THEN
    RAISE EXCEPTION 'M0011 prerequisite functions are missing: %',
      array_to_string(missing_functions, ', ');
  END IF;

  SELECT array_agg(required.table_name ORDER BY required.table_name)
    INTO missing_tables
    FROM unnest(ARRAY[
      'academic_years',
      'classes',
      'student_enrolments',
      'class_courses',
      'teacher_assignments',
      'learning_materials',
      'assignments',
      'assignment_submissions',
      'assignment_grades',
      'question_banks',
      'questions',
      'question_options',
      'examinations',
      'exam_questions',
      'exam_attempts',
      'student_answers',
      'result_records',
      'report_cards',
      'report_card_subjects',
      'conversations',
      'conversation_participants',
      'messages',
      'notifications',
      'file_assets',
      'school_settings',
      'teacher_invitations',
      'platform_admins',
      'platform_admin_sessions',
      'teacher_sessions',
      'school_user_sessions',
      'auth_sessions',
      'users',
      'school_memberships',
      'roles',
      'schools',
      'audit_logs',
      'user_permission_overrides',
      'permissions',
      'timetable_entries'
    ]::TEXT[]) AS required(table_name)
   WHERE pg_catalog.to_regclass('public.' || required.table_name) IS NULL;

  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION 'M0011 prerequisite public tables are missing: %',
      array_to_string(missing_tables, ', ');
  END IF;
END;
$preflight$;

DO $$
DECLARE
  table_name TEXT;
  tenant_tables TEXT[] := ARRAY[
    'academic_years',
    'classes',
    'student_enrolments',
    'class_courses',
    'teacher_assignments',
    'learning_materials',
    'assignments',
    'assignment_submissions',
    'assignment_grades',
    'question_banks',
    'questions',
    'question_options',
    'examinations',
    'exam_questions',
    'exam_attempts',
    'student_answers',
    'result_records',
    'report_cards',
    'report_card_subjects',
    'conversations',
    'conversation_participants',
    'messages',
    'notifications',
    'file_assets',
    'school_settings'
  ];
BEGIN
  IF cardinality(tenant_tables) <> 25 THEN
    RAISE EXCEPTION 'M0011 tenant table inventory mismatch.';
  END IF;

  FOREACH table_name IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS p_tenant ON public.%I', table_name);
    EXECUTE format('DROP POLICY IF EXISTS p_admin_all ON public.%I', table_name);
  END LOOP;
END;
$$;

-- The 18 tables without an implemented direct application workflow have no
-- application policies and no direct application-role table privileges.
REVOKE ALL PRIVILEGES ON TABLE
  public.academic_years,
  public.learning_materials,
  public.assignments,
  public.assignment_submissions,
  public.assignment_grades,
  public.question_banks,
  public.questions,
  public.question_options,
  public.examinations,
  public.exam_questions,
  public.exam_attempts,
  public.student_answers,
  public.result_records,
  public.report_cards,
  public.report_card_subjects,
  public.notifications,
  public.file_assets,
  public.school_settings
FROM kidstech_app, app_api;

-- Keep runtime privileges aligned with the SQL actually issued by routes.
REVOKE INSERT, UPDATE, DELETE ON
  public.classes,
  public.student_enrolments,
  public.class_courses,
  public.teacher_assignments
FROM kidstech_app, app_api;

GRANT INSERT (school_id, name), UPDATE (name), DELETE
  ON public.classes TO kidstech_app, app_api;
GRANT INSERT (school_id, class_id, student_id, status),
      UPDATE (status, enrolled_at)
  ON public.student_enrolments TO kidstech_app, app_api;
GRANT INSERT (school_id, class_id, course_id),
      UPDATE (status, assigned_at),
      DELETE
  ON public.class_courses TO kidstech_app, app_api;
GRANT INSERT (school_id, teacher_id, role_type, class_id, subject_id, course_id),
      DELETE
  ON public.teacher_assignments TO kidstech_app, app_api;

-- Conversation state routes update only participant state columns. Sending a
-- message separately touches only conversations.updated_at.
REVOKE INSERT, UPDATE, DELETE ON
  public.conversations,
  public.conversation_participants,
  public.messages
FROM kidstech_app, app_api, kidstech_platform;
GRANT INSERT (school_id, conversation_type, title, created_by_type, created_by_id),
      UPDATE (updated_at)
  ON public.conversations TO kidstech_app, app_api, kidstech_platform;
GRANT INSERT (conversation_id, school_id, participant_type, participant_id, school_user_id, platform_admin_id),
      UPDATE (last_read_at, archived_at, starred_at)
  ON public.conversation_participants TO kidstech_app, app_api, kidstech_platform;
GRANT INSERT (conversation_id, school_id, sender_type, sender_id, body)
  ON public.messages TO kidstech_app, app_api, kidstech_platform;

-- Invitation acceptance compares token_hash inside app.accept_teacher_invitation.
REVOKE ALL PRIVILEGES ON TABLE public.teacher_invitations FROM kidstech_app, app_api;
GRANT SELECT (token_hash) ON public.teacher_invitations TO app_internal;

-- platformPool performs direct invitation CRUD. These grants cover its
-- predicates, RETURNING clauses, and acceptance workflow without exposing
-- invitation token hashes to kidstech_app.
REVOKE ALL PRIVILEGES ON TABLE public.teacher_invitations FROM kidstech_platform;
GRANT SELECT (
  id, email, first_name, last_name, token_hash, expires_at,
  accepted_at, revoked_at, created_at
) ON public.teacher_invitations TO kidstech_platform;
GRANT INSERT (email, first_name, last_name, token_hash, expires_at, created_by)
  ON public.teacher_invitations TO kidstech_platform;
GRANT UPDATE (accepted_at, revoked_at)
  ON public.teacher_invitations TO kidstech_platform;
GRANT DELETE ON public.teacher_invitations TO kidstech_platform;

-- platformPool is also the runtime connection for Platform Admin and legacy
-- Teacher session routes. Grant only the columns those routes select, insert,
-- filter, return, or update.
REVOKE ALL PRIVILEGES ON TABLE
  public.platform_admins,
  public.platform_admin_sessions,
  public.teacher_sessions
FROM kidstech_platform;
GRANT SELECT (
  id, username, email, password_hash, google_sub, status,
  is_super_admin, created_at, updated_at
) ON public.platform_admins TO kidstech_platform;
GRANT INSERT (username, email, password_hash, is_super_admin)
  ON public.platform_admins TO kidstech_platform;
GRANT UPDATE (email, password_hash, google_sub, updated_at)
  ON public.platform_admins TO kidstech_platform;
GRANT SELECT (id, platform_admin_id, token_hash, expires_at, revoked_at)
  ON public.platform_admin_sessions TO kidstech_platform;
GRANT INSERT (platform_admin_id, token_hash, expires_at)
  ON public.platform_admin_sessions TO kidstech_platform;
GRANT UPDATE (last_used_at, revoked_at)
  ON public.platform_admin_sessions TO kidstech_platform;
GRANT SELECT (id, teacher_id, token_hash, expires_at, revoked_at)
  ON public.teacher_sessions TO kidstech_platform;
GRANT INSERT (teacher_id, token_hash, expires_at)
  ON public.teacher_sessions TO kidstech_platform;
GRANT UPDATE (last_used_at, revoked_at)
  ON public.teacher_sessions TO kidstech_platform;

-- app.assign_teacher needs these columns for scoped prior-state reads and its
-- INSERT column list. Existing table-level DELETE and other internal grants
-- remain unchanged.
GRANT SELECT (school_id) ON public.teacher_assignments TO app_internal;
GRANT INSERT (created_at) ON public.teacher_assignments TO app_internal;

-- Messaging helpers use server-derived actor identity and bypass RLS only
-- inside narrowly scoped SECURITY DEFINER bodies.
CREATE OR REPLACE FUNCTION app.is_current_conversation_participant(
  p_conversation_id UUID,
  p_school_id UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.conversation_participants AS participant
     WHERE participant.conversation_id = p_conversation_id
       AND participant.school_id = p_school_id
       AND participant.participant_id = app.current_user_id()
       AND (
         (participant.participant_type = 'platform_admin'
           AND p_school_id = app.current_school_id()
           AND app.has_platform_school_permission(p_school_id, 'platform.school.access'))
         OR
         (participant.participant_type <> 'platform_admin'
           AND participant.participant_type = app.current_role_key()
           AND p_school_id = app.current_school_id()
           AND app.is_member_of(p_school_id))
       )
  )
$function$;

CREATE OR REPLACE FUNCTION app.is_current_conversation_creator(
  p_conversation_id UUID,
  p_school_id UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.conversations AS conversation
     WHERE conversation.id = p_conversation_id
       AND conversation.school_id = p_school_id
       AND conversation.created_by_id = app.current_user_id()
       AND (
         (conversation.created_by_type = 'platform_admin'
           AND p_school_id = app.current_school_id()
           AND app.has_platform_school_permission(p_school_id, 'platform.school.access'))
         OR
         (conversation.created_by_type <> 'platform_admin'
           AND conversation.created_by_type = app.current_role_key()
           AND p_school_id = app.current_school_id()
           AND app.is_member_of(p_school_id))
       )
  )
$function$;

CREATE OR REPLACE FUNCTION app.is_active_school_participant(
  p_school_id UUID,
  p_participant_id UUID,
  p_participant_type TEXT
)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
  SELECT CASE
    WHEN p_participant_type = 'platform_admin' THEN
      p_participant_id = app.current_user_id()
      AND p_school_id = app.current_school_id()
      AND app.has_platform_school_permission(p_school_id, 'platform.school.access')
      AND EXISTS (
        SELECT 1
          FROM public.users AS account
         WHERE account.id = p_participant_id
           AND account.role = 'platform_admin'
           AND account.status = 'active'
      )
    WHEN p_participant_type IN ('student', 'teacher', 'school_admin') THEN
      EXISTS (
        SELECT 1
          FROM public.users AS account
          JOIN public.school_memberships AS membership
            ON membership.user_id = account.id
           AND membership.school_id = p_school_id
          JOIN public.roles AS role
            ON role.id = membership.role_id
           AND role.key = p_participant_type
         WHERE account.id = p_participant_id
           AND account.school_id = p_school_id
           AND account.role = p_participant_type
           AND account.status = 'active'
           AND membership.status = 'active'
      )
    ELSE FALSE
  END
$function$;

ALTER FUNCTION app.is_current_conversation_participant(UUID, UUID) OWNER TO app_internal;
ALTER FUNCTION app.is_current_conversation_creator(UUID, UUID) OWNER TO app_internal;
ALTER FUNCTION app.is_active_school_participant(UUID, UUID, TEXT) OWNER TO app_internal;

GRANT USAGE ON SCHEMA app TO app_internal;
GRANT SELECT (conversation_id, school_id, participant_type, participant_id)
  ON public.conversation_participants TO app_internal;
GRANT SELECT (id, school_id, created_by_type, created_by_id)
  ON public.conversations TO app_internal;

REVOKE ALL ON FUNCTION app.is_current_conversation_participant(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.is_current_conversation_creator(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.is_active_school_participant(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.is_current_conversation_participant(UUID, UUID)
  TO kidstech_app, app_api, kidstech_platform;
GRANT EXECUTE ON FUNCTION app.is_current_conversation_creator(UUID, UUID)
  TO kidstech_app, app_api, kidstech_platform;
GRANT EXECUTE ON FUNCTION app.is_active_school_participant(UUID, UUID, TEXT)
  TO kidstech_app, app_api, kidstech_platform;
GRANT EXECUTE ON FUNCTION app.has_platform_school_permission(UUID, TEXT)
  TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.current_role_key()
  TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.has_current_permission(TEXT)
  TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.is_member_of(UUID)
  TO kidstech_platform;

-- Classes: administrators manage by the command-specific academic permission;
-- teachers see assigned classes and students see only their active timetable class.
DROP POLICY IF EXISTS classes_scoped_select ON public.classes;
DROP POLICY IF EXISTS classes_school_admin_insert ON public.classes;
DROP POLICY IF EXISTS classes_school_admin_update ON public.classes;
DROP POLICY IF EXISTS classes_school_admin_delete ON public.classes;
CREATE POLICY classes_scoped_select ON public.classes
  FOR SELECT TO kidstech_app, app_api
  USING (
    (
      app.current_role_key() = 'school_admin'
      AND school_id = app.current_school_id()
      AND app.is_member_of(school_id)
      AND (
        app.has_current_permission('academics.view')
        OR app.has_current_permission('academics.classes.create')
        OR app.has_current_permission('academics.classes.edit')
        OR app.has_current_permission('academics.classes.delete')
        OR app.has_current_permission('academics.assign_students')
        OR app.has_current_permission('academics.assign_teachers')
        OR app.has_current_permission('academics.courses.edit')
      )
    )
    OR (
      app.current_role_key() = 'teacher'
      AND school_id = app.current_school_id()
      AND app.is_member_of(school_id)
      AND EXISTS (
        SELECT 1
          FROM public.teacher_assignments AS assignment
         WHERE assignment.school_id = classes.school_id
           AND assignment.teacher_id = app.current_user_id()
           AND (
             (assignment.role_type = 'class_teacher'
               AND assignment.class_id = classes.id
               AND app.has_current_permission('teacher.class.view'))
             OR
             (assignment.role_type = 'subject_teacher'
               AND (
                 assignment.class_id = classes.id
                 OR (
                   assignment.class_id IS NULL
                   AND EXISTS (
                     SELECT 1
                       FROM public.class_courses AS allocation
                      WHERE allocation.school_id = classes.school_id
                        AND allocation.class_id = classes.id
                        AND allocation.course_id = assignment.course_id
                        AND allocation.status = 'active'
                   )
                 )
               )
               AND app.has_current_permission('teacher.subjects.view'))
           )
      )
    )
    OR (
      app.current_role_key() = 'student'
      AND app.has_current_permission('student.timetable.view')
      AND EXISTS (
        SELECT 1
          FROM public.student_enrolments AS enrolment
         WHERE enrolment.school_id = classes.school_id
           AND enrolment.class_id = classes.id
           AND enrolment.student_id = app.current_user_id()
           AND enrolment.status = 'active'
      )
    )
  );

CREATE POLICY classes_school_admin_insert ON public.classes
  FOR INSERT TO kidstech_app, app_api
  WITH CHECK (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
    AND app.is_member_of(school_id)
    AND app.has_current_permission('academics.classes.create')
  );

CREATE POLICY classes_school_admin_update ON public.classes
  FOR UPDATE TO kidstech_app, app_api
  USING (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
    AND app.is_member_of(school_id)
    AND app.has_current_permission('academics.classes.edit')
  )
  WITH CHECK (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
    AND app.is_member_of(school_id)
    AND app.has_current_permission('academics.classes.edit')
  );

CREATE POLICY classes_school_admin_delete ON public.classes
  FOR DELETE TO kidstech_app, app_api
  USING (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
    AND app.is_member_of(school_id)
    AND app.has_current_permission('academics.classes.delete')
  );

-- Enrolments: students see only their active row; teachers see only their
-- assigned class roster; School Admin writes require assign_students.
DROP POLICY IF EXISTS student_enrolments_scoped_select ON public.student_enrolments;
DROP POLICY IF EXISTS student_enrolments_school_admin_insert ON public.student_enrolments;
DROP POLICY IF EXISTS student_enrolments_school_admin_update ON public.student_enrolments;
CREATE POLICY student_enrolments_scoped_select ON public.student_enrolments
  FOR SELECT TO kidstech_app, app_api
  USING (
    (
      app.current_role_key() = 'student'
      AND student_id = app.current_user_id()
      AND school_id = app.current_school_id()
      AND status = 'active'
      AND (
        app.has_current_permission('student.courses.view')
        OR app.has_current_permission('student.timetable.view')
      )
    )
    OR (
      app.current_role_key() = 'teacher'
      AND school_id = app.current_school_id()
      AND status = 'active'
      AND app.has_current_permission('teacher.class.view')
      AND EXISTS (
        SELECT 1
          FROM public.teacher_assignments AS assignment
         WHERE assignment.teacher_id = app.current_user_id()
           AND assignment.school_id = student_enrolments.school_id
           AND assignment.role_type = 'class_teacher'
           AND assignment.class_id = student_enrolments.class_id
      )
    )
    OR (
      app.current_role_key() = 'school_admin'
      AND school_id = app.current_school_id()
      AND app.is_member_of(school_id)
      AND (
        app.has_current_permission('students.view')
        OR app.has_current_permission('academics.assign_students')
      )
    )
  );

CREATE POLICY student_enrolments_school_admin_insert ON public.student_enrolments
  FOR INSERT TO kidstech_app, app_api
  WITH CHECK (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
    AND app.is_member_of(school_id)
    AND app.has_current_permission('academics.assign_students')
  );

CREATE POLICY student_enrolments_school_admin_update ON public.student_enrolments
  FOR UPDATE TO kidstech_app, app_api
  USING (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
    AND app.is_member_of(school_id)
    AND app.has_current_permission('academics.assign_students')
  )
  WITH CHECK (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
    AND app.is_member_of(school_id)
    AND app.has_current_permission('academics.assign_students')
  );

-- Course associations expose only active courses to enrolled students and
-- subject teachers; assignment changes belong to School Admins.
DROP POLICY IF EXISTS class_courses_scoped_select ON public.class_courses;
DROP POLICY IF EXISTS class_courses_school_admin_insert ON public.class_courses;
DROP POLICY IF EXISTS class_courses_school_admin_update ON public.class_courses;
DROP POLICY IF EXISTS class_courses_school_admin_delete ON public.class_courses;
CREATE POLICY class_courses_scoped_select ON public.class_courses
  FOR SELECT TO kidstech_app, app_api
  USING (
    (
      app.current_role_key() = 'school_admin'
      AND school_id = app.current_school_id()
      AND app.is_member_of(school_id)
      AND (
        app.has_current_permission('academics.view')
        OR app.has_current_permission('academics.courses.edit')
        OR app.has_current_permission('academics.assign_teachers')
      )
    )
    OR (
      app.current_role_key() = 'student'
      AND status = 'active'
      AND (
        app.has_current_permission('student.courses.view')
        OR app.has_current_permission('student.timetable.view')
      )
      AND EXISTS (
        SELECT 1
          FROM public.student_enrolments AS enrolment
         WHERE enrolment.school_id = class_courses.school_id
           AND enrolment.class_id = class_courses.class_id
           AND enrolment.student_id = app.current_user_id()
           AND enrolment.status = 'active'
      )
    )
    OR (
      app.current_role_key() = 'teacher'
      AND school_id = app.current_school_id()
      AND status = 'active'
      AND app.has_current_permission('teacher.subjects.view')
      AND EXISTS (
        SELECT 1
          FROM public.teacher_assignments AS assignment
         WHERE assignment.teacher_id = app.current_user_id()
           AND assignment.school_id = class_courses.school_id
           AND assignment.role_type = 'subject_teacher'
           AND assignment.course_id = class_courses.course_id
           AND (assignment.class_id IS NULL OR assignment.class_id = class_courses.class_id)
      )
    )
  );

CREATE POLICY class_courses_school_admin_insert ON public.class_courses
  FOR INSERT TO kidstech_app, app_api
  WITH CHECK (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
    AND app.is_member_of(school_id)
    AND app.has_current_permission('academics.courses.edit')
  );

CREATE POLICY class_courses_school_admin_update ON public.class_courses
  FOR UPDATE TO kidstech_app, app_api
  USING (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
    AND app.is_member_of(school_id)
    AND app.has_current_permission('academics.courses.edit')
  )
  WITH CHECK (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
    AND app.is_member_of(school_id)
    AND app.has_current_permission('academics.courses.edit')
  );

CREATE POLICY class_courses_school_admin_delete ON public.class_courses
  FOR DELETE TO kidstech_app, app_api
  USING (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
    AND app.is_member_of(school_id)
    AND app.has_current_permission('academics.courses.edit')
  );

-- Teacher assignment reads/writes are limited to the assigned teacher or
-- School Admins with the specific teacher-assignment capability.
DROP POLICY IF EXISTS teacher_assignments_scoped_select ON public.teacher_assignments;
DROP POLICY IF EXISTS teacher_assignments_school_admin_insert ON public.teacher_assignments;
DROP POLICY IF EXISTS teacher_assignments_school_admin_delete ON public.teacher_assignments;
CREATE POLICY teacher_assignments_scoped_select ON public.teacher_assignments
  FOR SELECT TO kidstech_app, app_api
  USING (
    (
      app.current_role_key() = 'teacher'
      AND teacher_id = app.current_user_id()
      AND school_id = app.current_school_id()
      AND (
        (role_type = 'class_teacher'
          AND app.has_current_permission('teacher.class.view'))
        OR
        (role_type = 'subject_teacher'
          AND app.has_current_permission('teacher.subjects.view'))
      )
    )
    OR (
      app.current_role_key() = 'school_admin'
      AND school_id = app.current_school_id()
      AND app.is_member_of(school_id)
      AND app.has_current_permission('academics.assign_teachers')
    )
  );

CREATE POLICY teacher_assignments_school_admin_insert ON public.teacher_assignments
  FOR INSERT TO kidstech_app, app_api
  WITH CHECK (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
    AND app.is_member_of(school_id)
    AND app.has_current_permission('academics.assign_teachers')
  );

CREATE POLICY teacher_assignments_school_admin_delete ON public.teacher_assignments
  FOR DELETE TO kidstech_app, app_api
  USING (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
    AND app.is_member_of(school_id)
    AND app.has_current_permission('academics.assign_teachers')
  );

-- A School Admin's existing academic directory route reads membership rows
-- only for students/teachers it is authorized to manage or view.
DROP POLICY IF EXISTS p_school_admin_memberships_directory ON public.school_memberships;
CREATE POLICY p_school_admin_memberships_directory ON public.school_memberships
  FOR SELECT TO kidstech_app, app_api
  USING (
    school_id = app.current_school_id()
    AND app.current_role_key() = 'school_admin'
    AND EXISTS (
      SELECT 1
        FROM public.roles AS role
       WHERE role.id = school_memberships.role_id
         AND (
           (role.key = 'student'
             AND (
               app.has_current_permission('students.view')
               OR app.has_current_permission('academics.assign_students')
             ))
           OR
           (role.key = 'teacher'
             AND app.has_current_permission('academics.assign_teachers'))
         )
    )
  );

-- The timetable route needs the assigned Teacher's name even when the Student
-- has no messaging-directory permission. It reveals only published timetable
-- Teachers from the Student's active class in the selected school.
DROP POLICY IF EXISTS p_users_student_timetable_teacher_directory ON public.users;
CREATE POLICY p_users_student_timetable_teacher_directory ON public.users
  FOR SELECT TO kidstech_app, app_api
  USING (
    app.current_role_key() = 'student'
    AND app.has_current_permission('student.timetable.view')
    AND users.school_id = app.current_school_id()
    AND users.role = 'teacher'
    AND users.status = 'active'
    AND EXISTS (
      SELECT 1
        FROM public.student_enrolments AS enrolment
        JOIN public.timetable_entries AS entry
          ON entry.school_id = enrolment.school_id
         AND entry.class_id = enrolment.class_id
         AND entry.status = 'published'
       WHERE enrolment.school_id = app.current_school_id()
         AND enrolment.student_id = app.current_user_id()
         AND enrolment.status = 'active'
         AND entry.teacher_id = users.id
    )
  );

-- Messaging visibility is conversation-participant scoped for school users
-- and Platform Admins. Platform Admins require the existing school-access
-- override and receive no direct visibility into non-participating conversations.
DROP POLICY IF EXISTS p_platform_school_access ON public.conversations;
DROP POLICY IF EXISTS p_platform_school_access ON public.conversation_participants;
DROP POLICY IF EXISTS p_platform_school_access ON public.messages;
DROP POLICY IF EXISTS conversations_participant_select ON public.conversations;
DROP POLICY IF EXISTS conversations_participant_insert ON public.conversations;
DROP POLICY IF EXISTS conversations_participant_touch ON public.conversations;
DROP POLICY IF EXISTS conversation_participants_member_select ON public.conversation_participants;
DROP POLICY IF EXISTS conversation_participants_creator_insert ON public.conversation_participants;
DROP POLICY IF EXISTS conversation_participants_own_state_update ON public.conversation_participants;
DROP POLICY IF EXISTS messages_participant_select ON public.messages;
DROP POLICY IF EXISTS messages_participant_insert ON public.messages;

CREATE POLICY conversations_participant_select ON public.conversations
  FOR SELECT TO kidstech_app, app_api, kidstech_platform
  USING (
    app.is_current_conversation_participant(id, school_id)
    AND (
      app.has_platform_school_permission(school_id, 'platform.school.access')
      OR
      (app.current_role_key() IN ('student', 'teacher', 'school_admin')
        AND (
          app.has_current_permission('messages.view')
          OR app.has_current_permission('messages.send')
        ))
    )
    OR (
      app.is_current_conversation_creator(id, school_id)
      AND (
        app.has_platform_school_permission(school_id, 'platform.school.access')
        OR
        (app.current_role_key() IN ('student', 'teacher', 'school_admin')
          AND app.has_current_permission('messages.send'))
      )
    )
  );

CREATE POLICY conversations_participant_insert ON public.conversations
  FOR INSERT TO kidstech_app, app_api, kidstech_platform
  WITH CHECK (
    created_by_id = app.current_user_id()
    AND (
      (created_by_type = 'platform_admin'
        AND school_id = app.current_school_id()
        AND app.has_platform_school_permission(school_id, 'platform.school.access'))
      OR
      (created_by_type IN ('student', 'teacher', 'school_admin')
        AND created_by_type = app.current_role_key()
        AND school_id = app.current_school_id()
        AND app.is_member_of(school_id)
        AND app.has_current_permission('messages.send'))
    )
  );

CREATE POLICY conversations_participant_touch ON public.conversations
  FOR UPDATE TO kidstech_app, app_api, kidstech_platform
  USING (
    app.is_current_conversation_participant(id, school_id)
    AND (
      app.has_platform_school_permission(school_id, 'platform.school.access')
      OR
      (app.current_role_key() IN ('student', 'teacher', 'school_admin')
        AND app.has_current_permission('messages.send'))
    )
  )
  WITH CHECK (
    app.is_current_conversation_participant(id, school_id)
    AND (
      app.has_platform_school_permission(school_id, 'platform.school.access')
      OR
      (app.current_role_key() IN ('student', 'teacher', 'school_admin')
        AND app.has_current_permission('messages.send'))
    )
  );

CREATE POLICY conversation_participants_member_select ON public.conversation_participants
  FOR SELECT TO kidstech_app, app_api, kidstech_platform
  USING (
    app.is_current_conversation_participant(conversation_id, school_id)
    AND (
      app.has_platform_school_permission(school_id, 'platform.school.access')
      OR
      (app.current_role_key() IN ('student', 'teacher', 'school_admin')
        AND (
          app.has_current_permission('messages.view')
          OR app.has_current_permission('messages.manage')
          OR (
            participant_type = app.current_role_key()
            AND participant_id = app.current_user_id()
            AND app.has_current_permission('messages.send')
          )
        ))
    )
  );

CREATE POLICY conversation_participants_creator_insert ON public.conversation_participants
  FOR INSERT TO kidstech_app, app_api, kidstech_platform
  WITH CHECK (
    app.is_current_conversation_creator(conversation_id, school_id)
    AND app.is_active_school_participant(school_id, participant_id, participant_type)
  );

CREATE POLICY conversation_participants_own_state_update ON public.conversation_participants
  FOR UPDATE TO kidstech_app, app_api, kidstech_platform
  USING (
    app.is_current_conversation_participant(conversation_id, school_id)
    AND participant_id = app.current_user_id()
    AND (
      (participant_type = 'platform_admin'
        AND school_id = app.current_school_id()
        AND app.has_platform_school_permission(school_id, 'platform.school.access'))
      OR
      (participant_type = app.current_role_key()
        AND app.current_role_key() IN ('student', 'teacher', 'school_admin')
        AND (
          app.has_current_permission('messages.view')
          OR app.has_current_permission('messages.manage')
        ))
    )
  )
  WITH CHECK (
    app.is_current_conversation_participant(conversation_id, school_id)
    AND participant_id = app.current_user_id()
    AND (
      (participant_type = 'platform_admin'
        AND school_id = app.current_school_id()
        AND app.has_platform_school_permission(school_id, 'platform.school.access'))
      OR
      (participant_type = app.current_role_key()
        AND app.current_role_key() IN ('student', 'teacher', 'school_admin')
        AND (
          app.has_current_permission('messages.view')
          OR app.has_current_permission('messages.manage')
        ))
    )
  );

CREATE POLICY messages_participant_select ON public.messages
  FOR SELECT TO kidstech_app, app_api, kidstech_platform
  USING (
    app.is_current_conversation_participant(conversation_id, school_id)
    AND (
      app.has_platform_school_permission(school_id, 'platform.school.access')
      OR
      (app.current_role_key() IN ('student', 'teacher', 'school_admin')
        AND app.has_current_permission('messages.view'))
      OR
      (sender_type = app.current_role_key()
        AND sender_id = app.current_user_id()
        AND app.has_current_permission('messages.send'))
    )
  );

CREATE POLICY messages_participant_insert ON public.messages
  FOR INSERT TO kidstech_app, app_api, kidstech_platform
  WITH CHECK (
    sender_id = app.current_user_id()
    AND app.is_current_conversation_participant(conversation_id, school_id)
    AND (
      (sender_type = 'platform_admin'
        AND school_id = app.current_school_id()
        AND app.has_platform_school_permission(school_id, 'platform.school.access'))
      OR
      (sender_type IN ('student', 'teacher', 'school_admin')
        AND sender_type = app.current_role_key()
        AND school_id = app.current_school_id()
        AND app.is_member_of(school_id)
        AND app.has_current_permission('messages.send'))
    )
  );

-- Keep participant state transitions in the caller's security context.
CREATE OR REPLACE FUNCTION app.guard_conversation_participant_state()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  platform_access BOOLEAN;
BEGIN
  platform_access := OLD.school_id = app.current_school_id()
    AND app.has_platform_school_permission(OLD.school_id, 'platform.school.access');
  IF NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
     OR NEW.school_id IS DISTINCT FROM OLD.school_id
     OR NEW.participant_type IS DISTINCT FROM OLD.participant_type
     OR NEW.participant_id IS DISTINCT FROM OLD.participant_id
     OR NEW.school_user_id IS DISTINCT FROM OLD.school_user_id
     OR NEW.platform_admin_id IS DISTINCT FROM OLD.platform_admin_id
     OR NEW.joined_at IS DISTINCT FROM OLD.joined_at THEN
    RAISE EXCEPTION 'Conversation participant identity is immutable.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT platform_access THEN
    IF NEW.last_read_at IS DISTINCT FROM OLD.last_read_at
       AND NOT app.has_current_permission('messages.view') THEN
      RAISE EXCEPTION 'Viewing messages is required to change read state.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.archived_at IS DISTINCT FROM OLD.archived_at
       OR NEW.starred_at IS DISTINCT FROM OLD.starred_at THEN
      IF NOT app.has_current_permission('messages.manage') THEN
        RAISE EXCEPTION 'Managing messages is required to change archive or star state.'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION app.guard_conversation_participant_state() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.guard_conversation_participant_state()
  TO kidstech_app, app_api, kidstech_platform;
DROP TRIGGER IF EXISTS conversation_participant_state_guard ON public.conversation_participants;
CREATE TRIGGER conversation_participant_state_guard
  BEFORE UPDATE ON public.conversation_participants
  FOR EACH ROW EXECUTE FUNCTION app.guard_conversation_participant_state();

-- School Admin directory access is limited to the active memberships in its
-- school. No Platform Admin direct school-table policies are added.
CREATE OR REPLACE FUNCTION app.assign_teacher(
  p_teacher_id UUID,
  p_school_id UUID,
  p_class_id UUID,
  p_is_class_teacher BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
DECLARE
  teacher_role_id UUID;
  previous_school_id UUID;
  previous_class_id UUID;
  previous_membership_id UUID;
  global_membership_id UUID;
  prior_assignment_scope TEXT := 'none';
  prior_assignment_in_other_school BOOLEAN := FALSE;
  assignment_count INT := 0;
  acting_admin_id UUID := app.current_user_id();
BEGIN
  IF acting_admin_id IS NULL OR NOT EXISTS (
    SELECT 1
      FROM public.users AS account
      JOIN public.school_memberships AS membership
        ON membership.user_id = account.id
      JOIN public.roles AS role
        ON role.id = membership.role_id
     WHERE account.id = acting_admin_id
       AND account.role = 'platform_admin'
       AND account.status = 'active'
       AND membership.school_id IS NULL
       AND membership.status = 'active'
       AND role.key = 'platform_admin'
  ) THEN
    RAISE EXCEPTION 'An authenticated active Platform Admin context is required.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.users
     WHERE id = p_teacher_id
       AND role = 'teacher'
       AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Teacher account not found or inactive.'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_school_id IS NOT NULL THEN
    IF NOT app.has_platform_school_permission(p_school_id, 'platform.school.academic.manage') THEN
      RAISE EXCEPTION 'This Platform Admin is not authorized to manage academic assignments in the selected school.'
        USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.schools
       WHERE id = p_school_id AND status = 'active'
    ) THEN
      RAISE EXCEPTION 'Select an active school.'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT COUNT(*)::INT
      INTO assignment_count
      FROM public.teacher_assignments AS assignment
     WHERE assignment.teacher_id = p_teacher_id
       AND assignment.role_type = 'class_teacher'
       AND app.has_platform_school_permission(
         assignment.school_id,
         'platform.school.academic.manage'
       );

    IF assignment_count = 0 THEN
      IF EXISTS (
        SELECT 1
          FROM public.teacher_assignments AS assignment
         WHERE assignment.teacher_id = p_teacher_id
           AND assignment.role_type = 'class_teacher'
      ) THEN
        RAISE EXCEPTION 'This Platform Admin is not authorized to manage the teacher assignment.'
          USING ERRCODE = '42501';
      END IF;
      RETURN;
    END IF;

    IF assignment_count > 1 THEN
      RAISE EXCEPTION 'This teacher has assignments in multiple authorized schools. Select a school to unassign explicitly.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  SELECT assignment.school_id, assignment.class_id
    INTO previous_school_id, previous_class_id
    FROM public.teacher_assignments AS assignment
   WHERE assignment.teacher_id = p_teacher_id
     AND assignment.role_type = 'class_teacher'
     AND (
       (p_school_id IS NOT NULL AND assignment.school_id = p_school_id)
       OR
       (p_school_id IS NULL
         AND app.has_platform_school_permission(
           assignment.school_id,
           'platform.school.academic.manage'
         ))
     )
   ORDER BY assignment.assigned_at DESC NULLS LAST
   LIMIT 1;

  IF previous_school_id IS NOT NULL THEN
    prior_assignment_scope := CASE
      WHEN p_school_id IS NULL THEN 'authorized_school'
      ELSE 'selected_school'
    END;
  ELSIF p_school_id IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
        FROM public.teacher_assignments AS assignment
       WHERE assignment.teacher_id = p_teacher_id
         AND assignment.role_type = 'class_teacher'
         AND assignment.school_id IS DISTINCT FROM p_school_id
    )
      INTO prior_assignment_in_other_school;

    IF prior_assignment_in_other_school THEN
      prior_assignment_scope := 'other_school';
    END IF;
  END IF;

  IF p_school_id IS NULL AND previous_school_id IS NULL THEN
    RAISE EXCEPTION 'The prior assignment is not available in an authorized school.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT app.has_platform_school_permission(
    COALESCE(p_school_id, previous_school_id),
    'platform.school.academic.manage'
  ) THEN
    RAISE EXCEPTION 'This Platform Admin is not authorized to manage academic assignments in the selected school.'
      USING ERRCODE = '42501';
  END IF;

  IF p_is_class_teacher AND (
    p_school_id IS NULL OR p_class_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.classes
       WHERE id = p_class_id AND school_id = p_school_id
    )
  ) THEN
    RAISE EXCEPTION 'A Class Teacher must be assigned to a class in the selected school.'
      USING ERRCODE = '23514';
  END IF;

  IF NOT p_is_class_teacher AND p_class_id IS NOT NULL THEN
    RAISE EXCEPTION 'A class can only be assigned to a Class Teacher.'
      USING ERRCODE = '23514';
  END IF;

  SELECT id INTO teacher_role_id
    FROM public.roles
   WHERE key = 'teacher' AND school_id IS NULL
   LIMIT 1;

  IF teacher_role_id IS NULL THEN
    RAISE EXCEPTION 'The global Teacher role is not configured.';
  END IF;

  IF p_school_id IS NULL THEN
    INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
    VALUES (p_teacher_id, NULL, teacher_role_id, 'active')
    ON CONFLICT (user_id, role_id) WHERE school_id IS NULL
    DO UPDATE SET status = 'active';
  ELSE
    INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
    VALUES (p_teacher_id, p_school_id, teacher_role_id, 'active')
    ON CONFLICT (school_id, user_id)
    DO UPDATE SET role_id = EXCLUDED.role_id, status = 'active';
  END IF;

  DELETE FROM public.teacher_assignments
   WHERE teacher_id = p_teacher_id
     AND role_type = 'class_teacher'
     AND school_id = COALESCE(p_school_id, previous_school_id);

  IF p_is_class_teacher THEN
    INSERT INTO public.teacher_assignments
      (school_id, teacher_id, role_type, class_id, assigned_at, created_at)
    VALUES (p_school_id, p_teacher_id, 'class_teacher', p_class_id, NOW(), NOW());

    UPDATE public.users
       SET school_id = p_school_id, updated_at = NOW()
     WHERE id = p_teacher_id;
  END IF;

  IF COALESCE(p_school_id, previous_school_id) IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
         FROM public.teacher_assignments AS remaining
        WHERE remaining.teacher_id = p_teacher_id
          AND remaining.school_id = COALESCE(p_school_id, previous_school_id)
     ) THEN
    SELECT membership.id INTO previous_membership_id
      FROM public.school_memberships AS membership
     WHERE membership.user_id = p_teacher_id
       AND membership.school_id = COALESCE(p_school_id, previous_school_id)
       AND membership.role_id = teacher_role_id
       AND membership.status = 'active'
     LIMIT 1;

    INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
    VALUES (p_teacher_id, NULL, teacher_role_id, 'active')
    ON CONFLICT (user_id, role_id) WHERE school_id IS NULL
    DO UPDATE SET status = 'active'
    RETURNING id INTO global_membership_id;

    IF previous_membership_id IS NOT NULL THEN
      UPDATE public.auth_sessions
         SET membership_id = global_membership_id,
             last_used_at = NOW()
       WHERE user_id = p_teacher_id
         AND membership_id = previous_membership_id
         AND revoked_at IS NULL
         AND expires_at > NOW();

      UPDATE public.school_memberships
         SET status = 'suspended'
       WHERE id = previous_membership_id;

      UPDATE public.users
         SET school_id = (
               SELECT remaining.school_id
                 FROM public.teacher_assignments AS remaining
                WHERE remaining.teacher_id = p_teacher_id
                  AND app.has_platform_school_permission(
                    remaining.school_id,
                    'platform.school.academic.manage'
                  )
                ORDER BY remaining.assigned_at DESC NULLS LAST
                LIMIT 1
             ),
             updated_at = NOW()
       WHERE id = p_teacher_id
         AND school_id = COALESCE(p_school_id, previous_school_id);
    END IF;
  END IF;

  INSERT INTO public.audit_logs (
    school_id, actor_user_id, actor_type, action, resource_type, resource_id,
    before_data, after_data
  )
  VALUES (
    COALESCE(p_school_id, previous_school_id),
    acting_admin_id,
    'platform_admin',
    'teacher.assignment.updated',
    'teacher',
    p_teacher_id,
    jsonb_build_object(
      'prior_assignment_scope', prior_assignment_scope,
      'school_id', previous_school_id,
      'class_id', previous_class_id
    ),
    jsonb_build_object(
      'school_id', p_school_id,
      'class_id', CASE WHEN p_is_class_teacher THEN p_class_id ELSE NULL END
    )
  );
END;
$function$;

ALTER FUNCTION app.assign_teacher(UUID, UUID, UUID, BOOLEAN) OWNER TO app_internal;

-- A revoked session cannot be reactivated by any application connection.
CREATE OR REPLACE FUNCTION app.prevent_session_unrevocation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $function$
BEGIN
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'A revoked session cannot be reactivated.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION app.prevent_session_unrevocation() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.prevent_session_unrevocation()
  TO kidstech_app, app_api, kidstech_platform;

DROP TRIGGER IF EXISTS auth_sessions_no_unrevoke ON public.auth_sessions;
CREATE TRIGGER auth_sessions_no_unrevoke
  BEFORE UPDATE OF revoked_at ON public.auth_sessions
  FOR EACH ROW EXECUTE FUNCTION app.prevent_session_unrevocation();

DROP TRIGGER IF EXISTS school_user_sessions_no_unrevoke ON public.school_user_sessions;
CREATE TRIGGER school_user_sessions_no_unrevoke
  BEFORE UPDATE OF revoked_at ON public.school_user_sessions
  FOR EACH ROW EXECUTE FUNCTION app.prevent_session_unrevocation();

DROP TRIGGER IF EXISTS teacher_sessions_no_unrevoke ON public.teacher_sessions;
CREATE TRIGGER teacher_sessions_no_unrevoke
  BEFORE UPDATE OF revoked_at ON public.teacher_sessions
  FOR EACH ROW EXECUTE FUNCTION app.prevent_session_unrevocation();

DROP TRIGGER IF EXISTS platform_admin_sessions_no_unrevoke ON public.platform_admin_sessions;
CREATE TRIGGER platform_admin_sessions_no_unrevoke
  BEFORE UPDATE OF revoked_at ON public.platform_admin_sessions
  FOR EACH ROW EXECUTE FUNCTION app.prevent_session_unrevocation();
