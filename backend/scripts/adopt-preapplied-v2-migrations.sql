-- Adopt the already-created v2 schema stages into schema_migrations.
-- This does NOT apply M0011 or M0012. After this succeeds, npm run migrate
-- can safely apply the still-pending student-permission, M0011 and M0012 files.
--
-- Run only against the isolated test database:
-- psql -h 127.0.0.1 -p 5433 -U postgres -d kidstech_v2_test -v ON_ERROR_STOP=1 -f .\scripts\adopt-preapplied-v2-migrations.sql
--
-- This script changes only migration-ledger rows. It does not grant privileges,
-- alter policies, create functions, or modify application data.

\set ON_ERROR_STOP on
BEGIN;

DO $adopt$
DECLARE
  missing TEXT[];
  item TEXT;
  tenant_tables TEXT[] := ARRAY[
    'academic_years','classes','student_enrolments','class_courses',
    'teacher_assignments','learning_materials','assignments',
    'assignment_submissions','assignment_grades','question_banks','questions',
    'question_options','examinations','exam_questions','exam_attempts',
    'student_answers','result_records','report_cards','report_card_subjects',
    'conversations','conversation_participants','messages','notifications',
    'file_assets','school_settings'
  ];
  core_tables TEXT[] := ARRAY[
    'roles','user_profiles','school_memberships','auth_sessions','academic_years',
    'school_invitations','permissions','role_permissions','user_permission_overrides',
    'student_enrolments','teacher_assignments','learning_materials','assignments',
    'assignment_submissions','assignment_grades','question_banks','questions',
    'question_options','examinations','exam_questions','exam_attempts','student_answers',
    'result_records','report_cards','report_card_subjects','conversations',
    'conversation_participants','messages','notifications','audit_logs','file_assets',
    'school_settings','platform_settings','class_courses'
  ];
  indexes TEXT[] := ARRAY[
    'roles_platform_key_unique','roles_school_key_unique',
    'school_memberships_unassigned_role_unique','school_memberships_id_user_unique',
    'school_memberships_user_school_unique','academic_years_one_current_per_school',
    'school_invitations_pending_school_unique','school_invitations_pending_global_unique',
    'user_permission_overrides_school_unique','user_permission_overrides_global_unique',
    'courses_global_code_unique','subjects_course_code_unique','users_id_school_unique',
    'subjects_id_course_unique','classes_id_school_unique','student_enrolments_one_active_class_per_student',
    'teacher_assignments_id_school_unique','teacher_assignments_role_target_unique',
    'class_courses_school_class_course_unique'
  ];
  base_triggers TEXT[] := ARRAY[
    'questions_published_immutable_trg','question_options_published_immutable_trg',
    'assignment_maximum_reduction_trg','examinations_no_reset_to_draft_trg',
    'exam_questions_published_immutable_trg','assignment_grade_maximum_trg',
    'student_answer_marks_maximum_trg','student_answer_options_snapshot_trg',
    'learning_materials_class_subject_course_trg','assignments_class_subject_course_trg',
    'examinations_class_subject_course_trg','user_access_permissions_sync_v2'
  ];
  m0011_policies TEXT[] := ARRAY[
    'classes_scoped_select','classes_school_admin_insert','classes_school_admin_update',
    'classes_school_admin_delete','student_enrolments_scoped_select',
    'student_enrolments_school_admin_insert','student_enrolments_school_admin_update',
    'class_courses_scoped_select','class_courses_school_admin_insert',
    'class_courses_school_admin_update','class_courses_school_admin_delete',
    'teacher_assignments_scoped_select','teacher_assignments_school_admin_insert',
    'teacher_assignments_school_admin_delete','conversations_participant_select',
    'conversations_participant_insert','conversations_participant_touch',
    'conversation_participants_member_select','conversation_participants_creator_insert',
    'conversation_participants_own_state_update','messages_participant_select',
    'messages_participant_insert'
  ];
  m0011_triggers TEXT[] := ARRAY[
    'conversation_participant_state_guard','auth_sessions_no_unrevoke',
    'school_user_sessions_no_unrevoke','teacher_sessions_no_unrevoke',
    'platform_admin_sessions_no_unrevoke'
  ];
  m0011_functions TEXT[] := ARRAY[
    'app.is_current_conversation_participant(uuid,uuid)',
    'app.is_current_conversation_creator(uuid,uuid)',
    'app.is_active_school_participant(uuid,uuid,text)',
    'app.guard_conversation_participant_state()',
    'app.prevent_session_unrevocation()'
  ];
BEGIN
  IF current_database() <> 'kidstech_v2_test'
     OR inet_server_port() <> 5433
     OR NOT EXISTS (
       SELECT 1 FROM pg_roles
        WHERE rolname = current_user AND rolsuper = TRUE
     ) THEN
    RAISE EXCEPTION
      'SAFETY STOP: connect as a PostgreSQL superuser to kidstech_v2_test on port 5433.';
  END IF;

  IF to_regclass('public.schema_migrations') IS NULL THEN
    RAISE EXCEPTION 'schema_migrations is missing; no ledger changes made.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname='app_api' AND rolcanlogin=FALSE
       AND rolsuper=FALSE AND rolbypassrls=FALSE
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname='app_internal' AND rolcanlogin=FALSE
       AND rolsuper=FALSE AND rolbypassrls=TRUE
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname='kidstech_app' AND rolcanlogin=TRUE
       AND rolsuper=FALSE AND rolbypassrls=FALSE
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname='kidstech_platform' AND rolcanlogin=TRUE
       AND rolsuper=FALSE AND rolbypassrls=FALSE
  ) THEN
    RAISE EXCEPTION 'Required isolated-cluster role attributes do not match the v2 migration prerequisites.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname='citext')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname='pgcrypto')
     OR NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='app') THEN
    RAISE EXCEPTION 'M0001 extension/schema prerequisites are incomplete.';
  END IF;

  SELECT array_agg(t.name ORDER BY t.name) INTO missing
  FROM unnest(core_tables) AS t(name)
  WHERE to_regclass('public.' || t.name) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot adopt M0002-M0009; missing core tables: %',
      array_to_string(missing, ', ');
  END IF;

  SELECT array_agg(i.name ORDER BY i.name) INTO missing
  FROM unnest(indexes) AS i(name)
  WHERE to_regclass('public.' || i.name) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot adopt M0002-M0009; missing expected indexes: %',
      array_to_string(missing, ', ');
  END IF;

  SELECT array_agg(t.name ORDER BY t.name) INTO missing
  FROM unnest(tenant_tables) AS t(name)
  WHERE NOT EXISTS (
    SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='public' AND c.relname=t.name
       AND c.relrowsecurity=TRUE AND c.relforcerowsecurity=TRUE
  );
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot adopt M0010; tenant tables missing ENABLE + FORCE RLS: %',
      array_to_string(missing, ', ');
  END IF;

  -- M0010 prerequisites consumed by M0011. Their presence proves that the
  -- database has reached the pre-M0011 security stage.
  FOREACH item IN ARRAY ARRAY[
    'app.current_user_id()',
    'app.current_school_id()',
    'app.current_role_key()',
    'app.has_current_permission(text)',
    'app.is_member_of(uuid)',
    'app.has_platform_school_permission(uuid,text)',
    'app.accept_teacher_invitation(uuid,character,text,text,text)',
    'app.assign_teacher(uuid,uuid,uuid,boolean)',
    'app.resolve_auth_session(character)',
    'public.enforce_class_subject_course()',
    'public.prevent_published_question_mutation()',
    'public.prevent_assignment_maximum_reduction()',
    'public.prevent_published_exam_reset()',
    'public.prevent_published_exam_question_mutation()',
    'public.enforce_assignment_grade_maximum()',
    'public.enforce_awarded_exam_marks_maximum()',
    'public.validate_student_answer_options()',
    'public.platform_assign_teacher(uuid,uuid,uuid,boolean,uuid)',
    'public.find_teacher_session(text)',
    'public.platform_list_teachers()'
  ] LOOP
    IF to_regprocedure(item) IS NULL THEN
      RAISE EXCEPTION 'Cannot adopt M0001-M0010; required function is missing: %', item;
    END IF;
  END LOOP;

  SELECT array_agg(t.name ORDER BY t.name) INTO missing
  FROM unnest(base_triggers) AS t(name)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger tr
    WHERE tr.tgname=t.name AND NOT tr.tgisinternal
  );
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot adopt M0007-M0010; required triggers are missing: %',
      array_to_string(missing, ', ');
  END IF;

  -- M0011 must be wholly pending. A partial M0011 state is not auto-repaired.
  IF EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname='public' AND policyname = ANY(m0011_policies)
  ) OR EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE NOT tgisinternal AND tgname = ANY(m0011_triggers)
  ) OR EXISTS (
    SELECT 1 FROM unnest(m0011_functions) AS f(signature)
     WHERE to_regprocedure(f.signature) IS NOT NULL
  ) THEN
    RAISE EXCEPTION
      'M0011 objects are partially or fully present. Refusing ledger adoption; inspect the database first.';
  END IF;

  -- Confirm the legacy M0010 policies are still present on representative
  -- tenant tables. M0011 replaces these with the scoped policy set.
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname='public' AND tablename='classes' AND policyname='p_tenant'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname='public' AND tablename='conversations' AND policyname='p_tenant'
  ) THEN
    RAISE EXCEPTION
      'Expected pre-M0011 tenant policies are missing; refusing ledger adoption.';
  END IF;

  RAISE NOTICE
    'Preflight passed: adopting M0001-M0010 only. Student defaults, M0011 and M0012 remain pending.';
END;
$adopt$;

INSERT INTO public.schema_migrations (filename)
VALUES
  ('20261228_v2_m0001_extensions_and_schemas.sql'),
  ('20261228_v2_m0002_identity.sql'),
  ('20261228_v2_m0003_schools.sql'),
  ('20261228_v2_m0004_permissions.sql'),
  ('20261228_v2_m0005_catalogue.sql'),
  ('20261228_v2_m0006_academic_delivery.sql'),
  ('20261228_v2_m0007_learning_and_cbt.sql'),
  ('20261228_v2_m0008_results_comms_ops.sql'),
  ('20261228_v2_m0009_constraints.sql'),
  ('20261231_v2_m0010_rls.sql')
ON CONFLICT (filename) DO NOTHING;

COMMIT;
