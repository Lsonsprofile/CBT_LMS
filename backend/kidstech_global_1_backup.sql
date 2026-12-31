--
-- PostgreSQL database dump
--

\restrict UDd2hVghg9YXANSzTOuLMd6OhsDNKpE38sG8gcXUgB95vXxAqKNE0cjSzYkasDx

-- Dumped from database version 18.7
-- Dumped by pg_dump version 18.7

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: app; Type: SCHEMA; Schema: -; Owner: postgres
--

CREATE SCHEMA app;


ALTER SCHEMA app OWNER TO postgres;

--
-- Name: SCHEMA app; Type: COMMENT; Schema: -; Owner: postgres
--

COMMENT ON SCHEMA app IS 'KidsTech v2 security-definer helpers and session-context functions.';


--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: pg_database_owner
--

COMMENT ON SCHEMA public IS '';


--
-- Name: citext; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public;


--
-- Name: EXTENSION citext; Type: COMMENT; Schema: -; Owner: 
--

COMMENT ON EXTENSION citext IS 'data type for case-insensitive character strings';


--
-- Name: pgcrypto; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;


--
-- Name: EXTENSION pgcrypto; Type: COMMENT; Schema: -; Owner: 
--

COMMENT ON EXTENSION pgcrypto IS 'cryptographic functions';


--
-- Name: accept_teacher_invitation(uuid, character, text, text, text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.accept_teacher_invitation(p_invitation_id uuid, p_token_hash character, p_username text, p_password_hash text, p_google_sub text) RETURNS TABLE(id uuid, first_name text, last_name text, email text, username text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
DECLARE
  invitation RECORD;
  created_teacher RECORD;
BEGIN
  IF NULLIF(BTRIM(p_username), '') IS NULL
     OR (p_password_hash IS NULL AND p_google_sub IS NULL) THEN
    RAISE EXCEPTION 'A username and at least one sign-in method are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT source.id, source.first_name, source.last_name, source.email
    INTO invitation
    FROM public.teacher_invitations AS source
   WHERE source.id = p_invitation_id
     AND source.token_hash = p_token_hash
     AND source.accepted_at IS NULL
     AND source.revoked_at IS NULL
     AND source.expires_at > NOW()
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The teacher invitation is invalid or expired.'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.users (
    school_id, first_name, last_name, username, email,
    password_hash, google_sub, role, status
  )
  VALUES (
    NULL, invitation.first_name, invitation.last_name, p_username,
    invitation.email, p_password_hash, p_google_sub, 'teacher', 'active'
  )
  RETURNING users.id, users.first_name, users.last_name, users.email, users.username
    INTO created_teacher;

  PERFORM app.create_unassigned_teacher_membership(created_teacher.id, p_invitation_id);

  UPDATE public.teacher_invitations AS target_invitation
     SET accepted_at = NOW()
   WHERE target_invitation.id = p_invitation_id
     AND target_invitation.accepted_at IS NULL
     AND target_invitation.revoked_at IS NULL;

  RETURN QUERY
  SELECT created_teacher.id,
         created_teacher.first_name::TEXT,
         created_teacher.last_name::TEXT,
         created_teacher.email::TEXT,
         created_teacher.username::TEXT;
END;
$$;


ALTER FUNCTION app.accept_teacher_invitation(p_invitation_id uuid, p_token_hash character, p_username text, p_password_hash text, p_google_sub text) OWNER TO app_internal;

--
-- Name: FUNCTION accept_teacher_invitation(p_invitation_id uuid, p_token_hash character, p_username text, p_password_hash text, p_google_sub text); Type: COMMENT; Schema: app; Owner: app_internal
--

COMMENT ON FUNCTION app.accept_teacher_invitation(p_invitation_id uuid, p_token_hash character, p_username text, p_password_hash text, p_google_sub text) IS 'Atomically accepts a valid teacher invitation; uses qualified UPDATE predicates and explicit TEXT casts for its declared return columns.';


--
-- Name: assign_teacher(uuid, uuid, uuid, boolean); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.assign_teacher(p_teacher_id uuid, p_school_id uuid, p_class_id uuid, p_is_class_teacher boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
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
$$;


ALTER FUNCTION app.assign_teacher(p_teacher_id uuid, p_school_id uuid, p_class_id uuid, p_is_class_teacher boolean) OWNER TO app_internal;

--
-- Name: auth_session_exists(character); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.auth_session_exists(p_token_hash character) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.auth_sessions AS session
    WHERE session.refresh_token_hash = p_token_hash
  )
$$;


ALTER FUNCTION app.auth_session_exists(p_token_hash character) OWNER TO app_internal;

--
-- Name: create_platform_catalogue_course(text, text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.create_platform_catalogue_course(p_name text, p_description text) RETURNS TABLE(id uuid, name text, course_code text, description text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
BEGIN
  IF NOT app.has_platform_permission('platform.catalogue.manage') THEN
    RAISE EXCEPTION 'Platform catalogue permission required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  INSERT INTO public.courses AS created_course (name, description)
  VALUES (p_name, COALESCE(p_description, ''))
  RETURNING created_course.id,
            created_course.name::TEXT,
            created_course.code::TEXT,
            created_course.description::TEXT;
END;
$$;


ALTER FUNCTION app.create_platform_catalogue_course(p_name text, p_description text) OWNER TO app_internal;

--
-- Name: create_platform_catalogue_subject(uuid, text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.create_platform_catalogue_subject(p_course_id uuid, p_name text) RETURNS TABLE(id uuid, course_id uuid, name text, subject_code text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
BEGIN
  IF NOT app.has_platform_permission('platform.catalogue.manage') THEN
    RAISE EXCEPTION 'Platform catalogue manage permission required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  INSERT INTO public.subjects AS created_subject (course_id, name)
  SELECT course.id, p_name
  FROM public.courses AS course
  WHERE course.id = p_course_id
    AND course.status = 'active'
  RETURNING created_subject.id,
            created_subject.course_id,
            created_subject.name::TEXT,
            created_subject.code::TEXT;
END;
$$;


ALTER FUNCTION app.create_platform_catalogue_subject(p_course_id uuid, p_name text) OWNER TO app_internal;

--
-- Name: create_platform_school_class(uuid, text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.create_platform_school_class(p_school_id uuid, p_name text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
DECLARE
  created_class RECORD;
BEGIN
  IF NOT app.has_platform_school_permission(p_school_id, 'platform.school.academic.manage') THEN
    RAISE EXCEPTION 'This Platform Admin is not authorized to manage academic records in the selected school.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.schools
     WHERE id = p_school_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Select an active school.'
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.classes (school_id, name)
  VALUES (p_school_id, p_name)
  RETURNING id, name INTO created_class;

  INSERT INTO public.audit_logs (
    school_id, actor_user_id, actor_type, action, resource_type, resource_id,
    before_data, after_data
  )
  VALUES (
    p_school_id, app.current_user_id(), 'platform_admin',
    'class.created', 'class', created_class.id,
    '{}'::jsonb, jsonb_build_object('name', created_class.name)
  );

  RETURN jsonb_build_object('id', created_class.id, 'name', created_class.name);
END;
$$;


ALTER FUNCTION app.create_platform_school_class(p_school_id uuid, p_name text) OWNER TO app_internal;

--
-- Name: create_unassigned_teacher_membership(uuid, uuid); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.create_unassigned_teacher_membership(p_user_id uuid, p_invitation_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
DECLARE
  created_membership_id UUID;
  invited_email TEXT;
BEGIN
  -- Bind provisioning to a live invitation for this exact teacher identity.
  SELECT invitation.email
    INTO invited_email
    FROM public.teacher_invitations AS invitation
   WHERE invitation.id = p_invitation_id
     AND invitation.accepted_at IS NULL
     AND invitation.revoked_at IS NULL
     AND invitation.expires_at > NOW();

  IF invited_email IS NULL OR NOT EXISTS (
    SELECT 1
      FROM public.users AS account
     WHERE account.id = p_user_id
       AND account.role = 'teacher'
       AND account.school_id IS NULL
       AND account.status = 'active'
       AND LOWER(account.email) = LOWER(invited_email)
  ) THEN
    RAISE EXCEPTION 'A matching active teacher invitation is required.'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
  SELECT account.id, NULL, role.id, 'active'
    FROM public.users AS account
    JOIN public.roles AS role
      ON role.key = 'teacher'
     AND role.school_id IS NULL
   WHERE account.id = p_user_id
     AND account.role = 'teacher'
     AND account.school_id IS NULL
     AND account.status = 'active'
  ON CONFLICT DO NOTHING
  RETURNING id INTO created_membership_id;

  IF created_membership_id IS NULL THEN
    SELECT membership.id INTO created_membership_id
      FROM public.school_memberships AS membership
      JOIN public.roles AS role ON role.id = membership.role_id
     WHERE membership.user_id = p_user_id
       AND membership.school_id IS NULL
       AND role.key = 'teacher'
       AND membership.status = 'active'
     LIMIT 1;
  END IF;

  IF created_membership_id IS NULL THEN
    RAISE EXCEPTION 'Cannot provision an unassigned teacher membership for user %.', p_user_id;
  END IF;
  RETURN created_membership_id;
END;
$$;


ALTER FUNCTION app.create_unassigned_teacher_membership(p_user_id uuid, p_invitation_id uuid) OWNER TO app_internal;

--
-- Name: current_email(); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.current_email() RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  SELECT account.email::TEXT
    FROM public.users AS account
   WHERE account.id = app.current_user_id()
   LIMIT 1
$$;


ALTER FUNCTION app.current_email() OWNER TO app_internal;

--
-- Name: current_role_key(); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.current_role_key() RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  SELECT role.key
    FROM public.school_memberships AS membership
    JOIN public.roles AS role ON role.id = membership.role_id
    JOIN public.users AS account ON account.id = membership.user_id
   WHERE membership.id =
         NULLIF(current_setting('app.current_membership_id', TRUE), '')::UUID
     AND membership.user_id = app.current_user_id()
     AND membership.school_id IS NOT DISTINCT FROM app.current_school_id()
     AND membership.status = 'active'
     AND account.status = 'active'
     AND (
       membership.school_id IS NULL
       OR EXISTS (
         SELECT 1 FROM public.schools AS school
          WHERE school.id = membership.school_id
            AND school.status = 'active'
       )
     )
   LIMIT 1
$$;


ALTER FUNCTION app.current_role_key() OWNER TO app_internal;

--
-- Name: FUNCTION current_role_key(); Type: COMMENT; Schema: app; Owner: app_internal
--

COMMENT ON FUNCTION app.current_role_key() IS 'Returns the role key from the verified active school_memberships row for this transaction.';


--
-- Name: current_school_id(); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.current_school_id() RETURNS uuid
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID
$$;


ALTER FUNCTION app.current_school_id() OWNER TO app_internal;

--
-- Name: current_user_id(); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.current_user_id() RETURNS uuid
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT NULLIF(current_setting('app.current_user_id', TRUE), '')::UUID
$$;


ALTER FUNCTION app.current_user_id() OWNER TO app_internal;

--
-- Name: find_student_login_account(uuid, text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.find_student_login_account(p_school_id uuid, p_username text) RETURNS TABLE(id uuid, first_name text, middle_name text, last_name text, username text, email text, password_hash text, google_sub text, auth_method text, role text, status text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  SELECT account.id, account.first_name::TEXT, account.middle_name::TEXT,
         account.last_name::TEXT, account.username::TEXT, account.email::TEXT,
         account.password_hash::TEXT, account.google_sub::TEXT,
         account.auth_method::TEXT, account.role::TEXT, account.status::TEXT
    FROM public.users AS account
    JOIN public.schools AS school
      ON school.id = account.school_id
     AND school.status = 'active'
   WHERE account.school_id = p_school_id
     AND account.role = 'student'
     AND LOWER(account.username) = LOWER(BTRIM(p_username))
   LIMIT 1
$$;


ALTER FUNCTION app.find_student_login_account(p_school_id uuid, p_username text) OWNER TO app_internal;

--
-- Name: get_platform_examination_overview(); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.get_platform_examination_overview() RETURNS TABLE(school_id uuid, school_name text, examination_count bigint, active_examinations bigint, attempt_count bigint, submitted_attempts bigint)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
BEGIN
  IF NOT app.has_platform_permission('platform.school_oversight.view') THEN
    RAISE EXCEPTION 'Platform examination oversight permission required.'
      USING ERRCODE='42501';
  END IF;

  RETURN QUERY
  SELECT school.id,school.name::TEXT,
    COUNT(DISTINCT examination.id),
    COUNT(DISTINCT examination.id) FILTER(WHERE examination.status IN ('published','in_progress')),
    COUNT(DISTINCT attempt.id),
    COUNT(DISTINCT attempt.id) FILTER(WHERE attempt.status IN ('submitted','auto_submitted','graded'))
  FROM public.schools school
  LEFT JOIN public.examinations examination ON examination.school_id=school.id
  LEFT JOIN public.exam_attempts attempt
    ON attempt.examination_id=examination.id AND attempt.school_id=school.id
  WHERE school.status='active'
  GROUP BY school.id,school.name
  ORDER BY school.name;
END;
$$;


ALTER FUNCTION app.get_platform_examination_overview() OWNER TO app_internal;

--
-- Name: get_platform_school_assignments(uuid); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.get_platform_school_assignments(p_school_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
BEGIN
  IF NOT app.has_platform_school_permission(p_school_id, 'platform.school.access') THEN
    RAISE EXCEPTION 'This Platform Admin is not authorized to access the selected school.'
      USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'classId', assignment.class_id,
      'className', assignment.class_name,
      'courseId', assignment.course_id,
      'courseName', assignment.course_name,
      'courseCode', assignment.course_code,
      'studentCount', assignment.student_count,
      'assignedAt', assignment.assigned_at
    ) ORDER BY assignment.class_name, assignment.course_name)
    FROM (
      SELECT class_course.class_id, class.name AS class_name,
             class_course.course_id, course.name AS course_name,
             course.code AS course_code,
             COUNT(DISTINCT enrolment.student_id)::int AS student_count,
             class_course.assigned_at
      FROM public.class_courses AS class_course
      JOIN public.classes AS class
        ON class.id = class_course.class_id
       AND class.school_id = class_course.school_id
      JOIN public.courses AS course
        ON course.id = class_course.course_id
       AND course.status = 'active'
      LEFT JOIN public.student_enrolments AS enrolment
        ON enrolment.class_id = class_course.class_id
       AND enrolment.school_id = class_course.school_id
       AND enrolment.status = 'active'
      WHERE class_course.school_id = p_school_id
        AND class_course.status = 'active'
      GROUP BY class_course.class_id, class.name, class_course.course_id,
               course.name, course.code, class_course.assigned_at
    ) AS assignment
  ), '[]'::jsonb);
END;
$$;


ALTER FUNCTION app.get_platform_school_assignments(p_school_id uuid) OWNER TO app_internal;

--
-- Name: get_platform_school_classes(uuid); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.get_platform_school_classes(p_school_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
BEGIN
  IF NOT app.has_platform_school_permission(p_school_id, 'platform.school.access') THEN
    RAISE EXCEPTION 'This Platform Admin is not authorized to access the selected school.'
      USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', class.id,
      'name', class.name,
      'studentCount', class.student_count
    ) ORDER BY class.name)
    FROM (
      SELECT class.id, class.name,
             COUNT(DISTINCT enrolment.student_id)::int AS student_count
      FROM public.classes AS class
      LEFT JOIN public.student_enrolments AS enrolment
        ON enrolment.class_id = class.id
       AND enrolment.school_id = class.school_id
       AND enrolment.status = 'active'
      WHERE class.school_id = p_school_id
      GROUP BY class.id, class.name
    ) AS class
  ), '[]'::jsonb);
END;
$$;


ALTER FUNCTION app.get_platform_school_classes(p_school_id uuid) OWNER TO app_internal;

--
-- Name: get_platform_school_courses(uuid); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.get_platform_school_courses(p_school_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
BEGIN
  IF NOT app.has_platform_school_permission(p_school_id, 'platform.school.access') THEN
    RAISE EXCEPTION 'This Platform Admin is not authorized to access the selected school.'
      USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', course.id,
      'name', course.name,
      'courseCode', course.code,
      'description', course.description
    ) ORDER BY course.name)
    FROM public.courses AS course
    WHERE course.status = 'active'
  ), '[]'::jsonb);
END;
$$;


ALTER FUNCTION app.get_platform_school_courses(p_school_id uuid) OWNER TO app_internal;

--
-- Name: get_staff_login_account(uuid, uuid, text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.get_staff_login_account(p_user_id uuid, p_school_id uuid, p_role text) RETURNS TABLE(id uuid, first_name text, middle_name text, last_name text, username text, email text, password_hash text, google_sub text, auth_method text, role text, status text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  SELECT account.id, account.first_name::TEXT, account.middle_name::TEXT,
         account.last_name::TEXT, account.username::TEXT, account.email::TEXT,
         account.password_hash::TEXT, account.google_sub::TEXT,
         account.auth_method::TEXT, account.role::TEXT, account.status::TEXT
    FROM public.users AS account
    JOIN public.schools AS school
      ON school.id = account.school_id
     AND school.status = 'active'
   WHERE account.id = p_user_id
     AND account.school_id = p_school_id
     AND account.role = p_role
     AND p_role IN ('teacher', 'school_admin')
   LIMIT 1
$$;


ALTER FUNCTION app.get_staff_login_account(p_user_id uuid, p_school_id uuid, p_role text) OWNER TO app_internal;

--
-- Name: get_unassigned_school_admin_login_account(uuid); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.get_unassigned_school_admin_login_account(p_user_id uuid) RETURNS TABLE(id uuid, first_name text, middle_name text, last_name text, username text, email text, password_hash text, google_sub text, auth_method text, role text, status text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  SELECT account.id, account.first_name::TEXT, account.middle_name::TEXT,
         account.last_name::TEXT, account.username::TEXT, account.email::TEXT,
         account.password_hash::TEXT, account.google_sub::TEXT,
         account.auth_method::TEXT, account.role::TEXT, account.status::TEXT
    FROM public.users AS account
    JOIN public.school_memberships AS membership
      ON membership.user_id = account.id
     AND membership.school_id IS NULL
     AND membership.status = 'active'
    JOIN public.roles AS role
      ON role.id = membership.role_id
     AND role.key = 'school_admin'
     AND role.school_id IS NULL
   WHERE account.id = p_user_id
     AND account.school_id IS NULL
     AND account.role = 'school_admin'
     AND account.status = 'active'
   LIMIT 1
$$;


ALTER FUNCTION app.get_unassigned_school_admin_login_account(p_user_id uuid) OWNER TO app_internal;

--
-- Name: guard_conversation_participant_state(); Type: FUNCTION; Schema: app; Owner: postgres
--

CREATE FUNCTION app.guard_conversation_participant_state() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'app'
    AS $$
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
$$;


ALTER FUNCTION app.guard_conversation_participant_state() OWNER TO postgres;

--
-- Name: has_current_permission(text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.has_current_permission(p_permission_key text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  SELECT COALESCE((
    SELECT CASE
             WHEN permission_override.effect = 'deny' THEN FALSE
             WHEN permission_override.effect = 'allow' THEN TRUE
             ELSE role_permission.permission_id IS NOT NULL
           END
      FROM public.school_memberships AS membership
      JOIN public.users AS account ON account.id = membership.user_id
      JOIN public.roles AS role ON role.id = membership.role_id
      JOIN public.permissions AS permission ON permission.key = p_permission_key
      LEFT JOIN public.role_permissions AS role_permission
        ON role_permission.role_id = membership.role_id
       AND role_permission.permission_id = permission.id
      LEFT JOIN public.user_permission_overrides AS permission_override
        ON permission_override.user_id = membership.user_id
       AND permission_override.school_id IS NOT DISTINCT FROM membership.school_id
       AND permission_override.permission_id = permission.id
     WHERE membership.id =
           NULLIF(current_setting('app.current_membership_id', TRUE), '')::UUID
       AND membership.user_id = app.current_user_id()
       AND membership.school_id IS NOT DISTINCT FROM app.current_school_id()
       AND membership.status = 'active'
       AND account.status = 'active'
     LIMIT 1
  ), FALSE)
$$;


ALTER FUNCTION app.has_current_permission(p_permission_key text) OWNER TO app_internal;

--
-- Name: has_platform_permission(text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.has_platform_permission(p_permission_key text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  SELECT COALESCE((
    SELECT CASE
      WHEN permission_override.effect = 'deny' THEN FALSE
      WHEN permission_override.effect = 'allow' THEN TRUE
      ELSE role_permission.permission_id IS NOT NULL
    END
    FROM public.school_memberships AS membership
    JOIN public.users AS account
      ON account.id = membership.user_id
    JOIN public.roles AS role
      ON role.id = membership.role_id
    JOIN public.permissions AS permission
      ON permission.key = p_permission_key
    LEFT JOIN public.role_permissions AS role_permission
      ON role_permission.role_id = membership.role_id
     AND role_permission.permission_id = permission.id
    LEFT JOIN public.user_permission_overrides AS permission_override
      ON permission_override.user_id = membership.user_id
     AND permission_override.school_id IS NULL
     AND permission_override.permission_id = permission.id
    WHERE membership.user_id = app.current_user_id()
      AND membership.school_id IS NULL
      AND membership.status = 'active'
      AND role.key = 'platform_admin'
      AND account.role = 'platform_admin'
      AND account.status = 'active'
    LIMIT 1
  ), FALSE)
$$;


ALTER FUNCTION app.has_platform_permission(p_permission_key text) OWNER TO app_internal;

--
-- Name: has_platform_school_permission(uuid, text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.has_platform_school_permission(p_school_id uuid, p_permission_key text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  SELECT COALESCE((
    SELECT permission_override.effect = 'allow'
    FROM public.school_memberships AS membership
    JOIN public.users AS account
      ON account.id = membership.user_id
    JOIN public.roles AS role
      ON role.id = membership.role_id
    JOIN public.permissions AS permission
      ON permission.key = p_permission_key
    JOIN public.schools AS school
      ON school.id = p_school_id
     AND school.status = 'active'
    LEFT JOIN public.user_permission_overrides AS permission_override
      ON permission_override.user_id = membership.user_id
     AND permission_override.school_id = p_school_id
     AND permission_override.permission_id = permission.id
    WHERE membership.user_id = app.current_user_id()
      AND membership.school_id IS NULL
      AND membership.status = 'active'
      AND role.key = 'platform_admin'
      AND account.role = 'platform_admin'
      AND account.status = 'active'
    LIMIT 1
  ), FALSE)
$$;


ALTER FUNCTION app.has_platform_school_permission(p_school_id uuid, p_permission_key text) OWNER TO app_internal;

--
-- Name: is_active_school_participant(uuid, uuid, text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.is_active_school_participant(p_school_id uuid, p_participant_id uuid, p_participant_type text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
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
$$;


ALTER FUNCTION app.is_active_school_participant(p_school_id uuid, p_participant_id uuid, p_participant_type text) OWNER TO app_internal;

--
-- Name: is_current_conversation_creator(uuid, uuid); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.is_current_conversation_creator(p_conversation_id uuid, p_school_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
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
$$;


ALTER FUNCTION app.is_current_conversation_creator(p_conversation_id uuid, p_school_id uuid) OWNER TO app_internal;

--
-- Name: is_current_conversation_participant(uuid, uuid); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.is_current_conversation_participant(p_conversation_id uuid, p_school_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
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
$$;


ALTER FUNCTION app.is_current_conversation_participant(p_conversation_id uuid, p_school_id uuid) OWNER TO app_internal;

--
-- Name: is_enrolled(uuid); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.is_enrolled(p_class_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.student_enrolments AS enrolment
     WHERE enrolment.student_id = app.current_user_id()
       AND enrolment.class_id = p_class_id
       AND enrolment.school_id = app.current_school_id()
       AND enrolment.status = 'active'
  )
$$;


ALTER FUNCTION app.is_enrolled(p_class_id uuid) OWNER TO app_internal;

--
-- Name: FUNCTION is_enrolled(p_class_id uuid); Type: COMMENT; Schema: app; Owner: app_internal
--

COMMENT ON FUNCTION app.is_enrolled(p_class_id uuid) IS 'Checks active student enrolment in the current school context.';


--
-- Name: is_member_of(uuid); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.is_member_of(p_school_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  -- Bind access to the exact membership selected for this transaction.
  -- Multiple memberships never imply simultaneous access to multiple schools.
  SELECT EXISTS (
    SELECT 1
      FROM public.school_memberships AS membership
      JOIN public.users AS account ON account.id = membership.user_id
     WHERE membership.id =
           NULLIF(current_setting('app.current_membership_id', TRUE), '')::UUID
       AND membership.user_id = app.current_user_id()
       AND membership.school_id IS NOT DISTINCT FROM p_school_id
       AND p_school_id IS NOT DISTINCT FROM app.current_school_id()
       AND membership.status = 'active'
       AND account.status = 'active'
       AND (
         membership.school_id IS NULL
         OR EXISTS (
           SELECT 1 FROM public.schools AS school
            WHERE school.id = membership.school_id
              AND school.status = 'active'
         )
       )
  )
$$;


ALTER FUNCTION app.is_member_of(p_school_id uuid) OWNER TO app_internal;

--
-- Name: FUNCTION is_member_of(p_school_id uuid); Type: COMMENT; Schema: app; Owner: app_internal
--

COMMENT ON FUNCTION app.is_member_of(p_school_id uuid) IS 'Checks active membership using canonical database identity; NULL matches a global membership.';


--
-- Name: is_registration_membership_valid(uuid, uuid, uuid, text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.is_registration_membership_valid(p_user_id uuid, p_school_id uuid, p_role_id uuid, p_membership_status text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.users AS account
      JOIN public.roles AS account_role
        ON account_role.id = p_role_id
       AND account_role.key = account.role
       AND account_role.school_id IS NULL
     WHERE account.id = p_user_id
       AND NULLIF(current_setting('app.registration_user_id', TRUE), '')::UUID = p_user_id
       AND account.school_id = p_school_id
       AND account.role IN ('student', 'teacher')
       AND (
         (account.status = 'active' AND p_membership_status = 'active')
         OR (account.status = 'pending_approval' AND p_membership_status = 'suspended')
       )
  )
$$;


ALTER FUNCTION app.is_registration_membership_valid(p_user_id uuid, p_school_id uuid, p_role_id uuid, p_membership_status text) OWNER TO app_internal;

--
-- Name: list_platform_catalogue_subjects(); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.list_platform_catalogue_subjects() RETURNS TABLE(id uuid, course_id uuid, name text, subject_code text, course_name text)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
BEGIN
  IF NOT app.has_platform_permission('platform.catalogue.view') THEN
    RAISE EXCEPTION 'Platform catalogue view permission required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT subject.id,
         subject.course_id,
         subject.name::TEXT,
         subject.code::TEXT,
         course.name::TEXT
  FROM public.subjects AS subject
  JOIN public.courses AS course ON course.id = subject.course_id
  WHERE subject.status = 'active'
    AND course.status = 'active'
  ORDER BY course.name, subject.name;
END;
$$;


ALTER FUNCTION app.list_platform_catalogue_subjects() OWNER TO app_internal;

--
-- Name: prevent_session_unrevocation(); Type: FUNCTION; Schema: app; Owner: postgres
--

CREATE FUNCTION app.prevent_session_unrevocation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'A revoked session cannot be reactivated.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION app.prevent_session_unrevocation() OWNER TO postgres;

--
-- Name: reset_school_admin_password(uuid, uuid, text, text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.reset_school_admin_password(p_user_id uuid, p_school_id uuid, p_email text, p_password_hash text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
BEGIN
  IF p_user_id IS DISTINCT FROM NULLIF(current_setting('app.current_user_id', TRUE), '')::UUID
     OR p_school_id IS DISTINCT FROM NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID
     OR p_password_hash IS NULL
     OR length(p_password_hash) = 0 THEN
    RAISE EXCEPTION 'A verified School Admin identity and password hash are required.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.users AS account
      JOIN public.school_memberships AS membership
        ON membership.user_id = account.id
       AND membership.school_id = account.school_id
      JOIN public.roles AS role
        ON role.id = membership.role_id
       AND role.key = 'school_admin'
     WHERE account.id = p_user_id
       AND account.school_id = p_school_id
       AND LOWER(account.email) = LOWER(p_email)
       AND account.role = 'school_admin'
       AND account.status = 'active'
       AND membership.status = 'active'
  ) THEN
    RAISE EXCEPTION 'The School Admin account does not have an active matching school membership.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.users
     SET password_hash = p_password_hash,
         password_changed_at = NOW(),
         updated_at = NOW()
   WHERE id = p_user_id
     AND school_id = p_school_id
     AND role = 'school_admin'
     AND status = 'active';

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  UPDATE public.auth_sessions
     SET revoked_at = NOW()
   WHERE user_id = p_user_id
     AND revoked_at IS NULL;

  UPDATE public.school_user_sessions
     SET revoked_at = NOW()
   WHERE school_id = p_school_id
     AND user_id = p_user_id
     AND revoked_at IS NULL;

  RETURN TRUE;
END;
$$;


ALTER FUNCTION app.reset_school_admin_password(p_user_id uuid, p_school_id uuid, p_email text, p_password_hash text) OWNER TO app_internal;

--
-- Name: reset_student_password(uuid, text, character, text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.reset_student_password(p_school_id uuid, p_username text, p_code_hash character, p_password_hash text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
DECLARE
  target_user_id UUID;
BEGIN
  UPDATE public.student_password_reset_codes AS reset_code
     SET used_at = NOW()
    FROM public.users AS account
    JOIN public.schools AS school
      ON school.id = account.school_id
     AND school.status = 'active'
   WHERE reset_code.school_id = p_school_id
     AND reset_code.user_id = account.id
     AND account.school_id = p_school_id
     AND account.role = 'student'
     AND account.status = 'active'
     AND LOWER(account.username) = LOWER(BTRIM(p_username))
     AND reset_code.code_hash = p_code_hash
     AND reset_code.used_at IS NULL
     AND reset_code.expires_at > NOW()
  RETURNING reset_code.user_id INTO target_user_id;

  IF target_user_id IS NULL THEN
    RETURN FALSE;
  END IF;

  UPDATE public.users
     SET password_hash = p_password_hash,
         must_change_password = FALSE,
         password_changed_at = NOW(),
         updated_at = NOW()
   WHERE id = target_user_id
     AND school_id = p_school_id
     AND role = 'student'
     AND status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student account changed during password reset.'
      USING ERRCODE = '40001';
  END IF;

  UPDATE public.school_user_sessions
     SET revoked_at = NOW()
   WHERE school_id = p_school_id
     AND user_id = target_user_id
     AND revoked_at IS NULL;

  UPDATE public.auth_sessions
     SET revoked_at = NOW()
   WHERE user_id = target_user_id
     AND revoked_at IS NULL;

  RETURN TRUE;
END;
$$;


ALTER FUNCTION app.reset_student_password(p_school_id uuid, p_username text, p_code_hash character, p_password_hash text) OWNER TO app_internal;

--
-- Name: resolve_auth_session(character); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.resolve_auth_session(p_token_hash character) RETURNS TABLE(session_id uuid, user_id uuid, membership_id uuid, expires_at timestamp with time zone, revoked_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  SELECT session.id, session.user_id, session.membership_id,
         session.expires_at, session.revoked_at
    FROM public.auth_sessions AS session
    JOIN public.users AS account ON account.id = session.user_id
    JOIN public.school_memberships AS membership
      ON membership.id = session.membership_id
     AND membership.user_id = session.user_id
    LEFT JOIN public.schools AS school ON school.id = membership.school_id
   WHERE session.refresh_token_hash = p_token_hash
     AND session.revoked_at IS NULL
     AND session.expires_at > NOW()
     AND account.status = 'active'
     AND membership.status = 'active'
     AND (membership.school_id IS NULL OR school.status = 'active')
   LIMIT 1
$$;


ALTER FUNCTION app.resolve_auth_session(p_token_hash character) OWNER TO app_internal;

--
-- Name: resolve_legacy_school_user_session(text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.resolve_legacy_school_user_session(p_token_hash text) RETURNS TABLE(session_id uuid, school_id uuid, user_id uuid, first_name text, middle_name text, last_name text, role text, username text, email text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
  SELECT
    session.id,
    session.school_id,
    account.id,
    account.first_name::TEXT,
    account.middle_name::TEXT,
    account.last_name::TEXT,
    account.role::TEXT,
    account.username::TEXT,
    account.email::TEXT
  FROM public.school_user_sessions AS session
  JOIN public.users AS account
    ON account.id = session.user_id
   AND account.school_id = session.school_id
  JOIN public.schools AS school
    ON school.id = session.school_id
  WHERE session.token_hash = p_token_hash
    AND session.revoked_at IS NULL
    AND session.expires_at > NOW()
    AND account.status = 'active'
    AND school.status = 'active'
    AND EXISTS (
      SELECT 1
        FROM public.school_memberships AS membership
        JOIN public.roles AS role
          ON role.id = membership.role_id
         AND role.key = account.role
         AND role.school_id IS NULL
       WHERE membership.user_id = account.id
         AND membership.school_id = session.school_id
         AND membership.status = 'active'
    )
  LIMIT 1
$$;


ALTER FUNCTION app.resolve_legacy_school_user_session(p_token_hash text) OWNER TO app_internal;

--
-- Name: FUNCTION resolve_legacy_school_user_session(p_token_hash text); Type: COMMENT; Schema: app; Owner: app_internal
--

COMMENT ON FUNCTION app.resolve_legacy_school_user_session(p_token_hash text) IS 'Resolves only active legacy school-user sessions by opaque token hash for the school application role.';


--
-- Name: set_platform_school_course_assignment(uuid, uuid, uuid, boolean); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.set_platform_school_course_assignment(p_school_id uuid, p_course_id uuid, p_class_id uuid, p_assigned boolean) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
DECLARE
  existing_assignment BOOLEAN;
BEGIN
  IF NOT app.has_platform_school_permission(p_school_id, 'platform.school.academic.manage') THEN
    RAISE EXCEPTION 'This Platform Admin is not authorized to manage academic assignments in the selected school.'
      USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.classes
     WHERE id = p_class_id AND school_id = p_school_id
  ) OR NOT EXISTS (
    SELECT 1 FROM public.courses
     WHERE id = p_course_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'The selected class and course must belong to the selected active school.'
      USING ERRCODE = '23514';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.class_courses
     WHERE school_id = p_school_id
       AND class_id = p_class_id
       AND course_id = p_course_id
       AND status = 'active'
  ) INTO existing_assignment;

  IF existing_assignment = p_assigned THEN
    RETURN existing_assignment;
  END IF;

  IF p_assigned THEN
    INSERT INTO public.class_courses (school_id, class_id, course_id)
    VALUES (p_school_id, p_class_id, p_course_id)
    ON CONFLICT (school_id, class_id, course_id)
    DO UPDATE SET status = 'active', assigned_at = NOW();
  ELSE
    DELETE FROM public.class_courses
     WHERE school_id = p_school_id
       AND class_id = p_class_id
       AND course_id = p_course_id;
  END IF;

  INSERT INTO public.audit_logs (
    school_id, actor_user_id, actor_type, action, resource_type, resource_id,
    before_data, after_data
  )
  VALUES (
    p_school_id, app.current_user_id(), 'platform_admin',
    CASE WHEN p_assigned THEN 'course.assignment.created' ELSE 'course.assignment.removed' END,
    'class_course', p_class_id,
    jsonb_build_object('course_id', p_course_id, 'assigned', existing_assignment),
    jsonb_build_object('course_id', p_course_id, 'assigned', p_assigned)
  );
  RETURN existing_assignment;
END;
$$;


ALTER FUNCTION app.set_platform_school_course_assignment(p_school_id uuid, p_course_id uuid, p_class_id uuid, p_assigned boolean) OWNER TO app_internal;

--
-- Name: sync_legacy_user_permissions(); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.sync_legacy_user_permissions() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
DECLARE
  target_school_id UUID;
BEGIN
  SELECT account.school_id
    INTO target_school_id
    FROM public.users AS account
   WHERE account.id = NEW.user_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  DELETE FROM public.user_permission_overrides
   WHERE user_id = NEW.user_id
     AND school_id IS NOT DISTINCT FROM target_school_id;

  INSERT INTO public.user_permission_overrides (
    user_id, school_id, permission_id, effect, reason, created_by
  )
  SELECT NEW.user_id,
         target_school_id,
         permission.id,
         CASE WHEN entry.value = 'true'::JSONB THEN 'allow' ELSE 'deny' END,
         'Synchronized from legacy access-control editor',
         CASE WHEN EXISTS (
           SELECT 1 FROM public.users AS creator WHERE creator.id = NEW.granted_by
         ) THEN NEW.granted_by ELSE NULL END
    FROM jsonb_each(NEW.permissions) AS entry(key, value)
    JOIN public.permissions AS permission ON permission.key = entry.key
   WHERE jsonb_typeof(entry.value) = 'boolean';

  -- Revoke canonical sessions so clients reload their updated permission set.
  UPDATE public.auth_sessions
     SET revoked_at = NOW()
   WHERE user_id = NEW.user_id
     AND revoked_at IS NULL;

  RETURN NEW;
END;
$$;


ALTER FUNCTION app.sync_legacy_user_permissions() OWNER TO app_internal;

--
-- Name: sync_platform_admin_identity(uuid); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.sync_platform_admin_identity(p_admin_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
DECLARE
  admin_record RECORD;
  platform_role_id UUID;
  existing_role TEXT;
BEGIN
  SELECT id, username, email, password_hash, google_sub, status, created_at, updated_at, is_super_admin
    INTO admin_record
    FROM public.platform_admins
   WHERE id = p_admin_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Platform Admin account % does not exist.', p_admin_id;
  END IF;

  IF p_admin_id IS DISTINCT FROM NULLIF(current_setting('app.current_user_id', TRUE), '')::UUID
     OR admin_record.status <> 'active'
     OR admin_record.is_super_admin IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Only the active Super Admin identity can synchronize its own canonical account.'
      USING ERRCODE = '42501';
  END IF;

  SELECT role.id INTO platform_role_id
    FROM public.roles AS role
   WHERE role.key = 'platform_admin' AND role.school_id IS NULL
   LIMIT 1;

  IF platform_role_id IS NULL THEN
    RAISE EXCEPTION 'The global Platform Admin role is not configured.';
  END IF;

  INSERT INTO public.users (
    id, school_id, first_name, middle_name, last_name, username, email,
    password_hash, google_sub, role, status, created_at, updated_at,
    full_name, is_active
  )
  VALUES (
    admin_record.id, NULL, admin_record.username, NULL, 'Platform Admin',
    admin_record.username, admin_record.email, admin_record.password_hash,
    admin_record.google_sub, 'platform_admin',
    CASE WHEN admin_record.status = 'active' THEN 'active' ELSE 'suspended' END,
    admin_record.created_at, admin_record.updated_at, admin_record.username,
    admin_record.status = 'active'
  )
  ON CONFLICT (id) DO NOTHING;

  SELECT account.role INTO existing_role
    FROM public.users AS account
   WHERE account.id = p_admin_id;

  IF existing_role IS DISTINCT FROM 'platform_admin' THEN
    RAISE EXCEPTION 'Platform Admin UUID % conflicts with a non-platform identity.', p_admin_id;
  END IF;

  INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
  VALUES (
    p_admin_id, NULL, platform_role_id,
    CASE WHEN admin_record.status = 'active' THEN 'active' ELSE 'suspended' END
  )
  ON CONFLICT (user_id, role_id) WHERE school_id IS NULL
  DO UPDATE SET status = EXCLUDED.status;

  RETURN p_admin_id;
END;
$$;


ALTER FUNCTION app.sync_platform_admin_identity(p_admin_id uuid) OWNER TO app_internal;

--
-- Name: sync_school_admin_membership(uuid, uuid); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION app.sync_school_admin_membership(p_user_id uuid, p_school_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
DECLARE
  admin_role_id UUID;
  selected_membership_id UUID;
  actor_id UUID := app.current_user_id();
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.platform_admins AS platform_admin
      JOIN public.users AS account ON account.id = platform_admin.id
      JOIN public.school_memberships AS membership
        ON membership.user_id = account.id
       AND membership.school_id IS NULL
       AND membership.status = 'active'
      JOIN public.roles AS platform_role
        ON platform_role.id = membership.role_id
       AND platform_role.key = 'platform_admin'
     WHERE platform_admin.id = actor_id
       AND platform_admin.status = 'active'
       AND platform_admin.is_super_admin = TRUE
       AND account.role = 'platform_admin'
       AND account.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Active Super Admin identity is required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT role.id INTO admin_role_id
    FROM public.roles AS role
   WHERE role.key = 'school_admin'
     AND role.school_id IS NULL
   LIMIT 1;

  IF admin_role_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.users AS account
    WHERE account.id = p_user_id
      AND account.role = 'school_admin'
      AND account.status = 'active'
      AND account.school_id IS NOT DISTINCT FROM p_school_id
  ) THEN
    RAISE EXCEPTION 'School Admin identity or school assignment is invalid for user %.', p_user_id;
  END IF;

  IF p_school_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.schools AS school
    WHERE school.id = p_school_id AND school.status = 'active'
  ) THEN
    RAISE EXCEPTION 'The assigned school is not active.';
  END IF;

  UPDATE public.school_memberships
     SET status = 'suspended'
   WHERE user_id = p_user_id
     AND role_id = admin_role_id
     AND school_id IS DISTINCT FROM p_school_id
     AND status = 'active';

  IF p_school_id IS NULL THEN
    INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
    VALUES (p_user_id, NULL, admin_role_id, 'active')
    ON CONFLICT (user_id, role_id) WHERE school_id IS NULL
    DO UPDATE SET status = 'active'
    RETURNING id INTO selected_membership_id;
  ELSE
    INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
    VALUES (p_user_id, p_school_id, admin_role_id, 'active')
    ON CONFLICT (school_id, user_id)
    DO UPDATE SET role_id = EXCLUDED.role_id, status = 'active'
    RETURNING id INTO selected_membership_id;
  END IF;

  -- Rebind active canonical sessions to the newly selected School Admin
  -- membership so school reassignment does not force users to sign in again.
  UPDATE public.auth_sessions
     SET membership_id = selected_membership_id,
         last_used_at = NOW()
   WHERE user_id = p_user_id
     AND revoked_at IS NULL
     AND expires_at > NOW();

  RETURN selected_membership_id;
END;
$$;


ALTER FUNCTION app.sync_school_admin_membership(p_user_id uuid, p_school_id uuid) OWNER TO app_internal;

--
-- Name: enforce_assignment_grade_maximum(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.enforce_assignment_grade_maximum() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  maximum_marks NUMERIC(8,2);
BEGIN
  SELECT a.total_marks
    INTO maximum_marks
    FROM public.assignment_submissions AS s
    JOIN public.assignments AS a
      ON a.id = s.assignment_id
     AND a.school_id = s.school_id
   WHERE s.id = NEW.submission_id
     AND s.school_id = NEW.school_id
   FOR SHARE OF a;

  IF maximum_marks IS NULL OR NEW.score > maximum_marks THEN
    RAISE EXCEPTION 'Assignment grade exceeds the assignment maximum.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION public.enforce_assignment_grade_maximum() OWNER TO postgres;

--
-- Name: enforce_awarded_exam_marks_maximum(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.enforce_awarded_exam_marks_maximum() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  maximum_marks NUMERIC(8,2);
BEGIN
  SELECT eq.marks
    INTO maximum_marks
    FROM public.exam_questions AS eq
   WHERE eq.id = NEW.exam_question_id
     AND eq.school_id = NEW.school_id
   FOR SHARE;

  IF maximum_marks IS NULL
     OR (NEW.awarded_marks IS NOT NULL AND NEW.awarded_marks > maximum_marks)
     OR (NEW.awarded_marks IS NOT NULL AND NEW.awarded_marks < 0) THEN
    RAISE EXCEPTION 'Awarded marks must be between zero and the question maximum.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION public.enforce_awarded_exam_marks_maximum() OWNER TO postgres;

--
-- Name: enforce_class_subject_course(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.enforce_class_subject_course() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  subject_course_id UUID;
BEGIN
  SELECT course_id INTO subject_course_id
    FROM public.subjects
   WHERE id = NEW.subject_id;

  IF subject_course_id IS NULL OR NOT EXISTS (
    SELECT 1
      FROM public.class_courses
     WHERE school_id = NEW.school_id
       AND class_id = NEW.class_id
       AND course_id = subject_course_id
       AND status = 'active'
  ) THEN
    RAISE EXCEPTION
      'Subject % does not belong to a course assigned to class % in school %',
      NEW.subject_id, NEW.class_id, NEW.school_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION public.enforce_class_subject_course() OWNER TO postgres;

--
-- Name: find_school_admin_login_account(text); Type: FUNCTION; Schema: public; Owner: app_internal
--

CREATE FUNCTION public.find_school_admin_login_account(p_identity text) RETURNS TABLE(user_id uuid, school_id uuid, account_role text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    SET row_security TO 'off'
    AS $$
  SELECT account.id, account.school_id, account.role::TEXT
  FROM public.users AS account
  LEFT JOIN public.schools AS school ON school.id = account.school_id
  WHERE account.role = 'school_admin'
    AND (
      LOWER(BTRIM(account.username)) = LOWER(BTRIM(p_identity))
      OR LOWER(BTRIM(account.email)) = LOWER(BTRIM(p_identity))
    )
    AND (
      (account.school_id IS NOT NULL AND school.status = 'active')
      OR (
        account.school_id IS NULL
        AND EXISTS (
          SELECT 1
          FROM public.school_memberships AS membership
          JOIN public.roles AS role ON role.id = membership.role_id
          WHERE membership.user_id = account.id
            AND membership.school_id IS NULL
            AND membership.status = 'active'
            AND role.key = 'school_admin'
            AND role.school_id IS NULL
        )
      )
    )
$$;


ALTER FUNCTION public.find_school_admin_login_account(p_identity text) OWNER TO app_internal;

--
-- Name: FUNCTION find_school_admin_login_account(p_identity text); Type: COMMENT; Schema: public; Owner: app_internal
--

COMMENT ON FUNCTION public.find_school_admin_login_account(p_identity text) IS 'Returns matching active-school administrator account identifiers for username/password sign-in; account details remain protected by school RLS.';


--
-- Name: find_school_user_session(text); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.find_school_user_session(p_token_hash text) RETURNS TABLE(session_id uuid, school_id uuid, user_id uuid, first_name text, middle_name text, last_name text, role text, username text, email text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    SET row_security TO 'off'
    AS $$
  SELECT
    session.id,
    session.school_id,
    account.id,
    account.first_name::TEXT,
    account.middle_name::TEXT,
    account.last_name::TEXT,
    account.role::TEXT,
    account.username::TEXT,
    account.email::TEXT
  FROM public.school_user_sessions AS session
  JOIN public.users AS account
    ON account.id = session.user_id
   AND account.school_id IS NOT DISTINCT FROM session.school_id
  LEFT JOIN public.schools AS school
    ON school.id = session.school_id
  WHERE session.token_hash = p_token_hash
    AND session.revoked_at IS NULL
    AND session.expires_at > NOW()
    AND account.status = 'active'
    AND (session.school_id IS NULL OR school.status = 'active')
  LIMIT 1
$$;


ALTER FUNCTION public.find_school_user_session(p_token_hash text) OWNER TO postgres;

--
-- Name: find_staff_login_account(text, text); Type: FUNCTION; Schema: public; Owner: app_internal
--

CREATE FUNCTION public.find_staff_login_account(p_email text, p_role text) RETURNS TABLE(user_id uuid, school_id uuid, account_role text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    SET row_security TO 'off'
    AS $$
  SELECT account.id, account.school_id, account.role::TEXT
  FROM public.users AS account
  LEFT JOIN public.schools AS school ON school.id = account.school_id
  WHERE LOWER(BTRIM(account.email)) = LOWER(BTRIM(p_email))
    AND account.role = p_role
    AND p_role IN ('teacher', 'school_admin')
    AND (
      (account.school_id IS NOT NULL AND school.status = 'active')
      OR (
        p_role = 'school_admin'
        AND account.school_id IS NULL
        AND EXISTS (
          SELECT 1
          FROM public.school_memberships AS membership
          JOIN public.roles AS role ON role.id = membership.role_id
          WHERE membership.user_id = account.id
            AND membership.school_id IS NULL
            AND membership.status = 'active'
            AND role.key = 'school_admin'
            AND role.school_id IS NULL
        )
      )
    )
$$;


ALTER FUNCTION public.find_staff_login_account(p_email text, p_role text) OWNER TO app_internal;

--
-- Name: FUNCTION find_staff_login_account(p_email text, p_role text); Type: COMMENT; Schema: public; Owner: app_internal
--

COMMENT ON FUNCTION public.find_staff_login_account(p_email text, p_role text) IS 'Returns matching active-school staff account identifiers for email-based Google sign-in; account details remain protected by school RLS.';


--
-- Name: find_teacher_login_account(text); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.find_teacher_login_account(p_email text) RETURNS TABLE(id uuid, first_name text, last_name text, email text, google_sub text, school_id uuid, username text, status text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    SET row_security TO 'off'
    AS $$
  SELECT id, first_name::TEXT, last_name::TEXT, email::TEXT,
         google_sub::TEXT, school_id, username::TEXT, status::TEXT
  FROM public.users
  WHERE role = 'teacher' AND LOWER(email) = LOWER(BTRIM(p_email))
  LIMIT 1
$$;


ALTER FUNCTION public.find_teacher_login_account(p_email text) OWNER TO postgres;

--
-- Name: find_teacher_password_login_account(text); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.find_teacher_password_login_account(p_email text) RETURNS TABLE(id uuid, first_name text, last_name text, email text, password_hash text, school_id uuid, status text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    SET row_security TO 'off'
    AS $$
  SELECT
    account.id,
    account.first_name::TEXT,
    account.last_name::TEXT,
    account.email::TEXT,
    account.password_hash::TEXT,
    account.school_id,
    account.status::TEXT
  FROM public.users AS account
  WHERE account.role = 'teacher'
    AND LOWER(BTRIM(account.email)) = LOWER(BTRIM(p_email))
  LIMIT 1
$$;


ALTER FUNCTION public.find_teacher_password_login_account(p_email text) OWNER TO postgres;

--
-- Name: find_teacher_session(text); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.find_teacher_session(p_token_hash text) RETURNS TABLE(session_id uuid, teacher_id uuid, first_name text, last_name text, email text, school_id uuid, is_class_teacher boolean, class_id uuid)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    SET row_security TO 'off'
    AS $$
  SELECT ts.id, u.id, u.first_name::TEXT, u.last_name::TEXT,
         u.email::TEXT, u.school_id,
         (assignment.class_id IS NOT NULL),
         assignment.class_id
    FROM public.teacher_sessions AS ts
    JOIN public.users AS u
      ON u.id = ts.teacher_id AND u.role = 'teacher'
    LEFT JOIN LATERAL (
      SELECT ta.class_id
        FROM public.teacher_assignments AS ta
       WHERE ta.teacher_id = u.id
         AND ta.school_id = u.school_id
         AND ta.role_type = 'class_teacher'
       ORDER BY ta.assigned_at DESC
       LIMIT 1
    ) AS assignment ON TRUE
   WHERE ts.token_hash = p_token_hash
     AND ts.revoked_at IS NULL
     AND ts.expires_at > NOW()
     AND u.status = 'active'
   LIMIT 1
$$;


ALTER FUNCTION public.find_teacher_session(p_token_hash text) OWNER TO postgres;

--
-- Name: get_platform_dashboard_statistics(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.get_platform_dashboard_statistics() RETURNS TABLE(total_schools integer, active_schools integer, total_students integer, total_teachers integer)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    SET row_security TO 'off'
    AS $$
  SELECT
    (SELECT COUNT(*)::INTEGER FROM public.schools),
    (SELECT COUNT(*)::INTEGER FROM public.schools WHERE status = 'active'),
    (SELECT COUNT(*)::INTEGER FROM public.users WHERE role = 'student'),
    (SELECT COUNT(*)::INTEGER FROM public.users WHERE role = 'teacher')
$$;


ALTER FUNCTION public.get_platform_dashboard_statistics() OWNER TO postgres;

--
-- Name: normalize_school_admin_identity(text); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.normalize_school_admin_identity(value text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT LOWER(REGEXP_REPLACE(NORMALIZE(COALESCE(value, ''), NFKD), '[^[:alnum:]]', '', 'g'));
$$;


ALTER FUNCTION public.normalize_school_admin_identity(value text) OWNER TO postgres;

--
-- Name: platform_assign_school_admin(uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.platform_assign_school_admin(p_application_id uuid, p_school_id uuid, p_permissions jsonb) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    SET row_security TO 'off'
    AS $$
DECLARE
  v_user_id UUID;
  v_actor_id UUID := app.current_user_id();
  v_auth_method TEXT;
  v_username TEXT;
  v_google_sub TEXT;
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.platform_admins AS platform_admin
      JOIN public.users AS account ON account.id = platform_admin.id
      JOIN public.school_memberships AS membership
        ON membership.user_id = account.id
       AND membership.school_id IS NULL
       AND membership.status = 'active'
      JOIN public.roles AS platform_role
        ON platform_role.id = membership.role_id
       AND platform_role.key = 'platform_admin'
     WHERE platform_admin.id = v_actor_id
       AND platform_admin.status = 'active'
       AND platform_admin.is_super_admin = TRUE
       AND account.role = 'platform_admin'
       AND account.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Active Super Admin identity is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_permissions ->> 'viewDashboard' IS DISTINCT FROM 'true' THEN
    RETURN FALSE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.schools
    WHERE id = p_school_id AND status = 'active'
  ) THEN
    RETURN FALSE;
  END IF;

  SELECT auth_method, username, google_sub
    INTO v_auth_method, v_username, v_google_sub
  FROM public.school_admin_applications
  WHERE id = p_application_id
    AND status = 'approved'
    AND assigned_school_id IS NULL;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  SELECT id INTO v_user_id
  FROM public.users
  WHERE role = 'school_admin'
    AND school_id IS NULL
    AND (
      (v_auth_method = 'google' AND google_sub = v_google_sub)
      OR (v_auth_method = 'kids_tech' AND LOWER(username) = LOWER(v_username))
    )
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RETURN FALSE;
  END IF;

  UPDATE public.users
  SET school_id = p_school_id, updated_at = NOW()
  WHERE id = v_user_id AND role = 'school_admin';

  UPDATE public.school_admin_applications
  SET assigned_school_id = p_school_id,
      permissions = p_permissions,
      reviewed_at = NOW()
  WHERE id = p_application_id AND status = 'approved';

  UPDATE public.school_user_sessions
  SET revoked_at = NOW()
  WHERE user_id = v_user_id AND revoked_at IS NULL;

  RETURN TRUE;
END;
$$;


ALTER FUNCTION public.platform_assign_school_admin(p_application_id uuid, p_school_id uuid, p_permissions jsonb) OWNER TO postgres;

--
-- Name: platform_assign_teacher(uuid, uuid, uuid, boolean, uuid); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.platform_assign_teacher(p_teacher_id uuid, p_school_id uuid, p_class_id uuid, p_is_class_teacher boolean, p_admin_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    SET row_security TO 'off'
    AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.users
     WHERE id = p_teacher_id AND role = 'teacher' AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Teacher account not found or inactive' USING ERRCODE = 'P0002';
  END IF;

  IF p_school_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.schools WHERE id = p_school_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Select an active school' USING ERRCODE = '23514';
  END IF;

  IF p_is_class_teacher AND (
    p_school_id IS NULL OR p_class_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.classes
       WHERE id = p_class_id AND school_id = p_school_id
    )
  ) THEN
    RAISE EXCEPTION 'Select a class belonging to the assigned school' USING ERRCODE = '23514';
  END IF;

  IF NOT p_is_class_teacher AND p_class_id IS NOT NULL THEN
    RAISE EXCEPTION 'A class can only be assigned to a Class Teacher' USING ERRCODE = '23514';
  END IF;

  IF p_school_id IS NOT NULL THEN
    INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
    SELECT p_teacher_id, p_school_id, role.id, 'active'
      FROM public.roles AS role
     WHERE role.key = 'teacher' AND role.school_id IS NULL
    ON CONFLICT (school_id, user_id) DO UPDATE
      SET role_id = EXCLUDED.role_id,
          status = 'active';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'The canonical Teacher role is missing.' USING ERRCODE = '23514';
    END IF;

    -- Retain the legacy default school only when the account has no default.
    UPDATE public.users
       SET school_id = COALESCE(school_id, p_school_id),
           updated_at = NOW()
     WHERE id = p_teacher_id;
  END IF;

  DELETE FROM public.teacher_assignments
   WHERE teacher_id = p_teacher_id
     AND school_id IS NOT DISTINCT FROM p_school_id
     AND role_type = 'class_teacher'
     AND (NOT p_is_class_teacher OR class_id IS DISTINCT FROM p_class_id);

  IF p_is_class_teacher THEN
    INSERT INTO public.teacher_assignments
      (school_id, teacher_id, role_type, class_id, assigned_at)
    VALUES
      (p_school_id, p_teacher_id, 'class_teacher', p_class_id, NOW())
    ON CONFLICT DO NOTHING;
  END IF;
END
$$;


ALTER FUNCTION public.platform_assign_teacher(p_teacher_id uuid, p_school_id uuid, p_class_id uuid, p_is_class_teacher boolean, p_admin_id uuid) OWNER TO postgres;

--
-- Name: platform_list_access_control_users(text, uuid); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.platform_list_access_control_users(p_role text, p_admin_id uuid) RETURNS TABLE(id uuid, "firstName" text, "lastName" text, username text, email text, role text, permissions jsonb)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    SET row_security TO 'off'
    AS $$
BEGIN
    IF p_role NOT IN ('school_admin', 'teacher', 'student') THEN
        RAISE EXCEPTION 'Invalid account role'
            USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.platform_admins AS platform_admin
        WHERE platform_admin.id = p_admin_id
          AND platform_admin.is_super_admin = TRUE
          AND platform_admin.status = 'active'
    ) THEN
        RAISE EXCEPTION 'Super Admin access required'
            USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT
        account.id,
        account.first_name::TEXT,
        account.last_name::TEXT,
        account.username::TEXT,
        account.email::TEXT,
        account.role::TEXT,
        COALESCE(access_grant.permissions, '{}'::JSONB)
    FROM public.users AS account
    LEFT JOIN public.user_access_permissions AS access_grant
        ON access_grant.user_id = account.id
       AND access_grant.role = account.role
    WHERE account.role = p_role
    ORDER BY
        account.first_name,
        account.last_name,
        account.username
    LIMIT 500;
END;
$$;


ALTER FUNCTION public.platform_list_access_control_users(p_role text, p_admin_id uuid) OWNER TO postgres;

--
-- Name: platform_list_teachers(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.platform_list_teachers() RETURNS TABLE(id uuid, first_name text, last_name text, email text, school_id uuid, school_name text, is_class_teacher boolean, class_id uuid, class_name text, created_at timestamp with time zone)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    SET row_security TO 'off'
    AS $$
  SELECT u.id, u.first_name::TEXT, u.last_name::TEXT, u.email::TEXT,
         u.school_id, school.name::TEXT,
         (assignment.class_id IS NOT NULL),
         assignment.class_id, class.name::TEXT, u.created_at
    FROM public.users AS u
    LEFT JOIN public.schools AS school ON school.id = u.school_id
    LEFT JOIN LATERAL (
      SELECT ta.class_id
        FROM public.teacher_assignments AS ta
       WHERE ta.teacher_id = u.id
         AND ta.school_id = u.school_id
         AND ta.role_type = 'class_teacher'
       ORDER BY ta.assigned_at DESC
       LIMIT 1
    ) AS assignment ON TRUE
    LEFT JOIN public.classes AS class
      ON class.id = assignment.class_id
     AND class.school_id = u.school_id
   WHERE u.role = 'teacher'
   ORDER BY u.created_at DESC
$$;


ALTER FUNCTION public.platform_list_teachers() OWNER TO postgres;

--
-- Name: platform_set_access_control_permissions(uuid, text, jsonb, uuid); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.platform_set_access_control_permissions(p_user_id uuid, p_role text, p_permissions jsonb, p_admin_id uuid) RETURNS TABLE(school_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    SET row_security TO 'off'
    AS $$
DECLARE
  target_school_id UUID;
BEGIN
  IF p_role NOT IN ('school_admin', 'teacher', 'student') THEN
    RAISE EXCEPTION 'Invalid account role' USING ERRCODE = '22023';
  END IF;

  IF p_permissions IS NULL OR jsonb_typeof(p_permissions) <> 'object' THEN
    RAISE EXCEPTION 'Invalid permission set' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.platform_admins
    WHERE id = p_admin_id AND is_super_admin = TRUE AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Super Admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT account.school_id
    INTO target_school_id
  FROM public.users AS account
  WHERE account.id = p_user_id AND account.role = p_role
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  INSERT INTO public.user_access_permissions
    (user_id, role, permissions, granted_by, updated_at)
  VALUES
    (p_user_id, p_role, p_permissions, p_admin_id, NOW())
  ON CONFLICT (user_id) DO UPDATE
    SET role = EXCLUDED.role,
        permissions = EXCLUDED.permissions,
        granted_by = EXCLUDED.granted_by,
        updated_at = NOW();

  RETURN QUERY SELECT target_school_id;
END
$$;


ALTER FUNCTION public.platform_set_access_control_permissions(p_user_id uuid, p_role text, p_permissions jsonb, p_admin_id uuid) OWNER TO postgres;

--
-- Name: prevent_assignment_maximum_reduction(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.prevent_assignment_maximum_reduction() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.total_marks < OLD.total_marks
     AND EXISTS (
       SELECT 1
         FROM public.assignment_submissions AS submission
         JOIN public.assignment_grades AS grade
           ON grade.submission_id = submission.id
          AND grade.school_id = submission.school_id
        WHERE submission.assignment_id = OLD.id
          AND submission.school_id = OLD.school_id
          AND grade.score > NEW.total_marks
     ) THEN
    RAISE EXCEPTION
      'Assignment maximum cannot be reduced below an existing grade.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION public.prevent_assignment_maximum_reduction() OWNER TO postgres;

--
-- Name: prevent_published_exam_question_mutation(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.prevent_published_exam_question_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  affected_exam_ids UUID[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    affected_exam_ids := ARRAY[NEW.examination_id];
  ELSIF TG_OP = 'UPDATE' THEN
    affected_exam_ids := ARRAY[OLD.examination_id, NEW.examination_id];
  ELSE
    affected_exam_ids := ARRAY[OLD.examination_id];
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.examinations AS examination
     WHERE examination.id = ANY(affected_exam_ids)
       AND examination.status IN ('published', 'in_progress', 'closed', 'archived')
  ) THEN
    RAISE EXCEPTION
      'Questions and snapshots in a published examination cannot be changed or removed.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION public.prevent_published_exam_question_mutation() OWNER TO postgres;

--
-- Name: prevent_published_exam_reset(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.prevent_published_exam_reset() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.status IN ('published', 'in_progress', 'closed', 'archived')
     AND NEW.status = 'draft' THEN
    RAISE EXCEPTION
      'A published examination cannot be reset to draft.'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION public.prevent_published_exam_reset() OWNER TO postgres;

--
-- Name: prevent_published_question_mutation(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.prevent_published_question_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  target_question_id UUID;
  affected_question_ids UUID[];
BEGIN
  IF TG_TABLE_NAME = 'questions' THEN
    target_question_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
    IF EXISTS (
      SELECT 1
        FROM public.exam_questions AS eq
        JOIN public.examinations AS e
          ON e.id = eq.examination_id
         AND e.school_id = eq.school_id
       WHERE eq.question_id = target_question_id
         AND e.status IN ('published', 'in_progress', 'closed', 'archived')
    ) THEN
      RAISE EXCEPTION
        'Question % is used by a published examination and cannot be changed or removed.',
        target_question_id
        USING ERRCODE = '55000';
    END IF;
  ELSE
    IF TG_OP = 'INSERT' THEN
      affected_question_ids := ARRAY[NEW.question_id];
    ELSIF TG_OP = 'UPDATE' THEN
      affected_question_ids := ARRAY[OLD.question_id, NEW.question_id];
    ELSE
      affected_question_ids := ARRAY[OLD.question_id];
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.exam_questions AS eq
        JOIN public.examinations AS e
          ON e.id = eq.examination_id
         AND e.school_id = eq.school_id
       WHERE eq.question_id = ANY(affected_question_ids)
         AND e.status IN ('published', 'in_progress', 'closed', 'archived')
    ) THEN
      RAISE EXCEPTION
        'Options belonging to a question used by a published examination cannot be changed or removed.'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION public.prevent_published_question_mutation() OWNER TO postgres;

--
-- Name: validate_student_answer_options(); Type: FUNCTION; Schema: public; Owner: postgres
--

CREATE FUNCTION public.validate_student_answer_options() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  question_snapshot JSONB;
  option_id UUID;
  allowed_ids UUID[] := '{}';
BEGIN
  IF cardinality(NEW.selected_option_ids) = 0 THEN
    RETURN NEW;
  END IF;

  SELECT eq.snapshot
    INTO question_snapshot
    FROM public.exam_questions AS eq
   WHERE eq.id = NEW.exam_question_id
     AND eq.school_id = NEW.school_id
   FOR SHARE;

  IF question_snapshot IS NULL
     OR jsonb_typeof(question_snapshot -> 'options') <> 'array' THEN
    RAISE EXCEPTION 'Exam question snapshot has no valid option list.'
      USING ERRCODE = '23514';
  END IF;

  FOR option_id IN
    SELECT (option_item ->> 'id')::UUID
      FROM jsonb_array_elements(question_snapshot -> 'options') AS option_item
  LOOP
    allowed_ids := array_append(allowed_ids, option_id);
  END LOOP;

  IF EXISTS (
    SELECT 1
      FROM unnest(NEW.selected_option_ids) AS selected(id)
     WHERE NOT (selected.id = ANY(allowed_ids))
  ) THEN
    RAISE EXCEPTION 'Answer contains an option outside the published snapshot.'
      USING ERRCODE = '23514';
  END IF;

  IF cardinality(NEW.selected_option_ids) <> (
    SELECT COUNT(DISTINCT selected.id)
      FROM unnest(NEW.selected_option_ids) AS selected(id)
  ) THEN
    RAISE EXCEPTION 'An answer cannot select the same option more than once.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION public.validate_student_answer_options() OWNER TO postgres;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: academic_years; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.academic_years (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    start_date date NOT NULL,
    end_date date NOT NULL,
    is_current boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT academic_years_date_order CHECK ((end_date >= start_date))
);

ALTER TABLE ONLY public.academic_years FORCE ROW LEVEL SECURITY;


ALTER TABLE public.academic_years OWNER TO postgres;

--
-- Name: TABLE academic_years; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.academic_years IS 'School-owned academic periods. Legacy classes are linked in the academic delivery stage after year assignment is defined.';


--
-- Name: admin_login_usernames; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.admin_login_usernames (
    username character varying(64) NOT NULL,
    account_type character varying(32) NOT NULL,
    platform_admin_id uuid,
    CONSTRAINT admin_login_usernames_platform_admin_consistency CHECK (((((account_type)::text = 'platform_admin'::text) AND (platform_admin_id IS NOT NULL)) OR (((account_type)::text <> 'platform_admin'::text) AND (platform_admin_id IS NULL))))
);


ALTER TABLE public.admin_login_usernames OWNER TO postgres;

--
-- Name: assignment_grades; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.assignment_grades (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    submission_id uuid NOT NULL,
    graded_by uuid NOT NULL,
    score numeric(8,2) NOT NULL,
    grade character varying(20),
    feedback text DEFAULT ''::text NOT NULL,
    graded_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT assignment_grades_score_check CHECK ((score >= (0)::numeric))
);

ALTER TABLE ONLY public.assignment_grades FORCE ROW LEVEL SECURITY;


ALTER TABLE public.assignment_grades OWNER TO postgres;

--
-- Name: assignment_submissions; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.assignment_submissions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    student_id uuid NOT NULL,
    submission_text text,
    file_asset_id uuid,
    status character varying(20) DEFAULT 'submitted'::character varying NOT NULL,
    submitted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT assignment_submissions_status_check CHECK (((status)::text = ANY ((ARRAY['draft'::character varying, 'submitted'::character varying, 'late'::character varying, 'returned'::character varying, 'graded'::character varying])::text[])))
);

ALTER TABLE ONLY public.assignment_submissions FORCE ROW LEVEL SECURITY;


ALTER TABLE public.assignment_submissions OWNER TO postgres;

--
-- Name: assignments; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.assignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    class_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    title character varying(200) NOT NULL,
    instructions text DEFAULT ''::text NOT NULL,
    due_at timestamp with time zone,
    total_marks numeric(8,2) DEFAULT 100 NOT NULL,
    status character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT assignments_status_check CHECK (((status)::text = ANY ((ARRAY['draft'::character varying, 'published'::character varying, 'closed'::character varying, 'archived'::character varying])::text[]))),
    CONSTRAINT assignments_total_marks_check CHECK ((total_marks > (0)::numeric))
);

ALTER TABLE ONLY public.assignments FORCE ROW LEVEL SECURITY;


ALTER TABLE public.assignments OWNER TO postgres;

--
-- Name: audit_logs; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.audit_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid,
    actor_user_id uuid,
    actor_type character varying(24) NOT NULL,
    action character varying(120) NOT NULL,
    resource_type character varying(80) NOT NULL,
    resource_id uuid,
    before_data jsonb,
    after_data jsonb,
    ip_address inet,
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT audit_logs_actor_type_check CHECK (((actor_type)::text = ANY ((ARRAY['student'::character varying, 'teacher'::character varying, 'school_admin'::character varying, 'platform_admin'::character varying, 'system'::character varying])::text[])))
);

ALTER TABLE ONLY public.audit_logs FORCE ROW LEVEL SECURITY;


ALTER TABLE public.audit_logs OWNER TO postgres;

--
-- Name: TABLE audit_logs; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.audit_logs IS 'Append-oriented audit trail. Platform-wide rows use NULL school_id; school events carry their tenant key.';


--
-- Name: auth_sessions; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.auth_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    membership_id uuid NOT NULL,
    refresh_token_hash character(64) NOT NULL,
    user_agent text,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    last_used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.auth_sessions FORCE ROW LEVEL SECURITY;


ALTER TABLE public.auth_sessions OWNER TO postgres;

--
-- Name: TABLE auth_sessions; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.auth_sessions IS 'Canonical bearer-session store. Legacy session tables remain during authentication transition.';


--
-- Name: class_courses; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.class_courses (
    school_id uuid NOT NULL,
    class_id uuid NOT NULL,
    course_id uuid NOT NULL,
    assigned_at timestamp with time zone DEFAULT now() NOT NULL,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    CONSTRAINT class_courses_status_check CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'inactive'::character varying, 'archived'::character varying])::text[])))
);

ALTER TABLE ONLY public.class_courses FORCE ROW LEVEL SECURITY;


ALTER TABLE public.class_courses OWNER TO postgres;

--
-- Name: TABLE class_courses; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.class_courses IS 'Tenant-scoped bridge connecting school classes to globally defined courses.';


--
-- Name: class_teacher_assignments; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.class_teacher_assignments (
    school_id uuid NOT NULL,
    class_id uuid NOT NULL,
    teacher_id uuid NOT NULL,
    assigned_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE public.class_teacher_assignments OWNER TO postgres;

--
-- Name: classes; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.classes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    academic_year_id uuid
);

ALTER TABLE ONLY public.classes FORCE ROW LEVEL SECURITY;


ALTER TABLE public.classes OWNER TO postgres;

--
-- Name: conversation_participants; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.conversation_participants (
    conversation_id uuid NOT NULL,
    school_id uuid NOT NULL,
    participant_type character varying(20) NOT NULL,
    participant_id uuid NOT NULL,
    school_user_id uuid,
    platform_admin_id uuid,
    joined_at timestamp with time zone DEFAULT now() NOT NULL,
    last_read_at timestamp with time zone,
    archived_at timestamp with time zone,
    starred_at timestamp with time zone,
    CONSTRAINT conversation_participants_check CHECK (((((participant_type)::text = 'platform_admin'::text) AND (platform_admin_id = participant_id) AND (school_user_id IS NULL)) OR (((participant_type)::text <> 'platform_admin'::text) AND (school_user_id = participant_id) AND (platform_admin_id IS NULL)))),
    CONSTRAINT conversation_participants_participant_type_check CHECK (((participant_type)::text = ANY ((ARRAY['student'::character varying, 'teacher'::character varying, 'school_admin'::character varying, 'platform_admin'::character varying])::text[])))
);

ALTER TABLE ONLY public.conversation_participants FORCE ROW LEVEL SECURITY;


ALTER TABLE public.conversation_participants OWNER TO postgres;

--
-- Name: conversations; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.conversations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    conversation_type character varying(12) DEFAULT 'direct'::character varying NOT NULL,
    title character varying(160),
    created_by_type character varying(20) NOT NULL,
    created_by_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT conversations_check CHECK (((((conversation_type)::text = 'direct'::text) AND (title IS NULL)) OR ((conversation_type)::text = 'group'::text))),
    CONSTRAINT conversations_conversation_type_check CHECK (((conversation_type)::text = ANY ((ARRAY['direct'::character varying, 'group'::character varying])::text[]))),
    CONSTRAINT conversations_created_by_type_check CHECK (((created_by_type)::text = ANY ((ARRAY['student'::character varying, 'teacher'::character varying, 'school_admin'::character varying, 'platform_admin'::character varying])::text[])))
);

ALTER TABLE ONLY public.conversations FORCE ROW LEVEL SECURITY;


ALTER TABLE public.conversations OWNER TO postgres;

--
-- Name: courses; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.courses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(120) NOT NULL,
    description character varying(500) DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    course_code character varying(24) DEFAULT ('KT-'::text || upper(SUBSTRING(md5(((random())::text || (clock_timestamp())::text)) FROM 1 FOR 10))) NOT NULL,
    code character varying(40) DEFAULT ('COURSE-'::text || upper(replace((gen_random_uuid())::text, '-'::text, ''::text))) NOT NULL,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    CONSTRAINT courses_status_check CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'inactive'::character varying, 'archived'::character varying])::text[])))
);


ALTER TABLE public.courses OWNER TO postgres;

--
-- Name: TABLE courses; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.courses IS 'Global course catalogue. Schools associate courses with classes through class_courses.';


--
-- Name: COLUMN courses.course_code; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON COLUMN public.courses.course_code IS 'School-scoped course reference; informational only and never used for student registration or self-enrolment.';


--
-- Name: COLUMN courses.code; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON COLUMN public.courses.code IS 'Stable global catalogue identifier. Legacy school-scoped course_code remains during transition.';


--
-- Name: exam_attempts; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.exam_attempts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    examination_id uuid NOT NULL,
    student_id uuid NOT NULL,
    attempt_number integer DEFAULT 1 NOT NULL,
    status character varying(20) DEFAULT 'in_progress'::character varying NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    submitted_at timestamp with time zone,
    score numeric(10,2),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT exam_attempts_attempt_number_check CHECK ((attempt_number > 0)),
    CONSTRAINT exam_attempts_status_check CHECK (((status)::text = ANY ((ARRAY['in_progress'::character varying, 'submitted'::character varying, 'auto_submitted'::character varying, 'graded'::character varying, 'voided'::character varying])::text[])))
);

ALTER TABLE ONLY public.exam_attempts FORCE ROW LEVEL SECURITY;


ALTER TABLE public.exam_attempts OWNER TO postgres;

--
-- Name: exam_questions; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.exam_questions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    examination_id uuid NOT NULL,
    question_id uuid NOT NULL,
    sort_order integer NOT NULL,
    marks numeric(8,2) NOT NULL,
    snapshot jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT exam_questions_marks_check CHECK ((marks > (0)::numeric))
);

ALTER TABLE ONLY public.exam_questions FORCE ROW LEVEL SECURITY;


ALTER TABLE public.exam_questions OWNER TO postgres;

--
-- Name: COLUMN exam_questions.snapshot; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON COLUMN public.exam_questions.snapshot IS 'Immutable published question, option and mark snapshot. Examination delivery must read this snapshot rather than mutable question-bank records.';


--
-- Name: examinations; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.examinations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    class_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    title character varying(200) NOT NULL,
    instructions text DEFAULT ''::text NOT NULL,
    duration_minutes integer NOT NULL,
    starts_at timestamp with time zone,
    ends_at timestamp with time zone,
    status character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    published_at timestamp with time zone,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT examinations_check CHECK (((ends_at IS NULL) OR (starts_at IS NULL) OR (ends_at > starts_at))),
    CONSTRAINT examinations_duration_minutes_check CHECK ((duration_minutes > 0)),
    CONSTRAINT examinations_status_check CHECK (((status)::text = ANY ((ARRAY['draft'::character varying, 'published'::character varying, 'in_progress'::character varying, 'closed'::character varying, 'archived'::character varying])::text[])))
);

ALTER TABLE ONLY public.examinations FORCE ROW LEVEL SECURITY;


ALTER TABLE public.examinations OWNER TO postgres;

--
-- Name: file_assets; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.file_assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    uploaded_by uuid NOT NULL,
    storage_key text NOT NULL,
    original_name character varying(255) NOT NULL,
    mime_type character varying(160) NOT NULL,
    byte_size bigint NOT NULL,
    checksum_sha256 character(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT file_assets_byte_size_check CHECK ((byte_size >= 0))
);

ALTER TABLE ONLY public.file_assets FORCE ROW LEVEL SECURITY;


ALTER TABLE public.file_assets OWNER TO postgres;

--
-- Name: learning_materials; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.learning_materials (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    class_id uuid NOT NULL,
    title character varying(200) NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    file_asset_id uuid,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.learning_materials FORCE ROW LEVEL SECURITY;


ALTER TABLE public.learning_materials OWNER TO postgres;

--
-- Name: messages; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    conversation_id uuid NOT NULL,
    school_id uuid NOT NULL,
    sender_type character varying(20) NOT NULL,
    sender_id uuid NOT NULL,
    body text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    edited_at timestamp with time zone,
    deleted_at timestamp with time zone,
    CONSTRAINT messages_body_check CHECK ((((length(body) >= 1) AND (length(body) <= 10000)) AND (length(btrim(body)) > 0))),
    CONSTRAINT messages_sender_type_check CHECK (((sender_type)::text = ANY ((ARRAY['student'::character varying, 'teacher'::character varying, 'school_admin'::character varying, 'platform_admin'::character varying])::text[])))
);

ALTER TABLE ONLY public.messages FORCE ROW LEVEL SECURITY;


ALTER TABLE public.messages OWNER TO postgres;

--
-- Name: notifications; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    user_id uuid NOT NULL,
    notification_type character varying(60) NOT NULL,
    title character varying(180) NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.notifications FORCE ROW LEVEL SECURITY;


ALTER TABLE public.notifications OWNER TO postgres;

--
-- Name: permissions; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.permissions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    key text NOT NULL,
    module text NOT NULL,
    action text NOT NULL,
    description text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT permissions_key_format CHECK ((key ~ '^[a-z][a-z0-9_.-]*$'::text))
);


ALTER TABLE public.permissions OWNER TO postgres;

--
-- Name: platform_admin_sessions; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.platform_admin_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    platform_admin_id uuid NOT NULL,
    token_hash character(64) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE public.platform_admin_sessions OWNER TO postgres;

--
-- Name: platform_admins; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.platform_admins (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    username character varying(64) NOT NULL,
    email character varying(254),
    password_hash text NOT NULL,
    google_sub character varying(255),
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_super_admin boolean DEFAULT false NOT NULL,
    CONSTRAINT platform_admins_status_check CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'suspended'::character varying, 'deactivated'::character varying])::text[])))
);


ALTER TABLE public.platform_admins OWNER TO postgres;

--
-- Name: platform_settings; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.platform_settings (
    key character varying(120) NOT NULL,
    value jsonb NOT NULL,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE public.platform_settings OWNER TO postgres;

--
-- Name: TABLE platform_settings; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.platform_settings IS 'Global platform configuration. Access is restricted to authorized platform operations.';


--
-- Name: question_banks; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.question_banks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    name character varying(160) NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.question_banks FORCE ROW LEVEL SECURITY;


ALTER TABLE public.question_banks OWNER TO postgres;

--
-- Name: question_options; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.question_options (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    question_id uuid NOT NULL,
    option_key character varying(12) NOT NULL,
    option_text text NOT NULL,
    is_correct boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL
);

ALTER TABLE ONLY public.question_options FORCE ROW LEVEL SECURITY;


ALTER TABLE public.question_options OWNER TO postgres;

--
-- Name: questions; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.questions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    question_bank_id uuid NOT NULL,
    question_type character varying(24) DEFAULT 'multiple_choice'::character varying NOT NULL,
    prompt text NOT NULL,
    explanation text DEFAULT ''::text NOT NULL,
    default_marks numeric(8,2) DEFAULT 1 NOT NULL,
    difficulty character varying(16) DEFAULT 'medium'::character varying NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT questions_default_marks_check CHECK ((default_marks > (0)::numeric)),
    CONSTRAINT questions_difficulty_check CHECK (((difficulty)::text = ANY ((ARRAY['easy'::character varying, 'medium'::character varying, 'hard'::character varying])::text[]))),
    CONSTRAINT questions_question_type_check CHECK (((question_type)::text = ANY ((ARRAY['multiple_choice'::character varying, 'multiple_select'::character varying, 'true_false'::character varying, 'short_answer'::character varying, 'essay'::character varying])::text[])))
);

ALTER TABLE ONLY public.questions FORCE ROW LEVEL SECURITY;


ALTER TABLE public.questions OWNER TO postgres;

--
-- Name: report_card_subjects; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.report_card_subjects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    report_card_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    ca_score numeric(8,2) DEFAULT 0 NOT NULL,
    exam_score numeric(8,2) DEFAULT 0 NOT NULL,
    maximum_score numeric(8,2) DEFAULT 100 NOT NULL,
    total_score numeric(8,2) DEFAULT 0 NOT NULL,
    grade character varying(20),
    teacher_comment text DEFAULT ''::text NOT NULL,
    CONSTRAINT report_card_subjects_ca_score_check CHECK ((ca_score >= (0)::numeric)),
    CONSTRAINT report_card_subjects_check CHECK (((ca_score + exam_score) <= maximum_score)),
    CONSTRAINT report_card_subjects_check1 CHECK ((total_score = (ca_score + exam_score))),
    CONSTRAINT report_card_subjects_exam_score_check CHECK ((exam_score >= (0)::numeric)),
    CONSTRAINT report_card_subjects_maximum_score_check CHECK ((maximum_score > (0)::numeric)),
    CONSTRAINT report_card_subjects_total_score_check CHECK ((total_score >= (0)::numeric))
);

ALTER TABLE ONLY public.report_card_subjects FORCE ROW LEVEL SECURITY;


ALTER TABLE public.report_card_subjects OWNER TO postgres;

--
-- Name: report_cards; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.report_cards (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    student_id uuid NOT NULL,
    academic_year_id uuid NOT NULL,
    term character varying(40) NOT NULL,
    status character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    total_score numeric(12,2) DEFAULT 0 NOT NULL,
    average_score numeric(8,2) DEFAULT 0 NOT NULL,
    class_position integer,
    teacher_comment text DEFAULT ''::text NOT NULL,
    principal_comment text DEFAULT ''::text NOT NULL,
    prepared_by uuid NOT NULL,
    published_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT report_cards_average_score_check CHECK (((average_score >= (0)::numeric) AND (average_score <= (100)::numeric))),
    CONSTRAINT report_cards_class_position_check CHECK (((class_position IS NULL) OR (class_position > 0))),
    CONSTRAINT report_cards_status_check CHECK (((status)::text = ANY ((ARRAY['draft'::character varying, 'published'::character varying, 'withdrawn'::character varying])::text[]))),
    CONSTRAINT report_cards_total_score_check CHECK ((total_score >= (0)::numeric))
);

ALTER TABLE ONLY public.report_cards FORCE ROW LEVEL SECURITY;


ALTER TABLE public.report_cards OWNER TO postgres;

--
-- Name: result_records; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.result_records (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    student_id uuid NOT NULL,
    examination_id uuid,
    assignment_id uuid,
    result_type character varying(20) NOT NULL,
    title character varying(200) NOT NULL,
    score numeric(10,2) NOT NULL,
    maximum_score numeric(10,2) NOT NULL,
    grade character varying(20),
    remarks text DEFAULT ''::text NOT NULL,
    recorded_by uuid NOT NULL,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT result_records_check CHECK ((score <= maximum_score)),
    CONSTRAINT result_records_check1 CHECK (((((result_type)::text = 'examination'::text) AND (examination_id IS NOT NULL) AND (assignment_id IS NULL)) OR (((result_type)::text = 'assignment'::text) AND (assignment_id IS NOT NULL) AND (examination_id IS NULL)) OR (((result_type)::text = ANY ((ARRAY['continuous_assessment'::character varying, 'other'::character varying])::text[])) AND (examination_id IS NULL) AND (assignment_id IS NULL)))),
    CONSTRAINT result_records_maximum_score_check CHECK ((maximum_score > (0)::numeric)),
    CONSTRAINT result_records_result_type_check CHECK (((result_type)::text = ANY ((ARRAY['examination'::character varying, 'assignment'::character varying, 'continuous_assessment'::character varying, 'other'::character varying])::text[]))),
    CONSTRAINT result_records_score_check CHECK ((score >= (0)::numeric))
);

ALTER TABLE ONLY public.result_records FORCE ROW LEVEL SECURITY;


ALTER TABLE public.result_records OWNER TO postgres;

--
-- Name: role_permissions; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.role_permissions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    role_id uuid NOT NULL,
    permission_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE public.role_permissions OWNER TO postgres;

--
-- Name: roles; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.roles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid,
    key text NOT NULL,
    name text NOT NULL,
    scope text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT roles_scope_check CHECK ((scope = ANY (ARRAY['platform'::text, 'school'::text]))),
    CONSTRAINT roles_scope_school_consistency CHECK ((((scope = 'platform'::text) AND (school_id IS NULL)) OR ((scope = 'school'::text) AND (school_id IS NOT NULL))))
);

ALTER TABLE ONLY public.roles FORCE ROW LEVEL SECURITY;


ALTER TABLE public.roles OWNER TO postgres;

--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.schema_migrations (
    filename text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE public.schema_migrations OWNER TO postgres;

--
-- Name: school_admin_applications; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.school_admin_applications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    country character varying(80) NOT NULL,
    state character varying(80) NOT NULL,
    city character varying(80) NOT NULL,
    address character varying(200) DEFAULT ''::character varying NOT NULL,
    postal_code character varying(10) DEFAULT ''::character varying NOT NULL,
    website character varying(255),
    first_name character varying(80) NOT NULL,
    middle_name character varying(80) DEFAULT ''::character varying NOT NULL,
    last_name character varying(80) NOT NULL,
    gender character varying(32) NOT NULL,
    job_title character varying(100) NOT NULL,
    mobile_number character varying(32) NOT NULL,
    alternate_mobile_number character varying(32) DEFAULT ''::character varying NOT NULL,
    google_email character varying(254),
    google_sub character varying(255),
    school_phone character varying(32),
    school_email character varying(254),
    status character varying(24) DEFAULT 'pending_approval'::character varying NOT NULL,
    assigned_school_id uuid,
    permissions jsonb,
    rejection_reason character varying(500),
    submitted_at timestamp with time zone DEFAULT now() NOT NULL,
    reviewed_at timestamp with time zone,
    terms_version character varying(32),
    privacy_version character varying(32),
    acceptable_use_version character varying(32),
    policies_accepted_at timestamp with time zone,
    auth_method character varying(16) DEFAULT 'google'::character varying NOT NULL,
    username character varying(64),
    password_hash text,
    school_name character varying(160),
    contact_email character varying(254),
    CONSTRAINT school_admin_application_assignment_check CHECK (((((status)::text = 'approved'::text) AND (((assigned_school_id IS NULL) AND (permissions IS NULL)) OR ((assigned_school_id IS NOT NULL) AND (permissions IS NOT NULL)))) OR (((status)::text <> 'approved'::text) AND (assigned_school_id IS NULL) AND (permissions IS NULL)))),
    CONSTRAINT school_admin_application_auth_method_check CHECK (((((auth_method)::text = 'google'::text) AND (google_email IS NOT NULL) AND (google_sub IS NOT NULL) AND (username IS NULL) AND (password_hash IS NULL)) OR (((auth_method)::text = 'kids_tech'::text) AND (google_email IS NULL) AND (google_sub IS NULL) AND (username IS NOT NULL) AND (password_hash IS NOT NULL)))),
    CONSTRAINT school_admin_applications_gender_check CHECK (((gender)::text = ANY ((ARRAY['Male'::character varying, 'Female'::character varying, 'Other'::character varying])::text[]))),
    CONSTRAINT school_admin_applications_policy_acceptance_check CHECK ((((terms_version IS NULL) AND (privacy_version IS NULL) AND (acceptable_use_version IS NULL) AND (policies_accepted_at IS NULL)) OR ((terms_version IS NOT NULL) AND (privacy_version IS NOT NULL) AND (acceptable_use_version IS NOT NULL) AND (policies_accepted_at IS NOT NULL)))),
    CONSTRAINT school_admin_applications_status_check CHECK (((status)::text = ANY ((ARRAY['pending_approval'::character varying, 'approved'::character varying, 'rejected'::character varying])::text[])))
);


ALTER TABLE public.school_admin_applications OWNER TO postgres;

--
-- Name: school_admin_identity_phone_keys; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.school_admin_identity_phone_keys (
    normalized_phone text NOT NULL,
    identity_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE public.school_admin_identity_phone_keys OWNER TO postgres;

--
-- Name: school_admin_identity_registry; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.school_admin_identity_registry (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    application_id uuid,
    user_id uuid,
    auth_method character varying(16),
    normalized_email text,
    normalized_username text,
    normalized_school_key text,
    google_sub character varying(255),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT school_admin_identity_registry_auth_method_check CHECK ((((auth_method)::text = ANY ((ARRAY['google'::character varying, 'kids_tech'::character varying])::text[])) OR (auth_method IS NULL)))
);


ALTER TABLE public.school_admin_identity_registry OWNER TO postgres;

--
-- Name: school_invitations; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.school_invitations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid,
    email public.citext NOT NULL,
    role_id uuid NOT NULL,
    token_hash character(64) NOT NULL,
    status character varying(20) DEFAULT 'pending'::character varying NOT NULL,
    invited_by uuid,
    expires_at timestamp with time zone NOT NULL,
    accepted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT school_invitations_acceptance_consistency CHECK (((((status)::text = 'accepted'::text) AND (accepted_at IS NOT NULL)) OR ((status)::text <> 'accepted'::text))),
    CONSTRAINT school_invitations_status_check CHECK (((status)::text = ANY ((ARRAY['pending'::character varying, 'accepted'::character varying, 'expired'::character varying, 'revoked'::character varying])::text[])))
);

ALTER TABLE ONLY public.school_invitations FORCE ROW LEVEL SECURITY;


ALTER TABLE public.school_invitations OWNER TO postgres;

--
-- Name: TABLE school_invitations; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.school_invitations IS 'Unified school and platform invitation records. Legacy student_invitations and teacher_invitations remain available during transition.';


--
-- Name: school_memberships; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.school_memberships (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    school_id uuid,
    role_id uuid NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    joined_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT school_memberships_status_check CHECK ((status = ANY (ARRAY['active'::text, 'pending'::text, 'suspended'::text, 'revoked'::text])))
);

ALTER TABLE ONLY public.school_memberships FORCE ROW LEVEL SECURITY;


ALTER TABLE public.school_memberships OWNER TO postgres;

--
-- Name: school_settings; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.school_settings (
    school_id uuid NOT NULL,
    settings jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.school_settings FORCE ROW LEVEL SECURITY;


ALTER TABLE public.school_settings OWNER TO postgres;

--
-- Name: school_user_sessions; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.school_user_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid,
    user_id uuid NOT NULL,
    token_hash character(64) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE public.school_user_sessions OWNER TO postgres;

--
-- Name: schools; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.schools (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(160) NOT NULL,
    slug character varying(80) NOT NULL,
    registration_enabled boolean DEFAULT false NOT NULL,
    status character varying(20) DEFAULT 'suspended'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    school_code character varying(6) NOT NULL,
    country character varying(80),
    state character varying(80),
    city character varying(80),
    address character varying(200),
    CONSTRAINT schools_status_check CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'suspended'::character varying, 'deactivated'::character varying])::text[])))
);


ALTER TABLE public.schools OWNER TO postgres;

--
-- Name: student_answers; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.student_answers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    attempt_id uuid NOT NULL,
    exam_question_id uuid NOT NULL,
    selected_option_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    answer_text text,
    awarded_marks numeric(8,2),
    feedback text DEFAULT ''::text NOT NULL,
    answered_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.student_answers FORCE ROW LEVEL SECURITY;


ALTER TABLE public.student_answers OWNER TO postgres;

--
-- Name: student_class_assignments; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.student_class_assignments (
    school_id uuid NOT NULL,
    class_id uuid NOT NULL,
    student_id uuid NOT NULL,
    assigned_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE public.student_class_assignments OWNER TO postgres;

--
-- Name: student_course_assignments; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.student_course_assignments (
    school_id uuid NOT NULL,
    course_id uuid NOT NULL,
    student_id uuid NOT NULL,
    assigned_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE public.student_course_assignments OWNER TO postgres;

--
-- Name: student_enrolments; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.student_enrolments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    class_id uuid NOT NULL,
    student_id uuid NOT NULL,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    enrolled_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT student_enrolments_status_check CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'completed'::character varying, 'withdrawn'::character varying, 'suspended'::character varying])::text[])))
);

ALTER TABLE ONLY public.student_enrolments FORCE ROW LEVEL SECURITY;


ALTER TABLE public.student_enrolments OWNER TO postgres;

--
-- Name: TABLE student_enrolments; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.student_enrolments IS 'School-scoped student class enrolment history; status supports transfers and completion without deleting history.';


--
-- Name: student_invitations; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.student_invitations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    code_hash character(64) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    max_uses integer DEFAULT 1 NOT NULL,
    uses integer DEFAULT 0 NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT student_invitations_check CHECK (((uses >= 0) AND (uses <= max_uses))),
    CONSTRAINT student_invitations_max_uses_check CHECK ((max_uses > 0))
);


ALTER TABLE public.student_invitations OWNER TO postgres;

--
-- Name: student_password_reset_codes; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.student_password_reset_codes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    user_id uuid NOT NULL,
    code_hash character(64) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE public.student_password_reset_codes OWNER TO postgres;

--
-- Name: subjects; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.subjects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    course_id uuid NOT NULL,
    name character varying(120) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    code character varying(40) DEFAULT ('SUBJECT-'::text || upper(replace((gen_random_uuid())::text, '-'::text, ''::text))) NOT NULL,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    CONSTRAINT subjects_status_check CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'inactive'::character varying, 'archived'::character varying])::text[])))
);


ALTER TABLE public.subjects OWNER TO postgres;

--
-- Name: TABLE subjects; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.subjects IS 'Global subject catalogue. Each subject belongs to one global course.';


--
-- Name: COLUMN subjects.code; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON COLUMN public.subjects.code IS 'Stable subject identifier within its course. Generated from the immutable UUID for legacy rows.';


--
-- Name: teacher_assignments; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.teacher_assignments (
    teacher_id uuid NOT NULL,
    school_id uuid NOT NULL,
    is_class_teacher boolean DEFAULT false NOT NULL,
    class_id uuid,
    assigned_by uuid,
    assigned_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    role_type character varying(24) NOT NULL,
    subject_id uuid,
    course_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT teacher_assignments_role_target_check CHECK (((((role_type)::text = 'class_teacher'::text) AND (class_id IS NOT NULL) AND (subject_id IS NULL) AND (course_id IS NULL)) OR (((role_type)::text = ANY ((ARRAY['subject_teacher'::character varying, 'exam_teacher'::character varying])::text[])) AND (class_id IS NOT NULL) AND (subject_id IS NOT NULL) AND (course_id IS NOT NULL)))),
    CONSTRAINT teacher_assignments_role_type_check CHECK (((role_type)::text = ANY ((ARRAY['class_teacher'::character varying, 'subject_teacher'::character varying, 'exam_teacher'::character varying])::text[])))
);

ALTER TABLE ONLY public.teacher_assignments FORCE ROW LEVEL SECURITY;


ALTER TABLE public.teacher_assignments OWNER TO postgres;

--
-- Name: TABLE teacher_assignments; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.teacher_assignments IS 'Unified teacher assignment model for class, subject and examination responsibilities. Replaces the separate assignment concepts after transition.';


--
-- Name: teacher_invitations; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.teacher_invitations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email character varying(254) NOT NULL,
    first_name character varying(80) NOT NULL,
    last_name character varying(80) NOT NULL,
    token_hash character(64) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    accepted_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE public.teacher_invitations OWNER TO postgres;

--
-- Name: teacher_sessions; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.teacher_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    teacher_id uuid NOT NULL,
    token_hash character(64) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE public.teacher_sessions OWNER TO postgres;

--
-- Name: teacher_subject_assignments; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.teacher_subject_assignments (
    school_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    teacher_id uuid NOT NULL,
    assigned_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE public.teacher_subject_assignments OWNER TO postgres;

--
-- Name: timetable_entries; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.timetable_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid NOT NULL,
    class_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    teacher_id uuid NOT NULL,
    day_of_week smallint NOT NULL,
    start_time time without time zone NOT NULL,
    end_time time without time zone NOT NULL,
    room character varying(80),
    status character varying(16) DEFAULT 'draft'::character varying NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT timetable_entries_day_of_week_check CHECK (((day_of_week >= 1) AND (day_of_week <= 7))),
    CONSTRAINT timetable_entries_status_check CHECK (((status)::text = ANY ((ARRAY['draft'::character varying, 'published'::character varying])::text[]))),
    CONSTRAINT timetable_entry_valid_time CHECK ((end_time > start_time))
);


ALTER TABLE public.timetable_entries OWNER TO postgres;

--
-- Name: user_access_permissions; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.user_access_permissions (
    user_id uuid NOT NULL,
    role text NOT NULL,
    permissions jsonb DEFAULT '{}'::jsonb NOT NULL,
    granted_by uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT user_access_permissions_permissions_check CHECK ((jsonb_typeof(permissions) = 'object'::text)),
    CONSTRAINT user_access_permissions_role_check CHECK ((role = ANY (ARRAY['school_admin'::text, 'teacher'::text, 'student'::text])))
);


ALTER TABLE public.user_access_permissions OWNER TO postgres;

--
-- Name: user_permission_overrides; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.user_permission_overrides (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    school_id uuid,
    permission_id uuid NOT NULL,
    effect text NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    CONSTRAINT user_permission_overrides_effect_check CHECK ((effect = ANY (ARRAY['allow'::text, 'deny'::text])))
);

ALTER TABLE ONLY public.user_permission_overrides FORCE ROW LEVEL SECURITY;


ALTER TABLE public.user_permission_overrides OWNER TO postgres;

--
-- Name: TABLE user_permission_overrides; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON TABLE public.user_permission_overrides IS 'Per-user permission exceptions. Explicit deny takes precedence over role grants; overrides never bypass membership or RLS boundaries.';


--
-- Name: user_profiles; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.user_profiles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    phone text,
    avatar_url text,
    locale text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.user_profiles FORCE ROW LEVEL SECURITY;


ALTER TABLE public.user_profiles OWNER TO postgres;

--
-- Name: users; Type: TABLE; Schema: public; Owner: postgres
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    school_id uuid,
    first_name character varying(80) NOT NULL,
    middle_name character varying(80),
    last_name character varying(80) NOT NULL,
    username character varying(64) NOT NULL,
    email character varying(254),
    phone_number character varying(32),
    password_hash text,
    google_sub character varying(255),
    role character varying(20) NOT NULL,
    status character varying(24) DEFAULT 'active'::character varying NOT NULL,
    must_change_password boolean DEFAULT false NOT NULL,
    password_changed_at timestamp with time zone,
    approved_at timestamp with time zone,
    approved_by uuid,
    rejection_reason character varying(500),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    profile_data jsonb DEFAULT '{}'::jsonb NOT NULL,
    auth_method character varying(16) DEFAULT 'google'::character varying NOT NULL,
    full_name text,
    is_active boolean,
    CONSTRAINT users_role_v2_check CHECK (((role)::text = ANY ((ARRAY['student'::character varying, 'teacher'::character varying, 'school_admin'::character varying, 'platform_admin'::character varying])::text[]))),
    CONSTRAINT users_status_check CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'pending_approval'::character varying, 'rejected'::character varying, 'suspended'::character varying])::text[])))
);

ALTER TABLE ONLY public.users FORCE ROW LEVEL SECURITY;


ALTER TABLE public.users OWNER TO postgres;

--
-- Name: COLUMN users.profile_data; Type: COMMENT; Schema: public; Owner: postgres
--

COMMENT ON COLUMN public.users.profile_data IS 'Additional student profile attributes stored with the authoritative school user account.';


--
-- Data for Name: academic_years; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.academic_years (id, school_id, name, start_date, end_date, is_current, created_at) FROM stdin;
\.


--
-- Data for Name: admin_login_usernames; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.admin_login_usernames (username, account_type, platform_admin_id) FROM stdin;
tadese	platform_admin	2142648f-bfb2-4781-8d01-28d0505cf1be
\.


--
-- Data for Name: assignment_grades; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.assignment_grades (id, school_id, submission_id, graded_by, score, grade, feedback, graded_at) FROM stdin;
\.


--
-- Data for Name: assignment_submissions; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.assignment_submissions (id, school_id, assignment_id, student_id, submission_text, file_asset_id, status, submitted_at, created_at, updated_at) FROM stdin;
\.


--
-- Data for Name: assignments; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.assignments (id, school_id, class_id, subject_id, title, instructions, due_at, total_marks, status, created_by, created_at, updated_at) FROM stdin;
\.


--
-- Data for Name: audit_logs; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.audit_logs (id, school_id, actor_user_id, actor_type, action, resource_type, resource_id, before_data, after_data, ip_address, user_agent, created_at) FROM stdin;
\.


--
-- Data for Name: auth_sessions; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.auth_sessions (id, user_id, membership_id, refresh_token_hash, user_agent, expires_at, revoked_at, last_used_at, created_at) FROM stdin;
0eb986e6-c9b1-448d-8cd8-9d0ad7fb1fbb	2142648f-bfb2-4781-8d01-28d0505cf1be	315a798a-07d3-4bcf-af6b-868086a8f919	7ae18959571047e073a3941d35ed307d2a9cbc9d923ac3ce968de8c13a97693a	\N	2026-12-30 00:32:52.565032+01	\N	2026-12-30 00:32:47.18434+01	2026-12-29 16:32:52.565032+01
12a08ddc-cca5-4b0a-851e-010f1eca6f28	2142648f-bfb2-4781-8d01-28d0505cf1be	315a798a-07d3-4bcf-af6b-868086a8f919	6eb5386e8fcc83e29a9203dbaee23b585e6d78d7132e41781f1d80033999adb8	\N	2026-12-30 08:35:35.556893+01	\N	2026-12-30 00:53:11.727994+01	2026-12-30 00:35:35.556893+01
d5ec0b88-1da4-43f8-be0c-5c077f87e32e	2142648f-bfb2-4781-8d01-28d0505cf1be	315a798a-07d3-4bcf-af6b-868086a8f919	ceba54adef8b6494bdb3a5592f07289b8ae39bf7aa25b55f82e2d2334b3c6b3f	\N	2026-12-30 00:20:11.094507+01	\N	2026-12-29 16:24:33.050189+01	2026-12-29 16:20:11.094507+01
d55a2a3c-fb30-4644-9248-2595898b3e3e	2142648f-bfb2-4781-8d01-28d0505cf1be	315a798a-07d3-4bcf-af6b-868086a8f919	91ce947f75d7739b2435488a5629b00f6c443c8c56b0c0c39ec5e7c2b0173557	\N	2026-12-29 17:58:41.709193+01	2026-12-29 16:19:56.374501+01	2026-12-29 16:19:56.28695+01	2026-12-29 09:58:41.709193+01
0ec8ed40-e0dd-4710-807e-986a642b6a5c	2142648f-bfb2-4781-8d01-28d0505cf1be	315a798a-07d3-4bcf-af6b-868086a8f919	717d0801d13eb418f10f4b636671495bc7887355bfb248a2b5fd4e03c7641bb6	\N	2026-12-29 12:36:44.716525+01	\N	2026-12-29 09:43:47.748208+01	2026-12-29 04:36:44.716525+01
\.


--
-- Data for Name: class_courses; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.class_courses (school_id, class_id, course_id, assigned_at, status) FROM stdin;
\.


--
-- Data for Name: class_teacher_assignments; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.class_teacher_assignments (school_id, class_id, teacher_id, assigned_at) FROM stdin;
\.


--
-- Data for Name: classes; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.classes (id, school_id, name, created_at, academic_year_id) FROM stdin;
\.


--
-- Data for Name: conversation_participants; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.conversation_participants (conversation_id, school_id, participant_type, participant_id, school_user_id, platform_admin_id, joined_at, last_read_at, archived_at, starred_at) FROM stdin;
\.


--
-- Data for Name: conversations; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.conversations (id, school_id, conversation_type, title, created_by_type, created_by_id, created_at, updated_at) FROM stdin;
\.


--
-- Data for Name: courses; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.courses (id, name, description, created_at, course_code, code, status) FROM stdin;
5d75a3c8-1ae4-4d59-9233-ba01f8c95263	Chess	Every chess gamer must have a chess board	2026-12-29 17:27:54.584837+01	KT-BE5F69BD80	COURSE-4E07553445E54F6482A942D5F212CC83	active
\.


--
-- Data for Name: exam_attempts; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.exam_attempts (id, school_id, examination_id, student_id, attempt_number, status, started_at, submitted_at, score, created_at) FROM stdin;
\.


--
-- Data for Name: exam_questions; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.exam_questions (id, school_id, examination_id, question_id, sort_order, marks, snapshot, created_at) FROM stdin;
\.


--
-- Data for Name: examinations; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.examinations (id, school_id, class_id, subject_id, title, instructions, duration_minutes, starts_at, ends_at, status, published_at, created_by, created_at, updated_at) FROM stdin;
\.


--
-- Data for Name: file_assets; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.file_assets (id, school_id, uploaded_by, storage_key, original_name, mime_type, byte_size, checksum_sha256, created_at) FROM stdin;
\.


--
-- Data for Name: learning_materials; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.learning_materials (id, school_id, subject_id, class_id, title, description, file_asset_id, created_by, created_at, updated_at) FROM stdin;
\.


--
-- Data for Name: messages; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.messages (id, conversation_id, school_id, sender_type, sender_id, body, created_at, edited_at, deleted_at) FROM stdin;
\.


--
-- Data for Name: notifications; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.notifications (id, school_id, user_id, notification_type, title, body, payload, read_at, created_at) FROM stdin;
\.


--
-- Data for Name: permissions; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.permissions (id, key, module, action, description, created_at) FROM stdin;
1b4768ad-1f9b-4727-9e52-4050fd38852e	dashboard.view	dashboard	view	Open the unified dashboard	2026-12-29 04:11:26.688644+01
6cc13ece-7a78-419c-81a6-4503dc5bb646	profile.view	profile	view	View permitted profile fields	2026-12-29 04:11:26.688644+01
7f1914c9-18bf-4146-abb6-afc4b2491054	profile.update	profile	update	Update own profile	2026-12-29 04:11:26.688644+01
8a08d688-f9af-4270-b57b-0d0a7130a62e	student.courses.view	courses	view	View assigned courses	2026-12-29 04:11:26.688644+01
ca8d44ca-85cd-4113-9fa8-a047cd9d63e5	student.timetable.view	timetable	view	View personal timetable	2026-12-29 04:11:26.688644+01
f1353a51-4f49-4edf-ae8a-c1dd1adf7d4f	students.view	students	view	View student records	2026-12-29 04:11:26.688644+01
ef68114e-ca9b-4e6e-bc64-63a17c8bcae4	students.manage	students	manage	Create and update student records	2026-12-29 04:11:26.688644+01
058b1508-3026-4ae5-a2d8-9ea0f35acee5	teachers.view	teachers	view	View teacher records	2026-12-29 04:11:26.688644+01
0d06a735-82c5-46c3-a30d-6d4f68251749	teachers.manage	teachers	manage	Manage teacher records	2026-12-29 04:11:26.688644+01
c498def6-728d-4485-a549-75a1562460e6	classes.view	classes	view	View classes	2026-12-29 04:11:26.688644+01
b846eb90-e2e5-42e4-80f8-eb8f20e70029	classes.manage	classes	manage	Manage classes and enrolments	2026-12-29 04:11:26.688644+01
23efb502-dca4-4672-856f-45211d91d91f	courses.view	courses	view	View course catalogue and allocations	2026-12-29 04:11:26.688644+01
a57adb33-9856-4e83-ae0f-184f44a7cd1b	courses.manage	courses	manage	Manage course allocations	2026-12-29 04:11:26.688644+01
62396831-6855-43cd-80ac-34e4f13451d6	subjects.view	subjects	view	View subjects	2026-12-29 04:11:26.688644+01
17c8c221-14ae-4d50-a325-92776d02d0f2	subjects.manage	subjects	manage	Manage subjects and assignments	2026-12-29 04:11:26.688644+01
77e39c42-d52b-442e-af1b-b99c9a21f4b8	timetable.manage	timetable	manage	Manage timetable entries	2026-12-29 04:11:26.688644+01
3dbb27f5-1377-4e32-ae06-b12868d93b1b	assignments.view	assignments	view	View learning assignments	2026-12-29 04:11:26.688644+01
dea7f162-c208-48ca-b5cb-f6867871aff2	assignments.manage	assignments	manage	Create and grade assignments	2026-12-29 04:11:26.688644+01
2e762f2d-3054-4625-8336-cd646dd68675	examinations.view	examinations	view	View examinations	2026-12-29 04:11:26.688644+01
4c4e0201-41f0-4132-ac3f-93206ae4787d	examinations.manage	examinations	manage	Manage examinations and attempts	2026-12-29 04:11:26.688644+01
a1d29899-a37c-4659-8d98-6bb002e011be	results.view	results	view	View authorized results	2026-12-29 04:11:26.688644+01
f3b7845c-5e41-42c6-9533-cd0e7294e167	results.manage	results	manage	Manage results and report cards	2026-12-29 04:11:26.688644+01
e8975198-2600-4004-b47b-fd9e203a62ce	communication.view	communication	view	View authorized conversations	2026-12-29 04:11:26.688644+01
a51ad640-9ac2-4eba-8bac-f51fefde2722	messages.view	messages	view	View authorized school messages	2026-12-29 04:11:26.688644+01
6ae6c6da-0803-42bb-80c6-86668564b576	messages.send	messages	send	Send authorized school messages	2026-12-29 04:11:26.688644+01
64f36c4d-9954-4d64-9e4e-22944220e78a	messages.manage	messages	manage	Manage own message conversation state	2026-12-29 04:11:26.688644+01
bc6d3a20-55ac-4902-933b-7dad6fdb8cef	communication.manage	communication	manage	Manage school communications	2026-12-29 04:11:26.688644+01
86584bba-f7d8-4e63-842d-8e7298c4ec1a	reports.view	reports	view	View school reports	2026-12-29 04:11:26.688644+01
d87f7575-4917-4427-80df-711bf61dc0f3	school.settings.view	settings	view	View school settings	2026-12-29 04:11:26.688644+01
7847f9ce-2081-4cbe-888b-8b4d11df2c07	school.settings.manage	settings	manage	Manage school settings	2026-12-29 04:11:26.688644+01
b67c1e42-9b18-4af2-852b-dcc43e8a1f64	platform.schools.view	platform.schools	view	View school directory and status	2026-12-29 04:11:26.688644+01
88d89438-dea5-484a-bb31-784ad06f7ef6	platform.schools.manage	platform.schools	manage	Manage school lifecycle	2026-12-29 04:11:26.688644+01
d8060934-84bb-426d-8638-efc6a7d5183f	platform.admins.manage	platform.admins	manage	Manage Platform Admin accounts	2026-12-29 04:11:26.688644+01
2ba10c1c-4ef2-42bb-9cf0-625eb9fae269	platform.settings.manage	platform.settings	manage	Manage global platform settings	2026-12-29 04:11:26.688644+01
6dfae14e-2c06-4be9-80a3-836e2319eb18	platform.audit.view	platform.audit	view	View platform audit records	2026-12-29 04:11:26.688644+01
df642aec-7faa-4978-902b-e3524609a175	platform.school_oversight.view	platform.school_oversight	view	View school-level operational summaries	2026-12-29 04:11:26.688644+01
44eeed1c-777e-4397-a81c-273b6016ae37	student.exams.view	student	view	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
7bc9bbe5-f802-4074-a89a-005f46ada48d	teacher.subjects.view	teacher	view	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
4bfb95da-a86a-4b98-bfb4-782fb23cca27	academics.classes.create	academics	create	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
c533ac10-956e-488e-99c8-5099c3f320ce	exams.manage	exams	manage	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
92c583fb-93c0-43d5-9edb-1b92add2ae08	student.results.view	student	view	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
46c09c88-9dac-42b5-b391-bca61120b9d7	timetable.view	timetable	view	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
eb725429-03ad-4595-8b4d-97d00e185459	teacher.class.view	teacher	view	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
94eb0b35-cb93-45f2-aca2-300c65870cc1	academics.courses.create	academics	create	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
2cd9252f-558c-4f01-aece-a7fe3c9809ce	academics.courses.edit	academics	edit	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
4b888f5d-23b9-43c8-97bb-10b8294e0def	academics.courses.delete	academics	delete	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
40908954-d05d-4b26-8495-1cfce66ca444	academics.classes.delete	academics	delete	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
03db0868-cb36-4cbc-b05f-975763b85ef3	students.delete	students	delete	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
18d00f67-78b2-4808-a258-242c296ed9d0	settings.manage	settings	manage	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
73c25f01-4dbb-435e-a4f9-7f97f40bb988	students.create	students	create	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
2ab3bb21-a5d1-483f-819a-05a4a91a42be	students.reset_password	students	reset_password	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
721f02de-ceb6-46a1-907b-1ce1054ecac4	academics.view	academics	view	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
de64861b-8efb-40b5-a3f7-82285ab5e8b8	student.assignments.view	student	view	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
df19987b-cd21-4b47-a3d2-6630fa8c4e07	exams.view	exams	view	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
5a380076-07da-4327-bdbf-5a2caa06cb2b	students.edit	students	edit	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
f29a6756-fa5a-4a60-922e-b1c643a197d0	profile.edit	profile	edit	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
ee062552-6f9f-41e6-be1e-4a13d0f565da	academics.assign_teachers	academics	assign_teachers	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
b6501a12-fd38-4531-83db-c7b26d15ac76	academics.subjects.edit	academics	edit	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
aa056abb-62cd-48d2-8604-27063ec82126	settings.view	settings	view	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
de1d0378-d8e6-43b2-a175-f6f860bfb1ab	academics.classes.edit	academics	edit	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
12a3be69-cc94-41d8-869f-6b207ec0330c	student.settings.edit	student	edit	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
2c7cd02f-678f-4cc4-85e9-5369e5ca1a0d	student.settings.view	student	view	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
bb34c5c0-497f-4899-bdad-504a75c64c28	student.materials.view	student	view	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
32ebba05-6589-4e14-8dac-435b05a9d76b	academics.subjects.create	academics	create	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
2c3eb984-fa96-4411-8752-92bb8d6ac2fd	academics.manage_subjects	academics	manage_subjects	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
372ee655-09df-438b-bbbf-b56794195bb7	academics.manage_courses	academics	manage_courses	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
04c6d99d-40e6-4fb8-b71d-8eb96dd40b8d	academics.assign_students	academics	assign_students	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
90d97c72-e434-4b51-bed5-bf0d1d11285e	academics.subjects.delete	academics	delete	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
866fe731-47d6-40b0-b53d-926a9e7ea2bc	student.notifications.view	student	view	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
f2169b4c-26a4-46ab-b1fa-a1adff3afb35	teachers.reject	teachers	reject	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
7c542146-5ffe-48df-af09-5c3b30a16a45	teachers.approve	teachers	approve	Preserved legacy access-control permission	2026-12-29 04:11:26.688644+01
312d3822-a49f-46d2-9f3a-369e94754ffb	platform.school.access	platform.school	access	Access an individually authorized school workspace	2026-12-29 04:11:27.389133+01
abf380f5-d7d7-40cf-8044-8bb4c1debb50	platform.school.academic.manage	platform.school.academic	manage	Manage academic assignments in an individually authorized school	2026-12-29 04:11:27.389133+01
b7bf6f1b-ed10-4dfe-9180-5eb0a11cdae7	platform.catalogue.view	platform.catalogue	view	View the global course and subject catalogues	2026-12-29 04:11:27.389133+01
12f97260-bc01-4123-a382-a0a1f1445c73	platform.catalogue.manage	platform.catalogue	manage	Create and maintain the global course and subject catalogues	2026-12-29 04:11:27.389133+01
\.


--
-- Data for Name: platform_admin_sessions; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.platform_admin_sessions (id, platform_admin_id, token_hash, expires_at, last_used_at, revoked_at, created_at) FROM stdin;
\.


--
-- Data for Name: platform_admins; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.platform_admins (id, username, email, password_hash, google_sub, status, created_at, updated_at, is_super_admin) FROM stdin;
2142648f-bfb2-4781-8d01-28d0505cf1be	tadese	\N	$2b$12$cXCvMLs33BjrNV83FnWbeedsidFz3o6FcuhrLl0obHU6y/MMdTYCe	\N	active	2026-12-29 04:29:27.213191+01	2026-12-29 04:29:27.213191+01	t
\.


--
-- Data for Name: platform_settings; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.platform_settings (key, value, updated_by, updated_at) FROM stdin;
\.


--
-- Data for Name: question_banks; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.question_banks (id, school_id, subject_id, name, description, created_by, created_at, updated_at) FROM stdin;
\.


--
-- Data for Name: question_options; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.question_options (id, school_id, question_id, option_key, option_text, is_correct, sort_order) FROM stdin;
\.


--
-- Data for Name: questions; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.questions (id, school_id, question_bank_id, question_type, prompt, explanation, default_marks, difficulty, is_active, created_by, created_at, updated_at) FROM stdin;
\.


--
-- Data for Name: report_card_subjects; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.report_card_subjects (id, school_id, report_card_id, subject_id, ca_score, exam_score, maximum_score, total_score, grade, teacher_comment) FROM stdin;
\.


--
-- Data for Name: report_cards; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.report_cards (id, school_id, student_id, academic_year_id, term, status, total_score, average_score, class_position, teacher_comment, principal_comment, prepared_by, published_at, created_at, updated_at) FROM stdin;
\.


--
-- Data for Name: result_records; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.result_records (id, school_id, student_id, examination_id, assignment_id, result_type, title, score, maximum_score, grade, remarks, recorded_by, recorded_at, created_at) FROM stdin;
\.


--
-- Data for Name: role_permissions; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.role_permissions (id, role_id, permission_id, created_at) FROM stdin;
538fb45a-f795-435e-9a14-05deb9edc649	35c3d586-acda-477f-886e-760029b76d74	1b4768ad-1f9b-4727-9e52-4050fd38852e	2026-12-29 04:11:26.688644+01
c1c22fa2-b586-4a90-97e9-924cb6ae228b	35c3d586-acda-477f-886e-760029b76d74	6cc13ece-7a78-419c-81a6-4503dc5bb646	2026-12-29 04:11:26.688644+01
da056662-6e25-4a5c-8ca5-1f09434ec6af	35c3d586-acda-477f-886e-760029b76d74	7f1914c9-18bf-4146-abb6-afc4b2491054	2026-12-29 04:11:26.688644+01
f41d57e3-42cf-45d3-ae23-10377775d9ce	64ee9d02-107c-4aab-87d7-4ff809a3512b	1b4768ad-1f9b-4727-9e52-4050fd38852e	2026-12-29 04:11:26.688644+01
6b40559d-4339-49cb-b297-277b5773fe7c	64ee9d02-107c-4aab-87d7-4ff809a3512b	6cc13ece-7a78-419c-81a6-4503dc5bb646	2026-12-29 04:11:26.688644+01
2c581172-8908-4062-9643-9e85dcf86d3f	64ee9d02-107c-4aab-87d7-4ff809a3512b	7f1914c9-18bf-4146-abb6-afc4b2491054	2026-12-29 04:11:26.688644+01
f7ede687-c1ce-4d06-966e-48fbcf542a1b	848a63f5-cd9b-451b-83c8-484d526d91f3	1b4768ad-1f9b-4727-9e52-4050fd38852e	2026-12-29 04:11:26.688644+01
82082d89-d6e4-4fcc-a996-170becebef80	848a63f5-cd9b-451b-83c8-484d526d91f3	6cc13ece-7a78-419c-81a6-4503dc5bb646	2026-12-29 04:11:26.688644+01
bb42ac2c-40ff-4008-80dc-2c5ba980d446	848a63f5-cd9b-451b-83c8-484d526d91f3	7f1914c9-18bf-4146-abb6-afc4b2491054	2026-12-29 04:11:26.688644+01
045fc6cb-d0c6-4914-bfaa-80fbb21e8e13	0f747346-d3d5-414a-a62e-cd63f240cade	1b4768ad-1f9b-4727-9e52-4050fd38852e	2026-12-29 04:11:26.688644+01
37994a97-ccf9-4a19-b465-f73818f3a815	0f747346-d3d5-414a-a62e-cd63f240cade	6cc13ece-7a78-419c-81a6-4503dc5bb646	2026-12-29 04:11:26.688644+01
eff9c9db-9bbf-401e-82de-9d751e0be5aa	0f747346-d3d5-414a-a62e-cd63f240cade	7f1914c9-18bf-4146-abb6-afc4b2491054	2026-12-29 04:11:26.688644+01
87317dfd-affe-4fca-b6bf-cfe86dcda425	848a63f5-cd9b-451b-83c8-484d526d91f3	8a08d688-f9af-4270-b57b-0d0a7130a62e	2026-12-29 04:11:26.688644+01
e3d4525b-a29b-4a35-a6c7-e24c43668f8b	848a63f5-cd9b-451b-83c8-484d526d91f3	ca8d44ca-85cd-4113-9fa8-a047cd9d63e5	2026-12-29 04:11:26.688644+01
2d11ddf0-1a81-49ef-8e3e-52d00eceec22	0f747346-d3d5-414a-a62e-cd63f240cade	7bc9bbe5-f802-4074-a89a-005f46ada48d	2026-12-29 04:11:26.688644+01
2db28c39-e91e-4c18-a016-27cfe9bfdb08	0f747346-d3d5-414a-a62e-cd63f240cade	eb725429-03ad-4595-8b4d-97d00e185459	2026-12-29 04:11:26.688644+01
5c15d41e-cc07-4540-ba2d-e62b76e90d8d	64ee9d02-107c-4aab-87d7-4ff809a3512b	f1353a51-4f49-4edf-ae8a-c1dd1adf7d4f	2026-12-29 04:11:26.688644+01
b83a4c8a-9ea7-496a-aa78-a827726a85f0	64ee9d02-107c-4aab-87d7-4ff809a3512b	058b1508-3026-4ae5-a2d8-9ea0f35acee5	2026-12-29 04:11:26.688644+01
91e19039-da36-4558-9649-5334f7168534	64ee9d02-107c-4aab-87d7-4ff809a3512b	77e39c42-d52b-442e-af1b-b99c9a21f4b8	2026-12-29 04:11:26.688644+01
82c8f775-fed5-40d3-9c43-839a83d1fd1a	64ee9d02-107c-4aab-87d7-4ff809a3512b	a1d29899-a37c-4659-8d98-6bb002e011be	2026-12-29 04:11:26.688644+01
8fc5b8c3-f6c8-47c4-a8f7-2b770529fd8b	64ee9d02-107c-4aab-87d7-4ff809a3512b	4bfb95da-a86a-4b98-bfb4-782fb23cca27	2026-12-29 04:11:26.688644+01
ac83ff68-7c23-4487-8f26-1b596c60ce13	64ee9d02-107c-4aab-87d7-4ff809a3512b	c533ac10-956e-488e-99c8-5099c3f320ce	2026-12-29 04:11:26.688644+01
82c8b2ad-1999-4bba-b2cf-ce0b332e9606	64ee9d02-107c-4aab-87d7-4ff809a3512b	46c09c88-9dac-42b5-b391-bca61120b9d7	2026-12-29 04:11:26.688644+01
afdee2e7-7c40-407d-9d78-58384235756c	64ee9d02-107c-4aab-87d7-4ff809a3512b	94eb0b35-cb93-45f2-aca2-300c65870cc1	2026-12-29 04:11:26.688644+01
c9c83171-5ea2-4de0-b343-eaf26e16b32a	64ee9d02-107c-4aab-87d7-4ff809a3512b	2cd9252f-558c-4f01-aece-a7fe3c9809ce	2026-12-29 04:11:26.688644+01
b8b8be69-6cd4-4517-b6ba-331789966581	64ee9d02-107c-4aab-87d7-4ff809a3512b	4b888f5d-23b9-43c8-97bb-10b8294e0def	2026-12-29 04:11:26.688644+01
95f82cf7-bd41-4fef-bedc-57d92796f3f1	64ee9d02-107c-4aab-87d7-4ff809a3512b	40908954-d05d-4b26-8495-1cfce66ca444	2026-12-29 04:11:26.688644+01
0e563e3c-0561-4d7d-b267-9e24da4fd587	64ee9d02-107c-4aab-87d7-4ff809a3512b	03db0868-cb36-4cbc-b05f-975763b85ef3	2026-12-29 04:11:26.688644+01
7af61a35-a875-4b02-bbdb-7906c17c3c9c	64ee9d02-107c-4aab-87d7-4ff809a3512b	18d00f67-78b2-4808-a258-242c296ed9d0	2026-12-29 04:11:26.688644+01
46b82ab8-54f3-4f11-b9fd-fee0cafac5fc	64ee9d02-107c-4aab-87d7-4ff809a3512b	73c25f01-4dbb-435e-a4f9-7f97f40bb988	2026-12-29 04:11:26.688644+01
0462a27d-24db-486a-8684-f169763738f2	64ee9d02-107c-4aab-87d7-4ff809a3512b	2ab3bb21-a5d1-483f-819a-05a4a91a42be	2026-12-29 04:11:26.688644+01
c3b721de-afd2-46f6-ab93-bee2aeda8e3e	64ee9d02-107c-4aab-87d7-4ff809a3512b	721f02de-ceb6-46a1-907b-1ce1054ecac4	2026-12-29 04:11:26.688644+01
828a9e37-b2cd-4f93-99f1-51564949f7e2	64ee9d02-107c-4aab-87d7-4ff809a3512b	df19987b-cd21-4b47-a3d2-6630fa8c4e07	2026-12-29 04:11:26.688644+01
b1efe594-9409-4fda-9758-63d91bd5c697	64ee9d02-107c-4aab-87d7-4ff809a3512b	5a380076-07da-4327-bdbf-5a2caa06cb2b	2026-12-29 04:11:26.688644+01
69e6a1dd-80a6-4ff0-a989-d48e4daf96b1	64ee9d02-107c-4aab-87d7-4ff809a3512b	f29a6756-fa5a-4a60-922e-b1c643a197d0	2026-12-29 04:11:26.688644+01
c9c90f16-7282-44e2-8408-2f881ed95c3c	64ee9d02-107c-4aab-87d7-4ff809a3512b	ee062552-6f9f-41e6-be1e-4a13d0f565da	2026-12-29 04:11:26.688644+01
e8493187-78d2-4356-bc26-9a4cea580912	64ee9d02-107c-4aab-87d7-4ff809a3512b	b6501a12-fd38-4531-83db-c7b26d15ac76	2026-12-29 04:11:26.688644+01
dc93a13c-9056-4927-8e0c-f08eb5095880	64ee9d02-107c-4aab-87d7-4ff809a3512b	aa056abb-62cd-48d2-8604-27063ec82126	2026-12-29 04:11:26.688644+01
492df1e6-dd58-48a6-86df-8d9fadd59981	64ee9d02-107c-4aab-87d7-4ff809a3512b	de1d0378-d8e6-43b2-a175-f6f860bfb1ab	2026-12-29 04:11:26.688644+01
7f635b3e-cadd-4fc3-89c1-72b86eb7be92	64ee9d02-107c-4aab-87d7-4ff809a3512b	32ebba05-6589-4e14-8dac-435b05a9d76b	2026-12-29 04:11:26.688644+01
a6889a6b-8aaf-4daa-bbf8-f8eb7226b3fb	64ee9d02-107c-4aab-87d7-4ff809a3512b	04c6d99d-40e6-4fb8-b71d-8eb96dd40b8d	2026-12-29 04:11:26.688644+01
c7a0eb84-6e91-473a-8704-43960e0577ff	64ee9d02-107c-4aab-87d7-4ff809a3512b	90d97c72-e434-4b51-bed5-bf0d1d11285e	2026-12-29 04:11:26.688644+01
f40efde9-3290-4dfe-bb9f-240f1243d038	64ee9d02-107c-4aab-87d7-4ff809a3512b	f2169b4c-26a4-46ab-b1fa-a1adff3afb35	2026-12-29 04:11:26.688644+01
5be752b8-042b-47c4-8969-2e523f269494	64ee9d02-107c-4aab-87d7-4ff809a3512b	7c542146-5ffe-48df-af09-5c3b30a16a45	2026-12-29 04:11:26.688644+01
93929034-0d2f-4fb4-8d01-77c5b62a9213	848a63f5-cd9b-451b-83c8-484d526d91f3	a51ad640-9ac2-4eba-8bac-f51fefde2722	2026-12-29 04:11:26.688644+01
e528941e-0e8e-4a0d-8ffd-f317851da794	848a63f5-cd9b-451b-83c8-484d526d91f3	6ae6c6da-0803-42bb-80c6-86668564b576	2026-12-29 04:11:26.688644+01
88a4f0ed-86b4-4916-8014-0c31da3ee2cb	0f747346-d3d5-414a-a62e-cd63f240cade	a51ad640-9ac2-4eba-8bac-f51fefde2722	2026-12-29 04:11:26.688644+01
7a41fd48-a77f-4ce3-b422-99f5303b0d15	0f747346-d3d5-414a-a62e-cd63f240cade	6ae6c6da-0803-42bb-80c6-86668564b576	2026-12-29 04:11:26.688644+01
60d8f2c6-cc98-487f-bda4-3fe3835f6afd	64ee9d02-107c-4aab-87d7-4ff809a3512b	a51ad640-9ac2-4eba-8bac-f51fefde2722	2026-12-29 04:11:26.688644+01
1c11b75a-a3c7-425b-81de-0fc2268e2adf	64ee9d02-107c-4aab-87d7-4ff809a3512b	6ae6c6da-0803-42bb-80c6-86668564b576	2026-12-29 04:11:26.688644+01
04cebcaf-7c0e-4c7c-9d5e-675d8c2cb12c	64ee9d02-107c-4aab-87d7-4ff809a3512b	64f36c4d-9954-4d64-9e4e-22944220e78a	2026-12-29 04:11:26.688644+01
14be29f5-a8d9-420b-9e57-998baecaa296	64ee9d02-107c-4aab-87d7-4ff809a3512b	ef68114e-ca9b-4e6e-bc64-63a17c8bcae4	2026-12-29 04:11:26.688644+01
fe54cdfe-f9a7-4b43-88b5-2d75328ba54d	64ee9d02-107c-4aab-87d7-4ff809a3512b	0d06a735-82c5-46c3-a30d-6d4f68251749	2026-12-29 04:11:26.688644+01
20808532-0fb9-47a6-90db-eca676f5858a	64ee9d02-107c-4aab-87d7-4ff809a3512b	c498def6-728d-4485-a549-75a1562460e6	2026-12-29 04:11:26.688644+01
424dd64d-7223-4948-aa2a-f0de2a9057f7	64ee9d02-107c-4aab-87d7-4ff809a3512b	b846eb90-e2e5-42e4-80f8-eb8f20e70029	2026-12-29 04:11:26.688644+01
463b1f1f-3ee2-4088-bc24-5af05872bee5	64ee9d02-107c-4aab-87d7-4ff809a3512b	23efb502-dca4-4672-856f-45211d91d91f	2026-12-29 04:11:26.688644+01
84b8d3f1-2dd3-409e-bc10-8d7f3c4fcc87	64ee9d02-107c-4aab-87d7-4ff809a3512b	a57adb33-9856-4e83-ae0f-184f44a7cd1b	2026-12-29 04:11:26.688644+01
74bfb324-1bf6-43d6-ac18-1c01393936fb	64ee9d02-107c-4aab-87d7-4ff809a3512b	62396831-6855-43cd-80ac-34e4f13451d6	2026-12-29 04:11:26.688644+01
f5cf0fc9-bd63-423e-b7b5-9a2765baa8c8	64ee9d02-107c-4aab-87d7-4ff809a3512b	17c8c221-14ae-4d50-a325-92776d02d0f2	2026-12-29 04:11:26.688644+01
d48a0451-3382-4c55-a62a-ac27cf7b0fb0	64ee9d02-107c-4aab-87d7-4ff809a3512b	3dbb27f5-1377-4e32-ae06-b12868d93b1b	2026-12-29 04:11:26.688644+01
6c1289bb-cacf-4fec-bd52-02f11e2c1164	64ee9d02-107c-4aab-87d7-4ff809a3512b	dea7f162-c208-48ca-b5cb-f6867871aff2	2026-12-29 04:11:26.688644+01
58dc89de-cfca-4ff2-a605-97353424ffad	64ee9d02-107c-4aab-87d7-4ff809a3512b	2e762f2d-3054-4625-8336-cd646dd68675	2026-12-29 04:11:26.688644+01
d188a688-4ce8-4910-b52b-8e8e782fca63	64ee9d02-107c-4aab-87d7-4ff809a3512b	4c4e0201-41f0-4132-ac3f-93206ae4787d	2026-12-29 04:11:26.688644+01
6d9abc93-1a9f-4208-81e7-a466d7e8d9e0	64ee9d02-107c-4aab-87d7-4ff809a3512b	f3b7845c-5e41-42c6-9533-cd0e7294e167	2026-12-29 04:11:26.688644+01
7f26e365-9933-4488-abd1-b0a27cb1ca3d	64ee9d02-107c-4aab-87d7-4ff809a3512b	e8975198-2600-4004-b47b-fd9e203a62ce	2026-12-29 04:11:26.688644+01
67dd7438-e478-4183-82db-71d9f9cd718f	64ee9d02-107c-4aab-87d7-4ff809a3512b	bc6d3a20-55ac-4902-933b-7dad6fdb8cef	2026-12-29 04:11:26.688644+01
742ae64a-9d30-48de-b872-5112aced45ee	64ee9d02-107c-4aab-87d7-4ff809a3512b	86584bba-f7d8-4e63-842d-8e7298c4ec1a	2026-12-29 04:11:26.688644+01
0828d2b8-bfa7-4465-8c1e-75ccbc3fba03	64ee9d02-107c-4aab-87d7-4ff809a3512b	d87f7575-4917-4427-80df-711bf61dc0f3	2026-12-29 04:11:26.688644+01
096c5286-49ff-4964-9238-7ceafc956be6	64ee9d02-107c-4aab-87d7-4ff809a3512b	7847f9ce-2081-4cbe-888b-8b4d11df2c07	2026-12-29 04:11:26.688644+01
0d324b65-4851-4151-994c-18ccb440eca7	35c3d586-acda-477f-886e-760029b76d74	b67c1e42-9b18-4af2-852b-dcc43e8a1f64	2026-12-29 04:11:26.688644+01
f413fa93-206d-4c9f-8d09-240e5c21445f	35c3d586-acda-477f-886e-760029b76d74	88d89438-dea5-484a-bb31-784ad06f7ef6	2026-12-29 04:11:26.688644+01
1fbb72d5-21a3-477a-a305-1a2836aa992c	35c3d586-acda-477f-886e-760029b76d74	d8060934-84bb-426d-8638-efc6a7d5183f	2026-12-29 04:11:26.688644+01
9d3c3672-79af-467d-b294-34e6d041a9ad	35c3d586-acda-477f-886e-760029b76d74	2ba10c1c-4ef2-42bb-9cf0-625eb9fae269	2026-12-29 04:11:26.688644+01
35ab91ad-070a-4bc7-9611-ddd9f57380f9	35c3d586-acda-477f-886e-760029b76d74	6dfae14e-2c06-4be9-80a3-836e2319eb18	2026-12-29 04:11:26.688644+01
b4225a26-4dd4-470e-9568-530d57554548	35c3d586-acda-477f-886e-760029b76d74	df642aec-7faa-4978-902b-e3524609a175	2026-12-29 04:11:26.688644+01
f3120e48-5e7d-47b1-ad47-473b8865fdee	35c3d586-acda-477f-886e-760029b76d74	b7bf6f1b-ed10-4dfe-9180-5eb0a11cdae7	2026-12-29 16:12:06.135393+01
4149c4d4-1a5e-4cb9-aff3-b135c9a753e4	35c3d586-acda-477f-886e-760029b76d74	12f97260-bc01-4123-a382-a0a1f1445c73	2026-12-29 16:12:06.135393+01
\.


--
-- Data for Name: roles; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.roles (id, school_id, key, name, scope, created_at) FROM stdin;
848a63f5-cd9b-451b-83c8-484d526d91f3	\N	student	Student	platform	2026-12-29 04:11:26.347644+01
0f747346-d3d5-414a-a62e-cd63f240cade	\N	teacher	Teacher	platform	2026-12-29 04:11:26.347644+01
64ee9d02-107c-4aab-87d7-4ff809a3512b	\N	school_admin	School Admin	platform	2026-12-29 04:11:26.347644+01
35c3d586-acda-477f-886e-760029b76d74	\N	platform_admin	Platform Admin	platform	2026-12-29 04:11:26.347644+01
\.


--
-- Data for Name: schema_migrations; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.schema_migrations (filename, applied_at) FROM stdin;
20261225_core_schema.sql	2026-12-29 04:11:25.357484+01
20261226_database_only_school_data.sql	2026-12-29 04:11:25.467633+01
20261226_platform_admin_accounts.sql	2026-12-29 04:11:25.499296+01
20261226_school_admin_policy_acceptance.sql	2026-12-29 04:11:25.53343+01
20261226_school_admin_unassigned_accounts.sql	2026-12-29 04:11:25.540864+01
20261226_staff_login_lookup_functions.sql	2026-12-29 04:11:25.56019+01
20261226_student_profile_data.sql	2026-12-29 04:11:25.569777+01
20261226_student_risk_based_pin_auth.sql	2026-12-29 04:11:25.57845+01
20261226_teacher_invitation_and_assignment.sql	2026-12-29 04:11:25.610148+01
20261226_z_school_admin_unassigned_constraint.sql	2026-12-29 04:11:25.664518+01
20261226_zz_platform_dashboard_statistics.sql	2026-12-29 04:11:25.673652+01
20261226_zz_remove_student_pin_auth.sql	2026-12-29 04:11:25.680778+01
20261226_zzz_academic_management.sql	2026-12-29 04:11:25.710378+01
20261226_zzz_platform_teacher_assignment_authority.sql	2026-12-29 04:11:25.777727+01
20261226_zzzz_academic_course_codes.sql	2026-12-29 04:11:25.782472+01
20261227_platform_access_control_id_ambiguity.sql	2026-12-29 04:11:25.795063+01
20261227_school_admin_auth_methods.sql	2026-12-29 04:11:25.801209+01
20261227_school_admin_identity_uniqueness.sql	2026-12-29 04:11:25.814586+01
20261227_secure_messaging.sql	2026-12-29 04:11:25.885959+01
20261227_user_access_permissions.sql	2026-12-29 04:11:25.926689+01
20261228_platform_access_control_rls.sql	2026-12-29 04:11:25.96962+01
20261228_platform_access_control_z_function_owner.sql	2026-12-29 04:11:25.976798+01
20261228_school_timetable.sql	2026-12-29 04:11:25.984009+01
20261228_student_default_dashboard_permission.sql	2026-12-29 04:11:26.017258+01
20261228_teacher_default_dashboard_permission.sql	2026-12-29 04:11:26.024633+01
20261228_v2_m0001_extensions_and_schemas.sql	2026-12-29 04:11:26.029842+01
20261228_v2_m0002_identity.sql	2026-12-29 04:11:26.347644+01
20261228_v2_m0003_schools.sql	2026-12-29 04:11:26.626757+01
20261228_v2_m0004_permissions.sql	2026-12-29 04:11:26.688644+01
20261228_v2_m0005_catalogue.sql	2026-12-29 04:11:26.81559+01
20261228_v2_m0006_academic_delivery.sql	2026-12-29 04:11:26.84342+01
20261228_v2_m0007_learning_and_cbt.sql	2026-12-29 04:11:26.96991+01
20261228_v2_m0008_results_comms_ops.sql	2026-12-29 04:11:27.13466+01
20261228_v2_m0009_constraints.sql	2026-12-29 04:11:27.276478+01
20261229_class_course_relationship.sql	2026-12-29 04:11:27.346407+01
20261229_grant_teacher_assignments_read.sql	2026-12-29 04:11:27.37243+01
20261230_teacher_password_login.sql	2026-12-29 04:11:27.375421+01
20261231_student_workspace_default_permissions.sql	2026-12-29 04:11:27.380878+01
20261231_v2_m0010_rls.sql	2026-12-29 04:11:27.389133+01
20261231_v2_m0011_security_fixes.sql	2026-12-29 04:11:27.537433+01
20261231_v2_m0012_legacy_school_session_lookup.sql	2026-12-29 04:11:27.635398+01
20261231_v2_m0013_teacher_invitation_ambiguity.sql	2026-12-29 04:11:27.64691+01
20261231_v2_m0014_teacher_invitation_return_types.sql	2026-12-29 04:11:27.654728+01
20261231_v2_m0015_platform_catalogue_and_unassigned_admin_login.sql	2026-12-29 04:11:27.660491+01
20261231_v2_m0016_platform_school_admin_identity_lookup.sql	2026-12-29 04:11:27.679855+01
20261231_v2_m0018_platform_catalogue_subject_access.sql	2026-12-29 17:21:47.859966+01
20261231_v2_m0019_platform_examination_oversight.sql	2026-12-29 18:01:03.629529+01
\.


--
-- Data for Name: school_admin_applications; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.school_admin_applications (id, country, state, city, address, postal_code, website, first_name, middle_name, last_name, gender, job_title, mobile_number, alternate_mobile_number, google_email, google_sub, school_phone, school_email, status, assigned_school_id, permissions, rejection_reason, submitted_at, reviewed_at, terms_version, privacy_version, acceptable_use_version, policies_accepted_at, auth_method, username, password_hash, school_name, contact_email) FROM stdin;
\.


--
-- Data for Name: school_admin_identity_phone_keys; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.school_admin_identity_phone_keys (normalized_phone, identity_id, created_at) FROM stdin;
\.


--
-- Data for Name: school_admin_identity_registry; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.school_admin_identity_registry (id, application_id, user_id, auth_method, normalized_email, normalized_username, normalized_school_key, google_sub, created_at) FROM stdin;
\.


--
-- Data for Name: school_invitations; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.school_invitations (id, school_id, email, role_id, token_hash, status, invited_by, expires_at, accepted_at, created_at) FROM stdin;
\.


--
-- Data for Name: school_memberships; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.school_memberships (id, user_id, school_id, role_id, status, joined_at, created_at) FROM stdin;
315a798a-07d3-4bcf-af6b-868086a8f919	2142648f-bfb2-4781-8d01-28d0505cf1be	\N	35c3d586-acda-477f-886e-760029b76d74	active	2026-12-29 04:29:27.213191+01	2026-12-29 04:29:27.213191+01
\.


--
-- Data for Name: school_settings; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.school_settings (school_id, settings, updated_by, updated_at) FROM stdin;
\.


--
-- Data for Name: school_user_sessions; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.school_user_sessions (id, school_id, user_id, token_hash, expires_at, last_used_at, revoked_at, created_at) FROM stdin;
\.


--
-- Data for Name: schools; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.schools (id, name, slug, registration_enabled, status, created_at, updated_at, school_code, country, state, city, address) FROM stdin;
11111111-1111-4111-8111-111111111111	KidsTech Global	kidstech-global	t	active	2026-12-29 04:11:25.357484+01	2026-12-29 04:11:25.357484+01	482716	\N	\N	\N	\N
\.


--
-- Data for Name: student_answers; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.student_answers (id, school_id, attempt_id, exam_question_id, selected_option_ids, answer_text, awarded_marks, feedback, answered_at) FROM stdin;
\.


--
-- Data for Name: student_class_assignments; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.student_class_assignments (school_id, class_id, student_id, assigned_at) FROM stdin;
\.


--
-- Data for Name: student_course_assignments; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.student_course_assignments (school_id, course_id, student_id, assigned_at) FROM stdin;
\.


--
-- Data for Name: student_enrolments; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.student_enrolments (id, school_id, class_id, student_id, status, enrolled_at, created_at) FROM stdin;
\.


--
-- Data for Name: student_invitations; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.student_invitations (id, school_id, code_hash, expires_at, max_uses, uses, revoked_at, created_at) FROM stdin;
\.


--
-- Data for Name: student_password_reset_codes; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.student_password_reset_codes (id, school_id, user_id, code_hash, expires_at, used_at, created_by, created_at) FROM stdin;
\.


--
-- Data for Name: subjects; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.subjects (id, course_id, name, created_at, code, status) FROM stdin;
\.


--
-- Data for Name: teacher_assignments; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.teacher_assignments (teacher_id, school_id, is_class_teacher, class_id, assigned_by, assigned_at, updated_at, id, role_type, subject_id, course_id, created_at) FROM stdin;
\.


--
-- Data for Name: teacher_invitations; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.teacher_invitations (id, email, first_name, last_name, token_hash, expires_at, accepted_at, revoked_at, created_by, created_at) FROM stdin;
\.


--
-- Data for Name: teacher_sessions; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.teacher_sessions (id, teacher_id, token_hash, expires_at, last_used_at, revoked_at, created_at) FROM stdin;
\.


--
-- Data for Name: teacher_subject_assignments; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.teacher_subject_assignments (school_id, subject_id, teacher_id, assigned_at) FROM stdin;
\.


--
-- Data for Name: timetable_entries; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.timetable_entries (id, school_id, class_id, subject_id, teacher_id, day_of_week, start_time, end_time, room, status, created_by, created_at, updated_at) FROM stdin;
\.


--
-- Data for Name: user_access_permissions; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.user_access_permissions (user_id, role, permissions, granted_by, updated_at) FROM stdin;
\.


--
-- Data for Name: user_permission_overrides; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.user_permission_overrides (id, user_id, school_id, permission_id, effect, reason, created_at, created_by) FROM stdin;
5790b527-ae97-4886-a7c3-524e0633ebd9	2142648f-bfb2-4781-8d01-28d0505cf1be	11111111-1111-4111-8111-111111111111	312d3822-a49f-46d2-9f3a-369e94754ffb	allow	Authorized Platform Admin access to KidsTech Global academic workspace	2026-12-29 15:50:27.019422+01	2142648f-bfb2-4781-8d01-28d0505cf1be
b1827905-ae3f-48ec-960e-219a9ec85741	2142648f-bfb2-4781-8d01-28d0505cf1be	11111111-1111-4111-8111-111111111111	abf380f5-d7d7-40cf-8044-8bb4c1debb50	allow	Authorized Platform Admin access to KidsTech Global academic workspace	2026-12-29 15:50:27.019422+01	2142648f-bfb2-4781-8d01-28d0505cf1be
\.


--
-- Data for Name: user_profiles; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.user_profiles (id, user_id, phone, avatar_url, locale, created_at, updated_at) FROM stdin;
\.


--
-- Data for Name: users; Type: TABLE DATA; Schema: public; Owner: postgres
--

COPY public.users (id, school_id, first_name, middle_name, last_name, username, email, phone_number, password_hash, google_sub, role, status, must_change_password, password_changed_at, approved_at, approved_by, rejection_reason, created_at, updated_at, profile_data, auth_method, full_name, is_active) FROM stdin;
2142648f-bfb2-4781-8d01-28d0505cf1be	\N	tadese	\N	Platform Admin	tadese	\N	\N	$2b$12$cXCvMLs33BjrNV83FnWbeedsidFz3o6FcuhrLl0obHU6y/MMdTYCe	\N	platform_admin	active	f	\N	\N	\N	\N	2026-12-29 04:29:27.213191+01	2026-12-29 04:29:27.213191+01	{}	google	tadese	t
\.


--
-- Name: academic_years academic_years_id_school_unique; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.academic_years
    ADD CONSTRAINT academic_years_id_school_unique UNIQUE (id, school_id);


--
-- Name: academic_years academic_years_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.academic_years
    ADD CONSTRAINT academic_years_pkey PRIMARY KEY (id);


--
-- Name: academic_years academic_years_school_name_unique; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.academic_years
    ADD CONSTRAINT academic_years_school_name_unique UNIQUE (school_id, name);


--
-- Name: admin_login_usernames admin_login_usernames_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.admin_login_usernames
    ADD CONSTRAINT admin_login_usernames_pkey PRIMARY KEY (username);


--
-- Name: admin_login_usernames admin_login_usernames_platform_admin_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.admin_login_usernames
    ADD CONSTRAINT admin_login_usernames_platform_admin_id_key UNIQUE (platform_admin_id);


--
-- Name: assignment_grades assignment_grades_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignment_grades
    ADD CONSTRAINT assignment_grades_pkey PRIMARY KEY (id);


--
-- Name: assignment_grades assignment_grades_submission_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignment_grades
    ADD CONSTRAINT assignment_grades_submission_id_key UNIQUE (submission_id);


--
-- Name: assignment_submissions assignment_submissions_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignment_submissions
    ADD CONSTRAINT assignment_submissions_id_school_id_key UNIQUE (id, school_id);


--
-- Name: assignment_submissions assignment_submissions_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignment_submissions
    ADD CONSTRAINT assignment_submissions_pkey PRIMARY KEY (id);


--
-- Name: assignment_submissions assignment_submissions_school_id_assignment_id_student_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignment_submissions
    ADD CONSTRAINT assignment_submissions_school_id_assignment_id_student_id_key UNIQUE (school_id, assignment_id, student_id);


--
-- Name: assignments assignments_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_id_school_id_key UNIQUE (id, school_id);


--
-- Name: assignments assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_pkey PRIMARY KEY (id);


--
-- Name: audit_logs audit_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_pkey PRIMARY KEY (id);


--
-- Name: auth_sessions auth_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_pkey PRIMARY KEY (id);


--
-- Name: auth_sessions auth_sessions_refresh_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_refresh_token_hash_key UNIQUE (refresh_token_hash);


--
-- Name: class_courses class_courses_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.class_courses
    ADD CONSTRAINT class_courses_pkey PRIMARY KEY (class_id, course_id);


--
-- Name: class_teacher_assignments class_teacher_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.class_teacher_assignments
    ADD CONSTRAINT class_teacher_assignments_pkey PRIMARY KEY (class_id, teacher_id);


--
-- Name: classes classes_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.classes
    ADD CONSTRAINT classes_id_school_id_key UNIQUE (id, school_id);


--
-- Name: classes classes_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.classes
    ADD CONSTRAINT classes_pkey PRIMARY KEY (id);


--
-- Name: classes classes_school_id_name_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.classes
    ADD CONSTRAINT classes_school_id_name_key UNIQUE (school_id, name);


--
-- Name: conversation_participants conversation_participants_conversation_id_school_id_partici_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.conversation_participants
    ADD CONSTRAINT conversation_participants_conversation_id_school_id_partici_key UNIQUE (conversation_id, school_id, participant_type, participant_id);


--
-- Name: conversation_participants conversation_participants_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.conversation_participants
    ADD CONSTRAINT conversation_participants_pkey PRIMARY KEY (conversation_id, participant_type, participant_id);


--
-- Name: conversations conversations_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_id_school_id_key UNIQUE (id, school_id);


--
-- Name: conversations conversations_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_pkey PRIMARY KEY (id);


--
-- Name: courses courses_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.courses
    ADD CONSTRAINT courses_pkey PRIMARY KEY (id);


--
-- Name: exam_attempts exam_attempts_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.exam_attempts
    ADD CONSTRAINT exam_attempts_id_school_id_key UNIQUE (id, school_id);


--
-- Name: exam_attempts exam_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.exam_attempts
    ADD CONSTRAINT exam_attempts_pkey PRIMARY KEY (id);


--
-- Name: exam_attempts exam_attempts_school_id_examination_id_student_id_attempt_n_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.exam_attempts
    ADD CONSTRAINT exam_attempts_school_id_examination_id_student_id_attempt_n_key UNIQUE (school_id, examination_id, student_id, attempt_number);


--
-- Name: exam_questions exam_questions_examination_id_question_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.exam_questions
    ADD CONSTRAINT exam_questions_examination_id_question_id_key UNIQUE (examination_id, question_id);


--
-- Name: exam_questions exam_questions_examination_id_sort_order_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.exam_questions
    ADD CONSTRAINT exam_questions_examination_id_sort_order_key UNIQUE (examination_id, sort_order);


--
-- Name: exam_questions exam_questions_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.exam_questions
    ADD CONSTRAINT exam_questions_id_school_id_key UNIQUE (id, school_id);


--
-- Name: exam_questions exam_questions_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.exam_questions
    ADD CONSTRAINT exam_questions_pkey PRIMARY KEY (id);


--
-- Name: examinations examinations_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.examinations
    ADD CONSTRAINT examinations_id_school_id_key UNIQUE (id, school_id);


--
-- Name: examinations examinations_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.examinations
    ADD CONSTRAINT examinations_pkey PRIMARY KEY (id);


--
-- Name: file_assets file_assets_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.file_assets
    ADD CONSTRAINT file_assets_id_school_id_key UNIQUE (id, school_id);


--
-- Name: file_assets file_assets_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.file_assets
    ADD CONSTRAINT file_assets_pkey PRIMARY KEY (id);


--
-- Name: file_assets file_assets_school_id_storage_key_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.file_assets
    ADD CONSTRAINT file_assets_school_id_storage_key_key UNIQUE (school_id, storage_key);


--
-- Name: learning_materials learning_materials_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.learning_materials
    ADD CONSTRAINT learning_materials_id_school_id_key UNIQUE (id, school_id);


--
-- Name: learning_materials learning_materials_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.learning_materials
    ADD CONSTRAINT learning_materials_pkey PRIMARY KEY (id);


--
-- Name: messages messages_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_pkey PRIMARY KEY (id);


--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);


--
-- Name: permissions permissions_key_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.permissions
    ADD CONSTRAINT permissions_key_key UNIQUE (key);


--
-- Name: permissions permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.permissions
    ADD CONSTRAINT permissions_pkey PRIMARY KEY (id);


--
-- Name: platform_admin_sessions platform_admin_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_admin_sessions
    ADD CONSTRAINT platform_admin_sessions_pkey PRIMARY KEY (id);


--
-- Name: platform_admin_sessions platform_admin_sessions_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_admin_sessions
    ADD CONSTRAINT platform_admin_sessions_token_hash_key UNIQUE (token_hash);


--
-- Name: platform_admins platform_admins_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_admins
    ADD CONSTRAINT platform_admins_pkey PRIMARY KEY (id);


--
-- Name: platform_settings platform_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_settings
    ADD CONSTRAINT platform_settings_pkey PRIMARY KEY (key);


--
-- Name: question_banks question_banks_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.question_banks
    ADD CONSTRAINT question_banks_id_school_id_key UNIQUE (id, school_id);


--
-- Name: question_banks question_banks_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.question_banks
    ADD CONSTRAINT question_banks_pkey PRIMARY KEY (id);


--
-- Name: question_options question_options_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.question_options
    ADD CONSTRAINT question_options_pkey PRIMARY KEY (id);


--
-- Name: question_options question_options_question_id_option_key_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.question_options
    ADD CONSTRAINT question_options_question_id_option_key_key UNIQUE (question_id, option_key);


--
-- Name: questions questions_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.questions
    ADD CONSTRAINT questions_id_school_id_key UNIQUE (id, school_id);


--
-- Name: questions questions_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.questions
    ADD CONSTRAINT questions_pkey PRIMARY KEY (id);


--
-- Name: report_card_subjects report_card_subjects_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.report_card_subjects
    ADD CONSTRAINT report_card_subjects_pkey PRIMARY KEY (id);


--
-- Name: report_card_subjects report_card_subjects_report_card_id_subject_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.report_card_subjects
    ADD CONSTRAINT report_card_subjects_report_card_id_subject_id_key UNIQUE (report_card_id, subject_id);


--
-- Name: report_cards report_cards_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.report_cards
    ADD CONSTRAINT report_cards_id_school_id_key UNIQUE (id, school_id);


--
-- Name: report_cards report_cards_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.report_cards
    ADD CONSTRAINT report_cards_pkey PRIMARY KEY (id);


--
-- Name: report_cards report_cards_school_id_student_id_academic_year_id_term_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.report_cards
    ADD CONSTRAINT report_cards_school_id_student_id_academic_year_id_term_key UNIQUE (school_id, student_id, academic_year_id, term);


--
-- Name: result_records result_records_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.result_records
    ADD CONSTRAINT result_records_id_school_id_key UNIQUE (id, school_id);


--
-- Name: result_records result_records_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.result_records
    ADD CONSTRAINT result_records_pkey PRIMARY KEY (id);


--
-- Name: role_permissions role_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.role_permissions
    ADD CONSTRAINT role_permissions_pkey PRIMARY KEY (id);


--
-- Name: role_permissions role_permissions_role_permission_unique; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.role_permissions
    ADD CONSTRAINT role_permissions_role_permission_unique UNIQUE (role_id, permission_id);


--
-- Name: roles roles_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.roles
    ADD CONSTRAINT roles_pkey PRIMARY KEY (id);


--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (filename);


--
-- Name: school_admin_applications school_admin_applications_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_admin_applications
    ADD CONSTRAINT school_admin_applications_pkey PRIMARY KEY (id);


--
-- Name: school_admin_identity_registry school_admin_identity_registry_application_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_admin_identity_registry
    ADD CONSTRAINT school_admin_identity_registry_application_id_key UNIQUE (application_id);


--
-- Name: school_admin_identity_registry school_admin_identity_registry_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_admin_identity_registry
    ADD CONSTRAINT school_admin_identity_registry_pkey PRIMARY KEY (id);


--
-- Name: school_admin_identity_registry school_admin_identity_registry_user_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_admin_identity_registry
    ADD CONSTRAINT school_admin_identity_registry_user_id_key UNIQUE (user_id);


--
-- Name: school_invitations school_invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_invitations
    ADD CONSTRAINT school_invitations_pkey PRIMARY KEY (id);


--
-- Name: school_invitations school_invitations_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_invitations
    ADD CONSTRAINT school_invitations_token_hash_key UNIQUE (token_hash);


--
-- Name: school_memberships school_memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_memberships
    ADD CONSTRAINT school_memberships_pkey PRIMARY KEY (id);


--
-- Name: school_memberships school_memberships_school_user_unique; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_memberships
    ADD CONSTRAINT school_memberships_school_user_unique UNIQUE (school_id, user_id);


--
-- Name: school_settings school_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_settings
    ADD CONSTRAINT school_settings_pkey PRIMARY KEY (school_id);


--
-- Name: school_user_sessions school_user_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_user_sessions
    ADD CONSTRAINT school_user_sessions_pkey PRIMARY KEY (id);


--
-- Name: school_user_sessions school_user_sessions_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_user_sessions
    ADD CONSTRAINT school_user_sessions_token_hash_key UNIQUE (token_hash);


--
-- Name: schools schools_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.schools
    ADD CONSTRAINT schools_pkey PRIMARY KEY (id);


--
-- Name: schools schools_slug_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.schools
    ADD CONSTRAINT schools_slug_key UNIQUE (slug);


--
-- Name: student_answers student_answers_attempt_id_exam_question_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_answers
    ADD CONSTRAINT student_answers_attempt_id_exam_question_id_key UNIQUE (attempt_id, exam_question_id);


--
-- Name: student_answers student_answers_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_answers
    ADD CONSTRAINT student_answers_pkey PRIMARY KEY (id);


--
-- Name: student_class_assignments student_class_assignments_student_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_class_assignments
    ADD CONSTRAINT student_class_assignments_student_id_key UNIQUE (student_id);


--
-- Name: student_course_assignments student_course_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_course_assignments
    ADD CONSTRAINT student_course_assignments_pkey PRIMARY KEY (course_id, student_id);


--
-- Name: student_enrolments student_enrolments_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_enrolments
    ADD CONSTRAINT student_enrolments_pkey PRIMARY KEY (id);


--
-- Name: student_enrolments student_enrolments_school_class_student_unique; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_enrolments
    ADD CONSTRAINT student_enrolments_school_class_student_unique UNIQUE (school_id, class_id, student_id);


--
-- Name: student_invitations student_invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_invitations
    ADD CONSTRAINT student_invitations_pkey PRIMARY KEY (id);


--
-- Name: student_invitations student_invitations_school_code_unique; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_invitations
    ADD CONSTRAINT student_invitations_school_code_unique UNIQUE (school_id, code_hash);


--
-- Name: student_password_reset_codes student_password_reset_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_password_reset_codes
    ADD CONSTRAINT student_password_reset_codes_pkey PRIMARY KEY (id);


--
-- Name: subjects subjects_course_id_name_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.subjects
    ADD CONSTRAINT subjects_course_id_name_key UNIQUE (course_id, name);


--
-- Name: subjects subjects_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.subjects
    ADD CONSTRAINT subjects_pkey PRIMARY KEY (id);


--
-- Name: teacher_assignments teacher_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_assignments
    ADD CONSTRAINT teacher_assignments_pkey PRIMARY KEY (id);


--
-- Name: teacher_invitations teacher_invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_invitations
    ADD CONSTRAINT teacher_invitations_pkey PRIMARY KEY (id);


--
-- Name: teacher_invitations teacher_invitations_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_invitations
    ADD CONSTRAINT teacher_invitations_token_hash_key UNIQUE (token_hash);


--
-- Name: teacher_sessions teacher_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_sessions
    ADD CONSTRAINT teacher_sessions_pkey PRIMARY KEY (id);


--
-- Name: teacher_sessions teacher_sessions_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_sessions
    ADD CONSTRAINT teacher_sessions_token_hash_key UNIQUE (token_hash);


--
-- Name: teacher_subject_assignments teacher_subject_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_subject_assignments
    ADD CONSTRAINT teacher_subject_assignments_pkey PRIMARY KEY (subject_id, teacher_id);


--
-- Name: timetable_entries timetable_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.timetable_entries
    ADD CONSTRAINT timetable_entries_pkey PRIMARY KEY (id);


--
-- Name: timetable_entries timetable_entry_id_school_unique; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.timetable_entries
    ADD CONSTRAINT timetable_entry_id_school_unique UNIQUE (id, school_id);


--
-- Name: user_access_permissions user_access_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_access_permissions
    ADD CONSTRAINT user_access_permissions_pkey PRIMARY KEY (user_id);


--
-- Name: user_permission_overrides user_permission_overrides_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_permission_overrides
    ADD CONSTRAINT user_permission_overrides_pkey PRIMARY KEY (id);


--
-- Name: user_profiles user_profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_profiles
    ADD CONSTRAINT user_profiles_pkey PRIMARY KEY (id);


--
-- Name: user_profiles user_profiles_user_id_key; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_profiles
    ADD CONSTRAINT user_profiles_user_id_key UNIQUE (user_id);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: users users_school_username_unique; Type: CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_school_username_unique UNIQUE (school_id, username);


--
-- Name: academic_student_classes_school_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX academic_student_classes_school_idx ON public.student_class_assignments USING btree (school_id, class_id);


--
-- Name: academic_student_courses_school_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX academic_student_courses_school_idx ON public.student_course_assignments USING btree (school_id, student_id);


--
-- Name: academic_years_one_current_per_school; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX academic_years_one_current_per_school ON public.academic_years USING btree (school_id) WHERE (is_current = true);


--
-- Name: academic_years_school_dates_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX academic_years_school_dates_idx ON public.academic_years USING btree (school_id, start_date, end_date);


--
-- Name: assignment_submissions_school_student_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX assignment_submissions_school_student_idx ON public.assignment_submissions USING btree (school_id, student_id, status);


--
-- Name: assignments_school_class_due_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX assignments_school_class_due_idx ON public.assignments USING btree (school_id, class_id, due_at);


--
-- Name: audit_logs_actor_created_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX audit_logs_actor_created_idx ON public.audit_logs USING btree (actor_user_id, created_at DESC);


--
-- Name: audit_logs_school_created_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX audit_logs_school_created_idx ON public.audit_logs USING btree (school_id, created_at DESC);


--
-- Name: auth_sessions_membership_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX auth_sessions_membership_idx ON public.auth_sessions USING btree (membership_id) WHERE (revoked_at IS NULL);


--
-- Name: auth_sessions_user_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX auth_sessions_user_idx ON public.auth_sessions USING btree (user_id, expires_at DESC);


--
-- Name: class_courses_school_class_course_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX class_courses_school_class_course_unique ON public.class_courses USING btree (school_id, class_id, course_id);


--
-- Name: class_courses_school_course_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX class_courses_school_course_idx ON public.class_courses USING btree (school_id, course_id, class_id);


--
-- Name: classes_id_school_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX classes_id_school_unique ON public.classes USING btree (id, school_id);


--
-- Name: conversation_participants_inbox_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX conversation_participants_inbox_idx ON public.conversation_participants USING btree (school_id, participant_type, participant_id, conversation_id);


--
-- Name: conversations_school_updated_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX conversations_school_updated_idx ON public.conversations USING btree (school_id, updated_at DESC);


--
-- Name: courses_global_code_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX courses_global_code_unique ON public.courses USING btree (code);


--
-- Name: courses_status_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX courses_status_idx ON public.courses USING btree (status);


--
-- Name: exam_attempts_school_student_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX exam_attempts_school_student_idx ON public.exam_attempts USING btree (school_id, student_id, examination_id);


--
-- Name: examinations_school_class_window_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX examinations_school_class_window_idx ON public.examinations USING btree (school_id, class_id, starts_at, ends_at);


--
-- Name: learning_materials_school_class_subject_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX learning_materials_school_class_subject_idx ON public.learning_materials USING btree (school_id, class_id, subject_id);


--
-- Name: messages_conversation_created_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX messages_conversation_created_idx ON public.messages USING btree (school_id, conversation_id, created_at DESC, id DESC);


--
-- Name: notifications_user_inbox_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX notifications_user_inbox_idx ON public.notifications USING btree (school_id, user_id, created_at DESC);


--
-- Name: platform_admin_sessions_admin_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX platform_admin_sessions_admin_idx ON public.platform_admin_sessions USING btree (platform_admin_id) WHERE (revoked_at IS NULL);


--
-- Name: platform_admins_email_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX platform_admins_email_unique ON public.platform_admins USING btree (lower((email)::text)) WHERE (email IS NOT NULL);


--
-- Name: platform_admins_google_sub_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX platform_admins_google_sub_unique ON public.platform_admins USING btree (google_sub) WHERE (google_sub IS NOT NULL);


--
-- Name: platform_admins_single_super_admin_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX platform_admins_single_super_admin_idx ON public.platform_admins USING btree (is_super_admin) WHERE (is_super_admin = true);


--
-- Name: platform_admins_username_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX platform_admins_username_unique ON public.platform_admins USING btree (lower((username)::text));


--
-- Name: question_banks_school_subject_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX question_banks_school_subject_idx ON public.question_banks USING btree (school_id, subject_id);


--
-- Name: questions_school_bank_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX questions_school_bank_idx ON public.questions USING btree (school_id, question_bank_id);


--
-- Name: result_records_school_exam_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX result_records_school_exam_idx ON public.result_records USING btree (school_id, examination_id) WHERE (examination_id IS NOT NULL);


--
-- Name: result_records_school_student_recorded_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX result_records_school_student_recorded_idx ON public.result_records USING btree (school_id, student_id, recorded_at DESC);


--
-- Name: roles_platform_key_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX roles_platform_key_unique ON public.roles USING btree (key) WHERE (school_id IS NULL);


--
-- Name: roles_school_key_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX roles_school_key_unique ON public.roles USING btree (school_id, key) WHERE (school_id IS NOT NULL);


--
-- Name: school_admin_applications_active_google_sub_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX school_admin_applications_active_google_sub_unique ON public.school_admin_applications USING btree (google_sub) WHERE ((status)::text = ANY ((ARRAY['pending_approval'::character varying, 'approved'::character varying])::text[]));


--
-- Name: school_admin_applications_active_username_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX school_admin_applications_active_username_unique ON public.school_admin_applications USING btree (lower((username)::text)) WHERE (((auth_method)::text = 'kids_tech'::text) AND (username IS NOT NULL) AND ((status)::text = ANY ((ARRAY['pending_approval'::character varying, 'approved'::character varying])::text[])));


--
-- Name: school_admin_applications_status_submitted_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX school_admin_applications_status_submitted_idx ON public.school_admin_applications USING btree (status, submitted_at DESC);


--
-- Name: school_admin_applications_unassigned_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX school_admin_applications_unassigned_idx ON public.school_admin_applications USING btree (status, reviewed_at DESC) WHERE (((status)::text = 'approved'::text) AND (assigned_school_id IS NULL));


--
-- Name: school_admin_identity_email_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX school_admin_identity_email_unique ON public.school_admin_identity_registry USING btree (normalized_email) WHERE (normalized_email IS NOT NULL);


--
-- Name: school_admin_identity_google_sub_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX school_admin_identity_google_sub_unique ON public.school_admin_identity_registry USING btree (google_sub) WHERE (google_sub IS NOT NULL);


--
-- Name: school_admin_identity_phone_key_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX school_admin_identity_phone_key_unique ON public.school_admin_identity_phone_keys USING btree (normalized_phone);


--
-- Name: school_admin_identity_school_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX school_admin_identity_school_unique ON public.school_admin_identity_registry USING btree (normalized_school_key) WHERE (normalized_school_key IS NOT NULL);


--
-- Name: school_admin_identity_username_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX school_admin_identity_username_unique ON public.school_admin_identity_registry USING btree (normalized_username) WHERE (normalized_username IS NOT NULL);


--
-- Name: school_invitations_expiry_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX school_invitations_expiry_idx ON public.school_invitations USING btree (expires_at) WHERE ((status)::text = 'pending'::text);


--
-- Name: school_invitations_invited_by_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX school_invitations_invited_by_idx ON public.school_invitations USING btree (invited_by) WHERE (invited_by IS NOT NULL);


--
-- Name: school_invitations_pending_global_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX school_invitations_pending_global_unique ON public.school_invitations USING btree (email, role_id) WHERE (((status)::text = 'pending'::text) AND (school_id IS NULL));


--
-- Name: school_invitations_pending_school_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX school_invitations_pending_school_unique ON public.school_invitations USING btree (school_id, email, role_id) WHERE (((status)::text = 'pending'::text) AND (school_id IS NOT NULL));


--
-- Name: school_memberships_id_user_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX school_memberships_id_user_unique ON public.school_memberships USING btree (id, user_id);


--
-- Name: school_memberships_unassigned_role_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX school_memberships_unassigned_role_unique ON public.school_memberships USING btree (user_id, role_id) WHERE (school_id IS NULL);


--
-- Name: school_memberships_user_school_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX school_memberships_user_school_unique ON public.school_memberships USING btree (user_id, school_id);


--
-- Name: school_user_sessions_user_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX school_user_sessions_user_idx ON public.school_user_sessions USING btree (school_id, user_id) WHERE (revoked_at IS NULL);


--
-- Name: schools_school_code_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX schools_school_code_unique ON public.schools USING btree (school_code);


--
-- Name: student_answers_school_attempt_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX student_answers_school_attempt_idx ON public.student_answers USING btree (school_id, attempt_id);


--
-- Name: student_enrolments_one_active_class_per_student; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX student_enrolments_one_active_class_per_student ON public.student_enrolments USING btree (school_id, student_id) WHERE ((status)::text = 'active'::text);


--
-- Name: student_enrolments_school_class_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX student_enrolments_school_class_idx ON public.student_enrolments USING btree (school_id, class_id, status);


--
-- Name: student_enrolments_school_student_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX student_enrolments_school_student_idx ON public.student_enrolments USING btree (school_id, student_id, status);


--
-- Name: student_password_reset_codes_lookup_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX student_password_reset_codes_lookup_idx ON public.student_password_reset_codes USING btree (school_id, user_id, expires_at) WHERE (used_at IS NULL);


--
-- Name: subjects_course_code_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX subjects_course_code_unique ON public.subjects USING btree (course_id, code);


--
-- Name: subjects_id_course_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX subjects_id_course_unique ON public.subjects USING btree (id, course_id);


--
-- Name: subjects_status_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX subjects_status_idx ON public.subjects USING btree (status);


--
-- Name: teacher_assignments_class_school_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX teacher_assignments_class_school_idx ON public.teacher_assignments USING btree (school_id, class_id) WHERE (class_id IS NOT NULL);


--
-- Name: teacher_assignments_id_school_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX teacher_assignments_id_school_unique ON public.teacher_assignments USING btree (id, school_id);


--
-- Name: teacher_assignments_role_target_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX teacher_assignments_role_target_unique ON public.teacher_assignments USING btree (school_id, teacher_id, role_type, COALESCE(class_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(subject_id, '00000000-0000-0000-0000-000000000000'::uuid));


--
-- Name: teacher_assignments_subject_school_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX teacher_assignments_subject_school_idx ON public.teacher_assignments USING btree (school_id, subject_id) WHERE (subject_id IS NOT NULL);


--
-- Name: teacher_assignments_teacher_school_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX teacher_assignments_teacher_school_idx ON public.teacher_assignments USING btree (school_id, teacher_id);


--
-- Name: teacher_invitations_email_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX teacher_invitations_email_idx ON public.teacher_invitations USING btree (lower((email)::text), created_at DESC);


--
-- Name: teacher_invitations_one_open_per_email; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX teacher_invitations_one_open_per_email ON public.teacher_invitations USING btree (lower((email)::text)) WHERE ((accepted_at IS NULL) AND (revoked_at IS NULL));


--
-- Name: teacher_sessions_teacher_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX teacher_sessions_teacher_idx ON public.teacher_sessions USING btree (teacher_id) WHERE (revoked_at IS NULL);


--
-- Name: timetable_entries_published_student_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX timetable_entries_published_student_idx ON public.timetable_entries USING btree (school_id, class_id, day_of_week, start_time) WHERE ((status)::text = 'published'::text);


--
-- Name: timetable_entries_school_class_day_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX timetable_entries_school_class_day_idx ON public.timetable_entries USING btree (school_id, class_id, day_of_week, start_time);


--
-- Name: timetable_entries_school_teacher_day_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX timetable_entries_school_teacher_day_idx ON public.timetable_entries USING btree (school_id, teacher_id, day_of_week, start_time);


--
-- Name: user_access_permissions_role_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX user_access_permissions_role_idx ON public.user_access_permissions USING btree (role, updated_at DESC);


--
-- Name: user_permission_overrides_global_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX user_permission_overrides_global_unique ON public.user_permission_overrides USING btree (user_id, permission_id) WHERE (school_id IS NULL);


--
-- Name: user_permission_overrides_school_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX user_permission_overrides_school_unique ON public.user_permission_overrides USING btree (user_id, school_id, permission_id) WHERE (school_id IS NOT NULL);


--
-- Name: users_google_sub_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX users_google_sub_unique ON public.users USING btree (google_sub) WHERE (google_sub IS NOT NULL);


--
-- Name: users_id_school_id_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX users_id_school_id_unique ON public.users USING btree (id, school_id);


--
-- Name: users_id_school_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX users_id_school_unique ON public.users USING btree (id, school_id);


--
-- Name: users_school_admin_username_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX users_school_admin_username_unique ON public.users USING btree (lower((username)::text)) WHERE ((role)::text = 'school_admin'::text);


--
-- Name: users_school_email_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX users_school_email_unique ON public.users USING btree (school_id, lower((email)::text)) WHERE (email IS NOT NULL);


--
-- Name: users_school_role_status_idx; Type: INDEX; Schema: public; Owner: postgres
--

CREATE INDEX users_school_role_status_idx ON public.users USING btree (school_id, role, status);


--
-- Name: users_teacher_email_global_unique; Type: INDEX; Schema: public; Owner: postgres
--

CREATE UNIQUE INDEX users_teacher_email_global_unique ON public.users USING btree (lower((email)::text)) WHERE (((role)::text = 'teacher'::text) AND (email IS NOT NULL));


--
-- Name: assignment_grades assignment_grade_maximum_trg; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER assignment_grade_maximum_trg BEFORE INSERT OR UPDATE OF submission_id, school_id, score ON public.assignment_grades FOR EACH ROW EXECUTE FUNCTION public.enforce_assignment_grade_maximum();


--
-- Name: assignments assignment_maximum_reduction_trg; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER assignment_maximum_reduction_trg BEFORE UPDATE OF total_marks ON public.assignments FOR EACH ROW EXECUTE FUNCTION public.prevent_assignment_maximum_reduction();


--
-- Name: assignments assignments_class_subject_course_trg; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER assignments_class_subject_course_trg BEFORE INSERT OR UPDATE OF school_id, class_id, subject_id ON public.assignments FOR EACH ROW EXECUTE FUNCTION public.enforce_class_subject_course();


--
-- Name: auth_sessions auth_sessions_no_unrevoke; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER auth_sessions_no_unrevoke BEFORE UPDATE OF revoked_at ON public.auth_sessions FOR EACH ROW EXECUTE FUNCTION app.prevent_session_unrevocation();


--
-- Name: conversation_participants conversation_participant_state_guard; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER conversation_participant_state_guard BEFORE UPDATE ON public.conversation_participants FOR EACH ROW EXECUTE FUNCTION app.guard_conversation_participant_state();


--
-- Name: exam_questions exam_questions_published_immutable_trg; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER exam_questions_published_immutable_trg BEFORE INSERT OR DELETE OR UPDATE ON public.exam_questions FOR EACH ROW EXECUTE FUNCTION public.prevent_published_exam_question_mutation();


--
-- Name: examinations examinations_class_subject_course_trg; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER examinations_class_subject_course_trg BEFORE INSERT OR UPDATE OF school_id, class_id, subject_id ON public.examinations FOR EACH ROW EXECUTE FUNCTION public.enforce_class_subject_course();


--
-- Name: examinations examinations_no_reset_to_draft_trg; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER examinations_no_reset_to_draft_trg BEFORE UPDATE OF status ON public.examinations FOR EACH ROW EXECUTE FUNCTION public.prevent_published_exam_reset();


--
-- Name: learning_materials learning_materials_class_subject_course_trg; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER learning_materials_class_subject_course_trg BEFORE INSERT OR UPDATE OF school_id, class_id, subject_id ON public.learning_materials FOR EACH ROW EXECUTE FUNCTION public.enforce_class_subject_course();


--
-- Name: platform_admin_sessions platform_admin_sessions_no_unrevoke; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER platform_admin_sessions_no_unrevoke BEFORE UPDATE OF revoked_at ON public.platform_admin_sessions FOR EACH ROW EXECUTE FUNCTION app.prevent_session_unrevocation();


--
-- Name: question_options question_options_published_immutable_trg; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER question_options_published_immutable_trg BEFORE INSERT OR DELETE OR UPDATE ON public.question_options FOR EACH ROW EXECUTE FUNCTION public.prevent_published_question_mutation();


--
-- Name: questions questions_published_immutable_trg; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER questions_published_immutable_trg BEFORE DELETE OR UPDATE ON public.questions FOR EACH ROW EXECUTE FUNCTION public.prevent_published_question_mutation();


--
-- Name: school_user_sessions school_user_sessions_no_unrevoke; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER school_user_sessions_no_unrevoke BEFORE UPDATE OF revoked_at ON public.school_user_sessions FOR EACH ROW EXECUTE FUNCTION app.prevent_session_unrevocation();


--
-- Name: student_answers student_answer_marks_maximum_trg; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER student_answer_marks_maximum_trg BEFORE INSERT OR UPDATE OF exam_question_id, school_id, awarded_marks ON public.student_answers FOR EACH ROW EXECUTE FUNCTION public.enforce_awarded_exam_marks_maximum();


--
-- Name: student_answers student_answer_options_snapshot_trg; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER student_answer_options_snapshot_trg BEFORE INSERT OR UPDATE OF exam_question_id, school_id, selected_option_ids ON public.student_answers FOR EACH ROW EXECUTE FUNCTION public.validate_student_answer_options();


--
-- Name: teacher_sessions teacher_sessions_no_unrevoke; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER teacher_sessions_no_unrevoke BEFORE UPDATE OF revoked_at ON public.teacher_sessions FOR EACH ROW EXECUTE FUNCTION app.prevent_session_unrevocation();


--
-- Name: user_access_permissions user_access_permissions_sync_v2; Type: TRIGGER; Schema: public; Owner: postgres
--

CREATE TRIGGER user_access_permissions_sync_v2 AFTER INSERT OR UPDATE OF permissions, role ON public.user_access_permissions FOR EACH ROW EXECUTE FUNCTION app.sync_legacy_user_permissions();


--
-- Name: academic_years academic_years_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.academic_years
    ADD CONSTRAINT academic_years_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: admin_login_usernames admin_login_usernames_platform_admin_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.admin_login_usernames
    ADD CONSTRAINT admin_login_usernames_platform_admin_id_fkey FOREIGN KEY (platform_admin_id) REFERENCES public.platform_admins(id) ON DELETE CASCADE;


--
-- Name: assignment_grades assignment_grades_graded_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignment_grades
    ADD CONSTRAINT assignment_grades_graded_by_school_id_fkey FOREIGN KEY (graded_by, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE RESTRICT;


--
-- Name: assignment_grades assignment_grades_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignment_grades
    ADD CONSTRAINT assignment_grades_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: assignment_grades assignment_grades_submission_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignment_grades
    ADD CONSTRAINT assignment_grades_submission_id_school_id_fkey FOREIGN KEY (submission_id, school_id) REFERENCES public.assignment_submissions(id, school_id) ON DELETE CASCADE;


--
-- Name: assignment_submissions assignment_submissions_assignment_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignment_submissions
    ADD CONSTRAINT assignment_submissions_assignment_id_school_id_fkey FOREIGN KEY (assignment_id, school_id) REFERENCES public.assignments(id, school_id) ON DELETE CASCADE;


--
-- Name: assignment_submissions assignment_submissions_file_asset_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignment_submissions
    ADD CONSTRAINT assignment_submissions_file_asset_school_fk FOREIGN KEY (file_asset_id, school_id) REFERENCES public.file_assets(id, school_id) ON DELETE SET NULL (file_asset_id);


--
-- Name: assignment_submissions assignment_submissions_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignment_submissions
    ADD CONSTRAINT assignment_submissions_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: assignment_submissions assignment_submissions_student_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignment_submissions
    ADD CONSTRAINT assignment_submissions_student_id_school_id_fkey FOREIGN KEY (student_id, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE CASCADE;


--
-- Name: assignments assignments_class_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_class_id_school_id_fkey FOREIGN KEY (class_id, school_id) REFERENCES public.classes(id, school_id) ON DELETE CASCADE;


--
-- Name: assignments assignments_created_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_created_by_school_id_fkey FOREIGN KEY (created_by, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE RESTRICT;


--
-- Name: assignments assignments_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: assignments assignments_subject_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_subject_fk FOREIGN KEY (subject_id) REFERENCES public.subjects(id) ON DELETE RESTRICT;


--
-- Name: audit_logs audit_logs_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE RESTRICT;


--
-- Name: auth_sessions auth_sessions_membership_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_membership_id_fkey FOREIGN KEY (membership_id) REFERENCES public.school_memberships(id) ON DELETE RESTRICT;


--
-- Name: auth_sessions auth_sessions_membership_user_consistency; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_membership_user_consistency FOREIGN KEY (membership_id, user_id) REFERENCES public.school_memberships(id, user_id) DEFERRABLE;


--
-- Name: auth_sessions auth_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: class_courses class_courses_class_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.class_courses
    ADD CONSTRAINT class_courses_class_school_fk FOREIGN KEY (class_id, school_id) REFERENCES public.classes(id, school_id) ON DELETE CASCADE;


--
-- Name: class_courses class_courses_course_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.class_courses
    ADD CONSTRAINT class_courses_course_fk FOREIGN KEY (course_id) REFERENCES public.courses(id) ON DELETE RESTRICT;


--
-- Name: class_courses class_courses_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.class_courses
    ADD CONSTRAINT class_courses_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: class_teacher_assignments class_teacher_assignments_class_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.class_teacher_assignments
    ADD CONSTRAINT class_teacher_assignments_class_id_school_id_fkey FOREIGN KEY (class_id, school_id) REFERENCES public.classes(id, school_id) ON DELETE CASCADE;


--
-- Name: class_teacher_assignments class_teacher_assignments_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.class_teacher_assignments
    ADD CONSTRAINT class_teacher_assignments_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: class_teacher_assignments class_teacher_assignments_teacher_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.class_teacher_assignments
    ADD CONSTRAINT class_teacher_assignments_teacher_id_school_id_fkey FOREIGN KEY (teacher_id, school_id) REFERENCES public.users(id, school_id) ON DELETE CASCADE;


--
-- Name: classes classes_academic_year_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.classes
    ADD CONSTRAINT classes_academic_year_school_fk FOREIGN KEY (academic_year_id, school_id) REFERENCES public.academic_years(id, school_id) ON DELETE RESTRICT;


--
-- Name: classes classes_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.classes
    ADD CONSTRAINT classes_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: conversation_participants conversation_participants_conversation_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.conversation_participants
    ADD CONSTRAINT conversation_participants_conversation_id_school_id_fkey FOREIGN KEY (conversation_id, school_id) REFERENCES public.conversations(id, school_id) ON DELETE CASCADE;


--
-- Name: conversation_participants conversation_participants_school_membership_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.conversation_participants
    ADD CONSTRAINT conversation_participants_school_membership_fk FOREIGN KEY (school_user_id, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE CASCADE;


--
-- Name: conversations conversations_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: exam_attempts exam_attempts_examination_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.exam_attempts
    ADD CONSTRAINT exam_attempts_examination_id_school_id_fkey FOREIGN KEY (examination_id, school_id) REFERENCES public.examinations(id, school_id) ON DELETE CASCADE;


--
-- Name: exam_attempts exam_attempts_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.exam_attempts
    ADD CONSTRAINT exam_attempts_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: exam_attempts exam_attempts_student_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.exam_attempts
    ADD CONSTRAINT exam_attempts_student_id_school_id_fkey FOREIGN KEY (student_id, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE CASCADE;


--
-- Name: exam_questions exam_questions_examination_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.exam_questions
    ADD CONSTRAINT exam_questions_examination_id_school_id_fkey FOREIGN KEY (examination_id, school_id) REFERENCES public.examinations(id, school_id) ON DELETE CASCADE;


--
-- Name: exam_questions exam_questions_question_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.exam_questions
    ADD CONSTRAINT exam_questions_question_id_school_id_fkey FOREIGN KEY (question_id, school_id) REFERENCES public.questions(id, school_id) ON DELETE RESTRICT;


--
-- Name: exam_questions exam_questions_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.exam_questions
    ADD CONSTRAINT exam_questions_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: examinations examinations_class_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.examinations
    ADD CONSTRAINT examinations_class_id_school_id_fkey FOREIGN KEY (class_id, school_id) REFERENCES public.classes(id, school_id) ON DELETE CASCADE;


--
-- Name: examinations examinations_created_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.examinations
    ADD CONSTRAINT examinations_created_by_school_id_fkey FOREIGN KEY (created_by, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE RESTRICT;


--
-- Name: examinations examinations_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.examinations
    ADD CONSTRAINT examinations_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: examinations examinations_subject_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.examinations
    ADD CONSTRAINT examinations_subject_fk FOREIGN KEY (subject_id) REFERENCES public.subjects(id) ON DELETE RESTRICT;


--
-- Name: file_assets file_assets_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.file_assets
    ADD CONSTRAINT file_assets_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: file_assets file_assets_uploaded_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.file_assets
    ADD CONSTRAINT file_assets_uploaded_by_school_id_fkey FOREIGN KEY (uploaded_by, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE RESTRICT;


--
-- Name: learning_materials learning_materials_class_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.learning_materials
    ADD CONSTRAINT learning_materials_class_id_school_id_fkey FOREIGN KEY (class_id, school_id) REFERENCES public.classes(id, school_id) ON DELETE CASCADE;


--
-- Name: learning_materials learning_materials_created_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.learning_materials
    ADD CONSTRAINT learning_materials_created_by_school_id_fkey FOREIGN KEY (created_by, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE RESTRICT;


--
-- Name: learning_materials learning_materials_file_asset_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.learning_materials
    ADD CONSTRAINT learning_materials_file_asset_school_fk FOREIGN KEY (file_asset_id, school_id) REFERENCES public.file_assets(id, school_id) ON DELETE RESTRICT;


--
-- Name: learning_materials learning_materials_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.learning_materials
    ADD CONSTRAINT learning_materials_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: learning_materials learning_materials_subject_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.learning_materials
    ADD CONSTRAINT learning_materials_subject_fk FOREIGN KEY (subject_id) REFERENCES public.subjects(id) ON DELETE RESTRICT;


--
-- Name: messages messages_conversation_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_conversation_id_school_id_fkey FOREIGN KEY (conversation_id, school_id) REFERENCES public.conversations(id, school_id) ON DELETE CASCADE;


--
-- Name: messages messages_conversation_id_school_id_sender_type_sender_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_conversation_id_school_id_sender_type_sender_id_fkey FOREIGN KEY (conversation_id, school_id, sender_type, sender_id) REFERENCES public.conversation_participants(conversation_id, school_id, participant_type, participant_id) ON DELETE CASCADE;


--
-- Name: notifications notifications_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: notifications notifications_user_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_user_id_school_id_fkey FOREIGN KEY (user_id, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE CASCADE;


--
-- Name: platform_admin_sessions platform_admin_sessions_platform_admin_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.platform_admin_sessions
    ADD CONSTRAINT platform_admin_sessions_platform_admin_id_fkey FOREIGN KEY (platform_admin_id) REFERENCES public.platform_admins(id) ON DELETE CASCADE;


--
-- Name: question_banks question_banks_created_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.question_banks
    ADD CONSTRAINT question_banks_created_by_school_id_fkey FOREIGN KEY (created_by, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE RESTRICT;


--
-- Name: question_banks question_banks_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.question_banks
    ADD CONSTRAINT question_banks_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: question_banks question_banks_subject_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.question_banks
    ADD CONSTRAINT question_banks_subject_fk FOREIGN KEY (subject_id) REFERENCES public.subjects(id) ON DELETE RESTRICT;


--
-- Name: question_options question_options_question_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.question_options
    ADD CONSTRAINT question_options_question_id_school_id_fkey FOREIGN KEY (question_id, school_id) REFERENCES public.questions(id, school_id) ON DELETE CASCADE;


--
-- Name: question_options question_options_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.question_options
    ADD CONSTRAINT question_options_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: questions questions_created_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.questions
    ADD CONSTRAINT questions_created_by_school_id_fkey FOREIGN KEY (created_by, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE RESTRICT;


--
-- Name: questions questions_question_bank_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.questions
    ADD CONSTRAINT questions_question_bank_id_school_id_fkey FOREIGN KEY (question_bank_id, school_id) REFERENCES public.question_banks(id, school_id) ON DELETE CASCADE;


--
-- Name: questions questions_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.questions
    ADD CONSTRAINT questions_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: report_card_subjects report_card_subjects_report_card_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.report_card_subjects
    ADD CONSTRAINT report_card_subjects_report_card_id_school_id_fkey FOREIGN KEY (report_card_id, school_id) REFERENCES public.report_cards(id, school_id) ON DELETE CASCADE;


--
-- Name: report_card_subjects report_card_subjects_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.report_card_subjects
    ADD CONSTRAINT report_card_subjects_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: report_card_subjects report_card_subjects_subject_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.report_card_subjects
    ADD CONSTRAINT report_card_subjects_subject_fk FOREIGN KEY (subject_id) REFERENCES public.subjects(id) ON DELETE RESTRICT;


--
-- Name: report_cards report_cards_academic_year_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.report_cards
    ADD CONSTRAINT report_cards_academic_year_id_school_id_fkey FOREIGN KEY (academic_year_id, school_id) REFERENCES public.academic_years(id, school_id) ON DELETE RESTRICT;


--
-- Name: report_cards report_cards_prepared_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.report_cards
    ADD CONSTRAINT report_cards_prepared_by_school_id_fkey FOREIGN KEY (prepared_by, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE RESTRICT;


--
-- Name: report_cards report_cards_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.report_cards
    ADD CONSTRAINT report_cards_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: report_cards report_cards_student_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.report_cards
    ADD CONSTRAINT report_cards_student_id_school_id_fkey FOREIGN KEY (student_id, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE CASCADE;


--
-- Name: result_records result_records_assignment_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.result_records
    ADD CONSTRAINT result_records_assignment_id_school_id_fkey FOREIGN KEY (assignment_id, school_id) REFERENCES public.assignments(id, school_id) ON DELETE RESTRICT;


--
-- Name: result_records result_records_examination_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.result_records
    ADD CONSTRAINT result_records_examination_id_school_id_fkey FOREIGN KEY (examination_id, school_id) REFERENCES public.examinations(id, school_id) ON DELETE RESTRICT;


--
-- Name: result_records result_records_recorded_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.result_records
    ADD CONSTRAINT result_records_recorded_by_school_id_fkey FOREIGN KEY (recorded_by, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE RESTRICT;


--
-- Name: result_records result_records_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.result_records
    ADD CONSTRAINT result_records_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: result_records result_records_student_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.result_records
    ADD CONSTRAINT result_records_student_id_school_id_fkey FOREIGN KEY (student_id, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE CASCADE;


--
-- Name: role_permissions role_permissions_permission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.role_permissions
    ADD CONSTRAINT role_permissions_permission_id_fkey FOREIGN KEY (permission_id) REFERENCES public.permissions(id) ON DELETE CASCADE;


--
-- Name: role_permissions role_permissions_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.role_permissions
    ADD CONSTRAINT role_permissions_role_id_fkey FOREIGN KEY (role_id) REFERENCES public.roles(id) ON DELETE CASCADE;


--
-- Name: roles roles_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.roles
    ADD CONSTRAINT roles_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: school_admin_applications school_admin_applications_assigned_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_admin_applications
    ADD CONSTRAINT school_admin_applications_assigned_school_id_fkey FOREIGN KEY (assigned_school_id) REFERENCES public.schools(id) ON DELETE RESTRICT;


--
-- Name: school_admin_identity_phone_keys school_admin_identity_phone_keys_identity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_admin_identity_phone_keys
    ADD CONSTRAINT school_admin_identity_phone_keys_identity_id_fkey FOREIGN KEY (identity_id) REFERENCES public.school_admin_identity_registry(id) ON DELETE CASCADE;


--
-- Name: school_admin_identity_registry school_admin_identity_registry_application_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_admin_identity_registry
    ADD CONSTRAINT school_admin_identity_registry_application_id_fkey FOREIGN KEY (application_id) REFERENCES public.school_admin_applications(id) ON DELETE CASCADE;


--
-- Name: school_admin_identity_registry school_admin_identity_registry_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_admin_identity_registry
    ADD CONSTRAINT school_admin_identity_registry_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: school_invitations school_invitations_invited_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_invitations
    ADD CONSTRAINT school_invitations_invited_by_fkey FOREIGN KEY (invited_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: school_invitations school_invitations_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_invitations
    ADD CONSTRAINT school_invitations_role_id_fkey FOREIGN KEY (role_id) REFERENCES public.roles(id) ON DELETE RESTRICT;


--
-- Name: school_invitations school_invitations_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_invitations
    ADD CONSTRAINT school_invitations_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: school_memberships school_memberships_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_memberships
    ADD CONSTRAINT school_memberships_role_id_fkey FOREIGN KEY (role_id) REFERENCES public.roles(id) ON DELETE RESTRICT;


--
-- Name: school_memberships school_memberships_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_memberships
    ADD CONSTRAINT school_memberships_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: school_memberships school_memberships_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_memberships
    ADD CONSTRAINT school_memberships_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: school_settings school_settings_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_settings
    ADD CONSTRAINT school_settings_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: school_settings school_settings_updated_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_settings
    ADD CONSTRAINT school_settings_updated_by_school_id_fkey FOREIGN KEY (updated_by, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE RESTRICT;


--
-- Name: school_user_sessions school_user_sessions_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_user_sessions
    ADD CONSTRAINT school_user_sessions_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: school_user_sessions school_user_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.school_user_sessions
    ADD CONSTRAINT school_user_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: student_answers student_answers_attempt_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_answers
    ADD CONSTRAINT student_answers_attempt_id_school_id_fkey FOREIGN KEY (attempt_id, school_id) REFERENCES public.exam_attempts(id, school_id) ON DELETE CASCADE;


--
-- Name: student_answers student_answers_exam_question_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_answers
    ADD CONSTRAINT student_answers_exam_question_id_school_id_fkey FOREIGN KEY (exam_question_id, school_id) REFERENCES public.exam_questions(id, school_id) ON DELETE RESTRICT;


--
-- Name: student_answers student_answers_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_answers
    ADD CONSTRAINT student_answers_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: student_class_assignments student_class_assignments_class_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_class_assignments
    ADD CONSTRAINT student_class_assignments_class_id_school_id_fkey FOREIGN KEY (class_id, school_id) REFERENCES public.classes(id, school_id) ON DELETE CASCADE;


--
-- Name: student_class_assignments student_class_assignments_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_class_assignments
    ADD CONSTRAINT student_class_assignments_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: student_class_assignments student_class_assignments_student_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_class_assignments
    ADD CONSTRAINT student_class_assignments_student_id_school_id_fkey FOREIGN KEY (student_id, school_id) REFERENCES public.users(id, school_id) ON DELETE CASCADE;


--
-- Name: student_course_assignments student_course_assignments_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_course_assignments
    ADD CONSTRAINT student_course_assignments_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: student_course_assignments student_course_assignments_student_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_course_assignments
    ADD CONSTRAINT student_course_assignments_student_id_school_id_fkey FOREIGN KEY (student_id, school_id) REFERENCES public.users(id, school_id) ON DELETE CASCADE;


--
-- Name: student_enrolments student_enrolments_class_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_enrolments
    ADD CONSTRAINT student_enrolments_class_school_fk FOREIGN KEY (class_id, school_id) REFERENCES public.classes(id, school_id) ON DELETE CASCADE;


--
-- Name: student_enrolments student_enrolments_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_enrolments
    ADD CONSTRAINT student_enrolments_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: student_enrolments student_enrolments_student_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_enrolments
    ADD CONSTRAINT student_enrolments_student_school_fk FOREIGN KEY (student_id, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE CASCADE;


--
-- Name: student_invitations student_invitations_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_invitations
    ADD CONSTRAINT student_invitations_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: student_password_reset_codes student_password_reset_codes_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_password_reset_codes
    ADD CONSTRAINT student_password_reset_codes_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;


--
-- Name: student_password_reset_codes student_password_reset_codes_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_password_reset_codes
    ADD CONSTRAINT student_password_reset_codes_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: student_password_reset_codes student_password_reset_codes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.student_password_reset_codes
    ADD CONSTRAINT student_password_reset_codes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: subjects subjects_course_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.subjects
    ADD CONSTRAINT subjects_course_fk FOREIGN KEY (course_id) REFERENCES public.courses(id) ON DELETE RESTRICT;


--
-- Name: teacher_assignments teacher_assignments_class_course_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_assignments
    ADD CONSTRAINT teacher_assignments_class_course_fk FOREIGN KEY (school_id, class_id, course_id) REFERENCES public.class_courses(school_id, class_id, course_id) ON DELETE RESTRICT;


--
-- Name: teacher_assignments teacher_assignments_class_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_assignments
    ADD CONSTRAINT teacher_assignments_class_school_fk FOREIGN KEY (class_id, school_id) REFERENCES public.classes(id, school_id) ON DELETE CASCADE;


--
-- Name: teacher_assignments teacher_assignments_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_assignments
    ADD CONSTRAINT teacher_assignments_school_fk FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: teacher_assignments teacher_assignments_subject_course_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_assignments
    ADD CONSTRAINT teacher_assignments_subject_course_fk FOREIGN KEY (subject_id, course_id) REFERENCES public.subjects(id, course_id) ON DELETE RESTRICT;


--
-- Name: teacher_assignments teacher_assignments_teacher_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_assignments
    ADD CONSTRAINT teacher_assignments_teacher_id_fkey FOREIGN KEY (teacher_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: teacher_assignments teacher_assignments_teacher_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_assignments
    ADD CONSTRAINT teacher_assignments_teacher_school_fk FOREIGN KEY (teacher_id, school_id) REFERENCES public.school_memberships(user_id, school_id) ON DELETE CASCADE;


--
-- Name: teacher_sessions teacher_sessions_teacher_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_sessions
    ADD CONSTRAINT teacher_sessions_teacher_id_fkey FOREIGN KEY (teacher_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: teacher_subject_assignments teacher_subject_assignments_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_subject_assignments
    ADD CONSTRAINT teacher_subject_assignments_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: teacher_subject_assignments teacher_subject_assignments_teacher_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.teacher_subject_assignments
    ADD CONSTRAINT teacher_subject_assignments_teacher_id_school_id_fkey FOREIGN KEY (teacher_id, school_id) REFERENCES public.users(id, school_id) ON DELETE CASCADE;


--
-- Name: timetable_entries timetable_entries_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.timetable_entries
    ADD CONSTRAINT timetable_entries_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: timetable_entries timetable_entry_class_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.timetable_entries
    ADD CONSTRAINT timetable_entry_class_school_fk FOREIGN KEY (class_id, school_id) REFERENCES public.classes(id, school_id) ON DELETE CASCADE;


--
-- Name: timetable_entries timetable_entry_creator_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.timetable_entries
    ADD CONSTRAINT timetable_entry_creator_school_fk FOREIGN KEY (created_by, school_id) REFERENCES public.users(id, school_id) ON DELETE RESTRICT;


--
-- Name: timetable_entries timetable_entry_teacher_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.timetable_entries
    ADD CONSTRAINT timetable_entry_teacher_school_fk FOREIGN KEY (teacher_id, school_id) REFERENCES public.users(id, school_id) ON DELETE CASCADE;


--
-- Name: user_access_permissions user_access_permissions_granted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_access_permissions
    ADD CONSTRAINT user_access_permissions_granted_by_fkey FOREIGN KEY (granted_by) REFERENCES public.platform_admins(id);


--
-- Name: user_access_permissions user_access_permissions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_access_permissions
    ADD CONSTRAINT user_access_permissions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: user_permission_overrides user_permission_overrides_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_permission_overrides
    ADD CONSTRAINT user_permission_overrides_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: user_permission_overrides user_permission_overrides_permission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_permission_overrides
    ADD CONSTRAINT user_permission_overrides_permission_id_fkey FOREIGN KEY (permission_id) REFERENCES public.permissions(id) ON DELETE CASCADE;


--
-- Name: user_permission_overrides user_permission_overrides_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_permission_overrides
    ADD CONSTRAINT user_permission_overrides_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;


--
-- Name: user_permission_overrides user_permission_overrides_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_permission_overrides
    ADD CONSTRAINT user_permission_overrides_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: user_profiles user_profiles_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.user_profiles
    ADD CONSTRAINT user_profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: users users_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: users users_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: postgres
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_school_id_fkey FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE RESTRICT;


--
-- Name: academic_years; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.academic_years ENABLE ROW LEVEL SECURITY;

--
-- Name: assignment_grades; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.assignment_grades ENABLE ROW LEVEL SECURITY;

--
-- Name: assignment_submissions; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.assignment_submissions ENABLE ROW LEVEL SECURITY;

--
-- Name: assignments; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.assignments ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_logs; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

--
-- Name: auth_sessions; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.auth_sessions ENABLE ROW LEVEL SECURITY;

--
-- Name: class_courses; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.class_courses ENABLE ROW LEVEL SECURITY;

--
-- Name: class_courses class_courses_school_admin_delete; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY class_courses_school_admin_delete ON public.class_courses FOR DELETE TO app_api, kidstech_app USING (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.courses.edit'::text)));


--
-- Name: class_courses class_courses_school_admin_insert; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY class_courses_school_admin_insert ON public.class_courses FOR INSERT TO app_api, kidstech_app WITH CHECK (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.courses.edit'::text)));


--
-- Name: class_courses class_courses_school_admin_update; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY class_courses_school_admin_update ON public.class_courses FOR UPDATE TO app_api, kidstech_app USING (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.courses.edit'::text))) WITH CHECK (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.courses.edit'::text)));


--
-- Name: class_courses class_courses_scoped_select; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY class_courses_scoped_select ON public.class_courses FOR SELECT TO app_api, kidstech_app USING ((((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND (app.has_current_permission('academics.view'::text) OR app.has_current_permission('academics.courses.edit'::text) OR app.has_current_permission('academics.assign_teachers'::text))) OR ((app.current_role_key() = 'student'::text) AND ((status)::text = 'active'::text) AND (app.has_current_permission('student.courses.view'::text) OR app.has_current_permission('student.timetable.view'::text)) AND (EXISTS ( SELECT 1
   FROM public.student_enrolments enrolment
  WHERE ((enrolment.school_id = class_courses.school_id) AND (enrolment.class_id = class_courses.class_id) AND (enrolment.student_id = app.current_user_id()) AND ((enrolment.status)::text = 'active'::text))))) OR ((app.current_role_key() = 'teacher'::text) AND (school_id = app.current_school_id()) AND ((status)::text = 'active'::text) AND app.has_current_permission('teacher.subjects.view'::text) AND (EXISTS ( SELECT 1
   FROM public.teacher_assignments assignment
  WHERE ((assignment.teacher_id = app.current_user_id()) AND (assignment.school_id = class_courses.school_id) AND ((assignment.role_type)::text = 'subject_teacher'::text) AND (assignment.course_id = class_courses.course_id) AND ((assignment.class_id IS NULL) OR (assignment.class_id = class_courses.class_id))))))));


--
-- Name: class_teacher_assignments; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.class_teacher_assignments ENABLE ROW LEVEL SECURITY;

--
-- Name: class_teacher_assignments class_teacher_assignments_school_isolation; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY class_teacher_assignments_school_isolation ON public.class_teacher_assignments USING ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid)) WITH CHECK ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid));


--
-- Name: classes; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.classes ENABLE ROW LEVEL SECURITY;

--
-- Name: classes classes_school_admin_delete; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY classes_school_admin_delete ON public.classes FOR DELETE TO app_api, kidstech_app USING (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.classes.delete'::text)));


--
-- Name: classes classes_school_admin_insert; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY classes_school_admin_insert ON public.classes FOR INSERT TO app_api, kidstech_app WITH CHECK (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.classes.create'::text)));


--
-- Name: classes classes_school_admin_update; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY classes_school_admin_update ON public.classes FOR UPDATE TO app_api, kidstech_app USING (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.classes.edit'::text))) WITH CHECK (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.classes.edit'::text)));


--
-- Name: classes classes_scoped_select; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY classes_scoped_select ON public.classes FOR SELECT TO app_api, kidstech_app USING ((((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND (app.has_current_permission('academics.view'::text) OR app.has_current_permission('academics.classes.create'::text) OR app.has_current_permission('academics.classes.edit'::text) OR app.has_current_permission('academics.classes.delete'::text) OR app.has_current_permission('academics.assign_students'::text) OR app.has_current_permission('academics.assign_teachers'::text) OR app.has_current_permission('academics.courses.edit'::text))) OR ((app.current_role_key() = 'teacher'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND (EXISTS ( SELECT 1
   FROM public.teacher_assignments assignment
  WHERE ((assignment.school_id = classes.school_id) AND (assignment.teacher_id = app.current_user_id()) AND ((((assignment.role_type)::text = 'class_teacher'::text) AND (assignment.class_id = classes.id) AND app.has_current_permission('teacher.class.view'::text)) OR (((assignment.role_type)::text = 'subject_teacher'::text) AND ((assignment.class_id = classes.id) OR ((assignment.class_id IS NULL) AND (EXISTS ( SELECT 1
           FROM public.class_courses allocation
          WHERE ((allocation.school_id = classes.school_id) AND (allocation.class_id = classes.id) AND (allocation.course_id = assignment.course_id) AND ((allocation.status)::text = 'active'::text)))))) AND app.has_current_permission('teacher.subjects.view'::text))))))) OR ((app.current_role_key() = 'student'::text) AND app.has_current_permission('student.timetable.view'::text) AND (EXISTS ( SELECT 1
   FROM public.student_enrolments enrolment
  WHERE ((enrolment.school_id = classes.school_id) AND (enrolment.class_id = classes.id) AND (enrolment.student_id = app.current_user_id()) AND ((enrolment.status)::text = 'active'::text)))))));


--
-- Name: conversation_participants; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.conversation_participants ENABLE ROW LEVEL SECURITY;

--
-- Name: conversation_participants conversation_participants_creator_insert; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY conversation_participants_creator_insert ON public.conversation_participants FOR INSERT TO kidstech_platform, app_api, kidstech_app WITH CHECK ((app.is_current_conversation_creator(conversation_id, school_id) AND app.is_active_school_participant(school_id, participant_id, (participant_type)::text)));


--
-- Name: conversation_participants conversation_participants_member_select; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY conversation_participants_member_select ON public.conversation_participants FOR SELECT TO kidstech_platform, app_api, kidstech_app USING ((app.is_current_conversation_participant(conversation_id, school_id) AND (app.has_platform_school_permission(school_id, 'platform.school.access'::text) OR ((app.current_role_key() = ANY (ARRAY['student'::text, 'teacher'::text, 'school_admin'::text])) AND (app.has_current_permission('messages.view'::text) OR app.has_current_permission('messages.manage'::text) OR (((participant_type)::text = app.current_role_key()) AND (participant_id = app.current_user_id()) AND app.has_current_permission('messages.send'::text)))))));


--
-- Name: conversation_participants conversation_participants_own_state_update; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY conversation_participants_own_state_update ON public.conversation_participants FOR UPDATE TO kidstech_platform, app_api, kidstech_app USING ((app.is_current_conversation_participant(conversation_id, school_id) AND (participant_id = app.current_user_id()) AND ((((participant_type)::text = 'platform_admin'::text) AND (school_id = app.current_school_id()) AND app.has_platform_school_permission(school_id, 'platform.school.access'::text)) OR (((participant_type)::text = app.current_role_key()) AND (app.current_role_key() = ANY (ARRAY['student'::text, 'teacher'::text, 'school_admin'::text])) AND (app.has_current_permission('messages.view'::text) OR app.has_current_permission('messages.manage'::text)))))) WITH CHECK ((app.is_current_conversation_participant(conversation_id, school_id) AND (participant_id = app.current_user_id()) AND ((((participant_type)::text = 'platform_admin'::text) AND (school_id = app.current_school_id()) AND app.has_platform_school_permission(school_id, 'platform.school.access'::text)) OR (((participant_type)::text = app.current_role_key()) AND (app.current_role_key() = ANY (ARRAY['student'::text, 'teacher'::text, 'school_admin'::text])) AND (app.has_current_permission('messages.view'::text) OR app.has_current_permission('messages.manage'::text))))));


--
-- Name: conversations; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;

--
-- Name: conversations conversations_participant_insert; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY conversations_participant_insert ON public.conversations FOR INSERT TO kidstech_platform, app_api, kidstech_app WITH CHECK (((created_by_id = app.current_user_id()) AND ((((created_by_type)::text = 'platform_admin'::text) AND (school_id = app.current_school_id()) AND app.has_platform_school_permission(school_id, 'platform.school.access'::text)) OR (((created_by_type)::text = ANY ((ARRAY['student'::character varying, 'teacher'::character varying, 'school_admin'::character varying])::text[])) AND ((created_by_type)::text = app.current_role_key()) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('messages.send'::text)))));


--
-- Name: conversations conversations_participant_select; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY conversations_participant_select ON public.conversations FOR SELECT TO kidstech_platform, app_api, kidstech_app USING (((app.is_current_conversation_participant(id, school_id) AND (app.has_platform_school_permission(school_id, 'platform.school.access'::text) OR ((app.current_role_key() = ANY (ARRAY['student'::text, 'teacher'::text, 'school_admin'::text])) AND (app.has_current_permission('messages.view'::text) OR app.has_current_permission('messages.send'::text))))) OR (app.is_current_conversation_creator(id, school_id) AND (app.has_platform_school_permission(school_id, 'platform.school.access'::text) OR ((app.current_role_key() = ANY (ARRAY['student'::text, 'teacher'::text, 'school_admin'::text])) AND app.has_current_permission('messages.send'::text))))));


--
-- Name: conversations conversations_participant_touch; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY conversations_participant_touch ON public.conversations FOR UPDATE TO kidstech_platform, app_api, kidstech_app USING ((app.is_current_conversation_participant(id, school_id) AND (app.has_platform_school_permission(school_id, 'platform.school.access'::text) OR ((app.current_role_key() = ANY (ARRAY['student'::text, 'teacher'::text, 'school_admin'::text])) AND app.has_current_permission('messages.send'::text))))) WITH CHECK ((app.is_current_conversation_participant(id, school_id) AND (app.has_platform_school_permission(school_id, 'platform.school.access'::text) OR ((app.current_role_key() = ANY (ARRAY['student'::text, 'teacher'::text, 'school_admin'::text])) AND app.has_current_permission('messages.send'::text)))));


--
-- Name: exam_attempts; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.exam_attempts ENABLE ROW LEVEL SECURITY;

--
-- Name: exam_questions; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.exam_questions ENABLE ROW LEVEL SECURITY;

--
-- Name: examinations; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.examinations ENABLE ROW LEVEL SECURITY;

--
-- Name: file_assets; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.file_assets ENABLE ROW LEVEL SECURITY;

--
-- Name: learning_materials; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.learning_materials ENABLE ROW LEVEL SECURITY;

--
-- Name: messages; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

--
-- Name: messages messages_participant_insert; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY messages_participant_insert ON public.messages FOR INSERT TO kidstech_platform, app_api, kidstech_app WITH CHECK (((sender_id = app.current_user_id()) AND app.is_current_conversation_participant(conversation_id, school_id) AND ((((sender_type)::text = 'platform_admin'::text) AND (school_id = app.current_school_id()) AND app.has_platform_school_permission(school_id, 'platform.school.access'::text)) OR (((sender_type)::text = ANY ((ARRAY['student'::character varying, 'teacher'::character varying, 'school_admin'::character varying])::text[])) AND ((sender_type)::text = app.current_role_key()) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('messages.send'::text)))));


--
-- Name: messages messages_participant_select; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY messages_participant_select ON public.messages FOR SELECT TO kidstech_platform, app_api, kidstech_app USING ((app.is_current_conversation_participant(conversation_id, school_id) AND (app.has_platform_school_permission(school_id, 'platform.school.access'::text) OR ((app.current_role_key() = ANY (ARRAY['student'::text, 'teacher'::text, 'school_admin'::text])) AND app.has_current_permission('messages.view'::text)) OR (((sender_type)::text = app.current_role_key()) AND (sender_id = app.current_user_id()) AND app.has_current_permission('messages.send'::text)))));


--
-- Name: notifications; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_logs p_admin_all; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_admin_all ON public.audit_logs FOR SELECT TO app_api, kidstech_app USING ((((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id())) OR ((app.current_role_key() = 'platform_admin'::text) AND app.has_platform_permission('platform.audit.view'::text))));


--
-- Name: roles p_admin_all; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_admin_all ON public.roles TO app_api, kidstech_app USING ((((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id())) OR ((app.current_role_key() = 'platform_admin'::text) AND (school_id IS NULL)))) WITH CHECK ((((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id())) OR ((app.current_role_key() = 'platform_admin'::text) AND (school_id IS NULL))));


--
-- Name: school_invitations p_admin_all; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_admin_all ON public.school_invitations TO app_api, kidstech_app USING ((((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id())) OR ((app.current_role_key() = 'platform_admin'::text) AND (school_id IS NULL)))) WITH CHECK ((((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id())) OR ((app.current_role_key() = 'platform_admin'::text) AND (school_id IS NULL))));


--
-- Name: school_memberships p_admin_all; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_admin_all ON public.school_memberships TO app_api, kidstech_app USING ((((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id())) OR ((app.current_role_key() = 'platform_admin'::text) AND (school_id IS NULL)))) WITH CHECK ((((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id())) OR ((app.current_role_key() = 'platform_admin'::text) AND (school_id IS NULL))));


--
-- Name: user_permission_overrides p_admin_all; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_admin_all ON public.user_permission_overrides TO app_api, kidstech_app USING ((((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id())) OR ((app.current_role_key() = 'platform_admin'::text) AND (school_id IS NULL)))) WITH CHECK ((((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id())) OR ((app.current_role_key() = 'platform_admin'::text) AND (school_id IS NULL))));


--
-- Name: auth_sessions p_auth_session_platform_self; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_auth_session_platform_self ON public.auth_sessions FOR UPDATE TO kidstech_platform USING ((user_id = app.current_user_id())) WITH CHECK ((user_id = app.current_user_id()));


--
-- Name: auth_sessions p_auth_session_self; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_auth_session_self ON public.auth_sessions TO app_api, kidstech_app USING ((user_id = app.current_user_id())) WITH CHECK ((user_id = app.current_user_id()));


--
-- Name: audit_logs p_platform_audit_read; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_platform_audit_read ON public.audit_logs FOR SELECT TO kidstech_platform USING (app.has_platform_permission('platform.audit.view'::text));


--
-- Name: roles p_platform_global_roles; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_platform_global_roles ON public.roles FOR SELECT TO kidstech_platform USING ((school_id IS NULL));


--
-- Name: school_memberships p_platform_membership_self; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_platform_membership_self ON public.school_memberships FOR SELECT TO kidstech_platform USING ((user_id = app.current_user_id()));


--
-- Name: school_memberships p_registration; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_registration ON public.school_memberships FOR INSERT TO app_api, kidstech_app WITH CHECK (((school_id = app.current_school_id()) AND (app.current_user_id() IS NULL) AND app.is_registration_membership_valid(user_id, school_id, role_id, status)));


--
-- Name: school_memberships p_school_admin_memberships_directory; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_school_admin_memberships_directory ON public.school_memberships FOR SELECT TO app_api, kidstech_app USING (((school_id = app.current_school_id()) AND (app.current_role_key() = 'school_admin'::text) AND (EXISTS ( SELECT 1
   FROM public.roles role
  WHERE ((role.id = school_memberships.role_id) AND (((role.key = 'student'::text) AND (app.has_current_permission('students.view'::text) OR app.has_current_permission('academics.assign_students'::text))) OR ((role.key = 'teacher'::text) AND app.has_current_permission('academics.assign_teachers'::text))))))));


--
-- Name: audit_logs p_tenant; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_tenant ON public.audit_logs FOR INSERT TO app_api, kidstech_app WITH CHECK (((school_id = app.current_school_id()) AND (actor_user_id = app.current_user_id()) AND app.is_member_of(school_id)));


--
-- Name: roles p_tenant; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_tenant ON public.roles FOR SELECT TO app_api, kidstech_app USING (((school_id IS NULL) OR app.is_member_of(school_id)));


--
-- Name: school_invitations p_tenant; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_tenant ON public.school_invitations TO app_api, kidstech_app USING (false) WITH CHECK (false);


--
-- Name: school_memberships p_tenant; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_tenant ON public.school_memberships FOR SELECT TO app_api, kidstech_app USING ((user_id = app.current_user_id()));


--
-- Name: user_permission_overrides p_tenant; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_tenant ON public.user_permission_overrides FOR SELECT TO app_api, kidstech_app USING (((user_id = app.current_user_id()) AND ((school_id IS NULL) OR (school_id = app.current_school_id()))));


--
-- Name: user_profiles p_user_profile_self; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_user_profile_self ON public.user_profiles TO app_api, kidstech_app USING ((user_id = app.current_user_id())) WITH CHECK ((user_id = app.current_user_id()));


--
-- Name: users p_users_message_directory; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_users_message_directory ON public.users FOR SELECT TO app_api, kidstech_app USING (((school_id = app.current_school_id()) AND (app.has_current_permission('messages.view'::text) OR app.has_current_permission('messages.send'::text))));


--
-- Name: users p_users_platform_admin_provisioning; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_users_platform_admin_provisioning ON public.users FOR SELECT TO kidstech_platform USING ((((role)::text = 'school_admin'::text) AND (NOT (school_id IS DISTINCT FROM app.current_school_id())) AND (EXISTS ( SELECT 1
   FROM public.platform_admins admin
  WHERE ((admin.id = app.current_user_id()) AND ((admin.status)::text = 'active'::text) AND (admin.is_super_admin = true))))));


--
-- Name: users p_users_platform_admin_provisioning_insert; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_users_platform_admin_provisioning_insert ON public.users FOR INSERT TO kidstech_platform WITH CHECK ((((role)::text = 'school_admin'::text) AND (NOT (school_id IS DISTINCT FROM app.current_school_id())) AND (EXISTS ( SELECT 1
   FROM public.platform_admins admin
  WHERE ((admin.id = app.current_user_id()) AND ((admin.status)::text = 'active'::text) AND (admin.is_super_admin = true))))));


--
-- Name: users p_users_platform_identity_update; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_users_platform_identity_update ON public.users FOR UPDATE TO kidstech_platform USING (((id = app.current_user_id()) AND ((role)::text = 'platform_admin'::text) AND (school_id IS NULL))) WITH CHECK (((id = app.current_user_id()) AND ((role)::text = 'platform_admin'::text) AND (school_id IS NULL)));


--
-- Name: users p_users_platform_school; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_users_platform_school ON public.users FOR SELECT TO kidstech_platform USING (((id = app.current_user_id()) OR ((school_id = app.current_school_id()) AND app.has_platform_school_permission(school_id, 'platform.school.access'::text))));


--
-- Name: users p_users_registration; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_users_registration ON public.users FOR INSERT TO app_api, kidstech_app WITH CHECK (((app.current_user_id() IS NULL) AND (school_id = app.current_school_id()) AND ((role)::text = 'student'::text) AND ((status)::text = 'active'::text) AND (EXISTS ( SELECT 1
   FROM public.schools school
  WHERE ((school.id = users.school_id) AND ((school.status)::text = 'active'::text) AND (school.registration_enabled = true))))));


--
-- Name: users p_users_school_admin; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_users_school_admin ON public.users TO app_api, kidstech_app USING (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()))) WITH CHECK (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id())));


--
-- Name: users p_users_self; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_users_self ON public.users TO app_api, kidstech_app USING ((id = app.current_user_id())) WITH CHECK ((id = app.current_user_id()));


--
-- Name: users p_users_student_timetable_teacher_directory; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_users_student_timetable_teacher_directory ON public.users FOR SELECT TO app_api, kidstech_app USING (((app.current_role_key() = 'student'::text) AND app.has_current_permission('student.timetable.view'::text) AND (school_id = app.current_school_id()) AND ((role)::text = 'teacher'::text) AND ((status)::text = 'active'::text) AND (EXISTS ( SELECT 1
   FROM (public.student_enrolments enrolment
     JOIN public.timetable_entries entry ON (((entry.school_id = enrolment.school_id) AND (entry.class_id = enrolment.class_id) AND ((entry.status)::text = 'published'::text))))
  WHERE ((enrolment.school_id = app.current_school_id()) AND (enrolment.student_id = app.current_user_id()) AND ((enrolment.status)::text = 'active'::text) AND (entry.teacher_id = users.id))))));


--
-- Name: users p_users_teacher_registration; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_users_teacher_registration ON public.users FOR INSERT TO app_api, kidstech_app WITH CHECK (((app.current_user_id() IS NULL) AND (school_id = app.current_school_id()) AND ((role)::text = 'teacher'::text) AND ((status)::text = 'pending_approval'::text) AND (google_sub IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM public.schools school
  WHERE ((school.id = users.school_id) AND ((school.status)::text = 'active'::text))))));


--
-- Name: users p_users_teacher_students; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY p_users_teacher_students ON public.users FOR SELECT TO app_api, kidstech_app USING (((id = app.current_user_id()) OR ((app.current_role_key() = 'teacher'::text) AND app.has_current_permission('teacher.class.view'::text) AND (school_id = app.current_school_id()) AND (EXISTS ( SELECT 1
   FROM (public.teacher_assignments assignment
     JOIN public.student_enrolments enrolment ON (((enrolment.school_id = assignment.school_id) AND (enrolment.class_id = assignment.class_id) AND ((enrolment.status)::text = 'active'::text))))
  WHERE ((assignment.teacher_id = app.current_user_id()) AND (assignment.school_id = app.current_school_id()) AND (assignment.class_id IS NOT NULL) AND (enrolment.student_id = users.id)))))));


--
-- Name: question_banks; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.question_banks ENABLE ROW LEVEL SECURITY;

--
-- Name: question_options; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.question_options ENABLE ROW LEVEL SECURITY;

--
-- Name: questions; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;

--
-- Name: report_card_subjects; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.report_card_subjects ENABLE ROW LEVEL SECURITY;

--
-- Name: report_cards; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.report_cards ENABLE ROW LEVEL SECURITY;

--
-- Name: result_records; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.result_records ENABLE ROW LEVEL SECURITY;

--
-- Name: roles; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;

--
-- Name: school_admin_applications; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.school_admin_applications ENABLE ROW LEVEL SECURITY;

--
-- Name: school_admin_applications school_admin_applications_platform_access; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY school_admin_applications_platform_access ON public.school_admin_applications USING (true) WITH CHECK (true);


--
-- Name: school_admin_identity_phone_keys; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.school_admin_identity_phone_keys ENABLE ROW LEVEL SECURITY;

--
-- Name: school_admin_identity_phone_keys school_admin_identity_phone_keys_platform_access; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY school_admin_identity_phone_keys_platform_access ON public.school_admin_identity_phone_keys USING (true) WITH CHECK (true);


--
-- Name: school_admin_identity_registry; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.school_admin_identity_registry ENABLE ROW LEVEL SECURITY;

--
-- Name: school_admin_identity_registry school_admin_identity_registry_platform_access; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY school_admin_identity_registry_platform_access ON public.school_admin_identity_registry USING (true) WITH CHECK (true);


--
-- Name: school_invitations; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.school_invitations ENABLE ROW LEVEL SECURITY;

--
-- Name: school_memberships; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.school_memberships ENABLE ROW LEVEL SECURITY;

--
-- Name: school_settings; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.school_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: school_user_sessions; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.school_user_sessions ENABLE ROW LEVEL SECURITY;

--
-- Name: school_user_sessions school_user_sessions_school_isolation; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY school_user_sessions_school_isolation ON public.school_user_sessions USING (((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid) OR ((school_id IS NULL) AND (EXISTS ( SELECT 1
   FROM public.users account
  WHERE ((account.id = school_user_sessions.user_id) AND ((account.role)::text = 'school_admin'::text) AND (account.school_id IS NULL))))))) WITH CHECK (((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid) OR ((school_id IS NULL) AND (EXISTS ( SELECT 1
   FROM public.users account
  WHERE ((account.id = school_user_sessions.user_id) AND ((account.role)::text = 'school_admin'::text) AND (account.school_id IS NULL)))))));


--
-- Name: student_answers; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.student_answers ENABLE ROW LEVEL SECURITY;

--
-- Name: student_class_assignments; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.student_class_assignments ENABLE ROW LEVEL SECURITY;

--
-- Name: student_class_assignments student_class_assignments_school_isolation; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY student_class_assignments_school_isolation ON public.student_class_assignments USING ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid)) WITH CHECK ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid));


--
-- Name: student_course_assignments; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.student_course_assignments ENABLE ROW LEVEL SECURITY;

--
-- Name: student_course_assignments student_course_assignments_school_isolation; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY student_course_assignments_school_isolation ON public.student_course_assignments USING ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid)) WITH CHECK ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid));


--
-- Name: student_enrolments; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.student_enrolments ENABLE ROW LEVEL SECURITY;

--
-- Name: student_enrolments student_enrolments_school_admin_insert; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY student_enrolments_school_admin_insert ON public.student_enrolments FOR INSERT TO app_api, kidstech_app WITH CHECK (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.assign_students'::text)));


--
-- Name: student_enrolments student_enrolments_school_admin_update; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY student_enrolments_school_admin_update ON public.student_enrolments FOR UPDATE TO app_api, kidstech_app USING (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.assign_students'::text))) WITH CHECK (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.assign_students'::text)));


--
-- Name: student_enrolments student_enrolments_scoped_select; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY student_enrolments_scoped_select ON public.student_enrolments FOR SELECT TO app_api, kidstech_app USING ((((app.current_role_key() = 'student'::text) AND (student_id = app.current_user_id()) AND (school_id = app.current_school_id()) AND ((status)::text = 'active'::text) AND (app.has_current_permission('student.courses.view'::text) OR app.has_current_permission('student.timetable.view'::text))) OR ((app.current_role_key() = 'teacher'::text) AND (school_id = app.current_school_id()) AND ((status)::text = 'active'::text) AND app.has_current_permission('teacher.class.view'::text) AND (EXISTS ( SELECT 1
   FROM public.teacher_assignments assignment
  WHERE ((assignment.teacher_id = app.current_user_id()) AND (assignment.school_id = student_enrolments.school_id) AND ((assignment.role_type)::text = 'class_teacher'::text) AND (assignment.class_id = student_enrolments.class_id))))) OR ((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND (app.has_current_permission('students.view'::text) OR app.has_current_permission('academics.assign_students'::text)))));


--
-- Name: student_invitations; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.student_invitations ENABLE ROW LEVEL SECURITY;

--
-- Name: student_invitations student_invitations_school_isolation; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY student_invitations_school_isolation ON public.student_invitations USING ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid)) WITH CHECK ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid));


--
-- Name: student_password_reset_codes; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.student_password_reset_codes ENABLE ROW LEVEL SECURITY;

--
-- Name: student_password_reset_codes student_password_reset_codes_school_isolation; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY student_password_reset_codes_school_isolation ON public.student_password_reset_codes USING ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid)) WITH CHECK ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid));


--
-- Name: teacher_assignments; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.teacher_assignments ENABLE ROW LEVEL SECURITY;

--
-- Name: teacher_assignments teacher_assignments_school_admin_delete; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY teacher_assignments_school_admin_delete ON public.teacher_assignments FOR DELETE TO app_api, kidstech_app USING (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.assign_teachers'::text)));


--
-- Name: teacher_assignments teacher_assignments_school_admin_insert; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY teacher_assignments_school_admin_insert ON public.teacher_assignments FOR INSERT TO app_api, kidstech_app WITH CHECK (((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.assign_teachers'::text)));


--
-- Name: teacher_assignments teacher_assignments_scoped_select; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY teacher_assignments_scoped_select ON public.teacher_assignments FOR SELECT TO app_api, kidstech_app USING ((((app.current_role_key() = 'teacher'::text) AND (teacher_id = app.current_user_id()) AND (school_id = app.current_school_id()) AND ((((role_type)::text = 'class_teacher'::text) AND app.has_current_permission('teacher.class.view'::text)) OR (((role_type)::text = 'subject_teacher'::text) AND app.has_current_permission('teacher.subjects.view'::text)))) OR ((app.current_role_key() = 'school_admin'::text) AND (school_id = app.current_school_id()) AND app.is_member_of(school_id) AND app.has_current_permission('academics.assign_teachers'::text))));


--
-- Name: teacher_subject_assignments; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.teacher_subject_assignments ENABLE ROW LEVEL SECURITY;

--
-- Name: teacher_subject_assignments teacher_subject_assignments_school_isolation; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY teacher_subject_assignments_school_isolation ON public.teacher_subject_assignments USING ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid)) WITH CHECK ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid));


--
-- Name: timetable_entries; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.timetable_entries ENABLE ROW LEVEL SECURITY;

--
-- Name: timetable_entries timetable_entries_school_isolation; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY timetable_entries_school_isolation ON public.timetable_entries USING ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid)) WITH CHECK ((school_id = (NULLIF(current_setting('app.current_school_id'::text, true), ''::text))::uuid));


--
-- Name: user_permission_overrides; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.user_permission_overrides ENABLE ROW LEVEL SECURITY;

--
-- Name: user_profiles; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: users; Type: ROW SECURITY; Schema: public; Owner: postgres
--

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

--
-- Name: users users_unassigned_teacher_access; Type: POLICY; Schema: public; Owner: postgres
--

CREATE POLICY users_unassigned_teacher_access ON public.users USING (((school_id IS NULL) AND ((role)::text = 'teacher'::text))) WITH CHECK (((school_id IS NULL) AND ((role)::text = 'teacher'::text)));


--
-- Name: SCHEMA app; Type: ACL; Schema: -; Owner: postgres
--

GRANT USAGE ON SCHEMA app TO app_internal;
GRANT USAGE ON SCHEMA app TO kidstech_app;
GRANT USAGE ON SCHEMA app TO app_api;
GRANT USAGE ON SCHEMA app TO kidstech_platform;


--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: pg_database_owner
--

GRANT USAGE ON SCHEMA public TO app_internal;
GRANT USAGE ON SCHEMA public TO kidstech_app;


--
-- Name: FUNCTION accept_teacher_invitation(p_invitation_id uuid, p_token_hash character, p_username text, p_password_hash text, p_google_sub text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.accept_teacher_invitation(p_invitation_id uuid, p_token_hash character, p_username text, p_password_hash text, p_google_sub text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.accept_teacher_invitation(p_invitation_id uuid, p_token_hash character, p_username text, p_password_hash text, p_google_sub text) TO kidstech_platform;


--
-- Name: FUNCTION assign_teacher(p_teacher_id uuid, p_school_id uuid, p_class_id uuid, p_is_class_teacher boolean); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.assign_teacher(p_teacher_id uuid, p_school_id uuid, p_class_id uuid, p_is_class_teacher boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION app.assign_teacher(p_teacher_id uuid, p_school_id uuid, p_class_id uuid, p_is_class_teacher boolean) TO kidstech_platform;


--
-- Name: FUNCTION auth_session_exists(p_token_hash character); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.auth_session_exists(p_token_hash character) FROM PUBLIC;
GRANT ALL ON FUNCTION app.auth_session_exists(p_token_hash character) TO kidstech_app;
GRANT ALL ON FUNCTION app.auth_session_exists(p_token_hash character) TO app_api;


--
-- Name: FUNCTION create_platform_catalogue_course(p_name text, p_description text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.create_platform_catalogue_course(p_name text, p_description text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.create_platform_catalogue_course(p_name text, p_description text) TO kidstech_platform;


--
-- Name: FUNCTION create_platform_catalogue_subject(p_course_id uuid, p_name text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.create_platform_catalogue_subject(p_course_id uuid, p_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.create_platform_catalogue_subject(p_course_id uuid, p_name text) TO kidstech_platform;


--
-- Name: FUNCTION create_platform_school_class(p_school_id uuid, p_name text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.create_platform_school_class(p_school_id uuid, p_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.create_platform_school_class(p_school_id uuid, p_name text) TO kidstech_platform;


--
-- Name: FUNCTION create_unassigned_teacher_membership(p_user_id uuid, p_invitation_id uuid); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.create_unassigned_teacher_membership(p_user_id uuid, p_invitation_id uuid) FROM PUBLIC;


--
-- Name: FUNCTION current_email(); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.current_email() FROM PUBLIC;
GRANT ALL ON FUNCTION app.current_email() TO kidstech_app;
GRANT ALL ON FUNCTION app.current_email() TO app_api;


--
-- Name: FUNCTION current_role_key(); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.current_role_key() FROM PUBLIC;
GRANT ALL ON FUNCTION app.current_role_key() TO kidstech_app;
GRANT ALL ON FUNCTION app.current_role_key() TO app_api;
GRANT ALL ON FUNCTION app.current_role_key() TO kidstech_platform;


--
-- Name: FUNCTION current_school_id(); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.current_school_id() FROM PUBLIC;
GRANT ALL ON FUNCTION app.current_school_id() TO kidstech_app;
GRANT ALL ON FUNCTION app.current_school_id() TO app_api;
GRANT ALL ON FUNCTION app.current_school_id() TO kidstech_platform;


--
-- Name: FUNCTION current_user_id(); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.current_user_id() FROM PUBLIC;
GRANT ALL ON FUNCTION app.current_user_id() TO kidstech_app;
GRANT ALL ON FUNCTION app.current_user_id() TO app_api;
GRANT ALL ON FUNCTION app.current_user_id() TO kidstech_platform;


--
-- Name: FUNCTION find_student_login_account(p_school_id uuid, p_username text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.find_student_login_account(p_school_id uuid, p_username text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.find_student_login_account(p_school_id uuid, p_username text) TO kidstech_app;
GRANT ALL ON FUNCTION app.find_student_login_account(p_school_id uuid, p_username text) TO app_api;


--
-- Name: FUNCTION get_platform_examination_overview(); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.get_platform_examination_overview() FROM PUBLIC;
GRANT ALL ON FUNCTION app.get_platform_examination_overview() TO kidstech_platform;


--
-- Name: FUNCTION get_platform_school_assignments(p_school_id uuid); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.get_platform_school_assignments(p_school_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.get_platform_school_assignments(p_school_id uuid) TO kidstech_platform;


--
-- Name: FUNCTION get_platform_school_classes(p_school_id uuid); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.get_platform_school_classes(p_school_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.get_platform_school_classes(p_school_id uuid) TO kidstech_platform;


--
-- Name: FUNCTION get_platform_school_courses(p_school_id uuid); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.get_platform_school_courses(p_school_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.get_platform_school_courses(p_school_id uuid) TO kidstech_platform;


--
-- Name: FUNCTION get_staff_login_account(p_user_id uuid, p_school_id uuid, p_role text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.get_staff_login_account(p_user_id uuid, p_school_id uuid, p_role text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.get_staff_login_account(p_user_id uuid, p_school_id uuid, p_role text) TO kidstech_app;
GRANT ALL ON FUNCTION app.get_staff_login_account(p_user_id uuid, p_school_id uuid, p_role text) TO app_api;


--
-- Name: FUNCTION get_unassigned_school_admin_login_account(p_user_id uuid); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.get_unassigned_school_admin_login_account(p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.get_unassigned_school_admin_login_account(p_user_id uuid) TO kidstech_app;
GRANT ALL ON FUNCTION app.get_unassigned_school_admin_login_account(p_user_id uuid) TO app_api;


--
-- Name: FUNCTION guard_conversation_participant_state(); Type: ACL; Schema: app; Owner: postgres
--

REVOKE ALL ON FUNCTION app.guard_conversation_participant_state() FROM PUBLIC;
GRANT ALL ON FUNCTION app.guard_conversation_participant_state() TO kidstech_app;
GRANT ALL ON FUNCTION app.guard_conversation_participant_state() TO app_api;
GRANT ALL ON FUNCTION app.guard_conversation_participant_state() TO kidstech_platform;


--
-- Name: FUNCTION has_current_permission(p_permission_key text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.has_current_permission(p_permission_key text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.has_current_permission(p_permission_key text) TO kidstech_app;
GRANT ALL ON FUNCTION app.has_current_permission(p_permission_key text) TO app_api;
GRANT ALL ON FUNCTION app.has_current_permission(p_permission_key text) TO kidstech_platform;


--
-- Name: FUNCTION has_platform_permission(p_permission_key text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.has_platform_permission(p_permission_key text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.has_platform_permission(p_permission_key text) TO kidstech_platform;


--
-- Name: FUNCTION has_platform_school_permission(p_school_id uuid, p_permission_key text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.has_platform_school_permission(p_school_id uuid, p_permission_key text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.has_platform_school_permission(p_school_id uuid, p_permission_key text) TO kidstech_platform;
GRANT ALL ON FUNCTION app.has_platform_school_permission(p_school_id uuid, p_permission_key text) TO kidstech_app;
GRANT ALL ON FUNCTION app.has_platform_school_permission(p_school_id uuid, p_permission_key text) TO app_api;


--
-- Name: FUNCTION is_active_school_participant(p_school_id uuid, p_participant_id uuid, p_participant_type text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.is_active_school_participant(p_school_id uuid, p_participant_id uuid, p_participant_type text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_active_school_participant(p_school_id uuid, p_participant_id uuid, p_participant_type text) TO kidstech_app;
GRANT ALL ON FUNCTION app.is_active_school_participant(p_school_id uuid, p_participant_id uuid, p_participant_type text) TO app_api;
GRANT ALL ON FUNCTION app.is_active_school_participant(p_school_id uuid, p_participant_id uuid, p_participant_type text) TO kidstech_platform;


--
-- Name: FUNCTION is_current_conversation_creator(p_conversation_id uuid, p_school_id uuid); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.is_current_conversation_creator(p_conversation_id uuid, p_school_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_current_conversation_creator(p_conversation_id uuid, p_school_id uuid) TO kidstech_app;
GRANT ALL ON FUNCTION app.is_current_conversation_creator(p_conversation_id uuid, p_school_id uuid) TO app_api;
GRANT ALL ON FUNCTION app.is_current_conversation_creator(p_conversation_id uuid, p_school_id uuid) TO kidstech_platform;


--
-- Name: FUNCTION is_current_conversation_participant(p_conversation_id uuid, p_school_id uuid); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.is_current_conversation_participant(p_conversation_id uuid, p_school_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_current_conversation_participant(p_conversation_id uuid, p_school_id uuid) TO kidstech_app;
GRANT ALL ON FUNCTION app.is_current_conversation_participant(p_conversation_id uuid, p_school_id uuid) TO app_api;
GRANT ALL ON FUNCTION app.is_current_conversation_participant(p_conversation_id uuid, p_school_id uuid) TO kidstech_platform;


--
-- Name: FUNCTION is_enrolled(p_class_id uuid); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.is_enrolled(p_class_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_enrolled(p_class_id uuid) TO kidstech_app;
GRANT ALL ON FUNCTION app.is_enrolled(p_class_id uuid) TO app_api;


--
-- Name: FUNCTION is_member_of(p_school_id uuid); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.is_member_of(p_school_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_member_of(p_school_id uuid) TO kidstech_app;
GRANT ALL ON FUNCTION app.is_member_of(p_school_id uuid) TO app_api;
GRANT ALL ON FUNCTION app.is_member_of(p_school_id uuid) TO kidstech_platform;


--
-- Name: FUNCTION is_registration_membership_valid(p_user_id uuid, p_school_id uuid, p_role_id uuid, p_membership_status text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.is_registration_membership_valid(p_user_id uuid, p_school_id uuid, p_role_id uuid, p_membership_status text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_registration_membership_valid(p_user_id uuid, p_school_id uuid, p_role_id uuid, p_membership_status text) TO kidstech_app;
GRANT ALL ON FUNCTION app.is_registration_membership_valid(p_user_id uuid, p_school_id uuid, p_role_id uuid, p_membership_status text) TO app_api;


--
-- Name: FUNCTION list_platform_catalogue_subjects(); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.list_platform_catalogue_subjects() FROM PUBLIC;
GRANT ALL ON FUNCTION app.list_platform_catalogue_subjects() TO kidstech_platform;


--
-- Name: FUNCTION prevent_session_unrevocation(); Type: ACL; Schema: app; Owner: postgres
--

REVOKE ALL ON FUNCTION app.prevent_session_unrevocation() FROM PUBLIC;
GRANT ALL ON FUNCTION app.prevent_session_unrevocation() TO kidstech_app;
GRANT ALL ON FUNCTION app.prevent_session_unrevocation() TO app_api;
GRANT ALL ON FUNCTION app.prevent_session_unrevocation() TO kidstech_platform;


--
-- Name: FUNCTION reset_school_admin_password(p_user_id uuid, p_school_id uuid, p_email text, p_password_hash text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.reset_school_admin_password(p_user_id uuid, p_school_id uuid, p_email text, p_password_hash text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.reset_school_admin_password(p_user_id uuid, p_school_id uuid, p_email text, p_password_hash text) TO kidstech_app;
GRANT ALL ON FUNCTION app.reset_school_admin_password(p_user_id uuid, p_school_id uuid, p_email text, p_password_hash text) TO app_api;


--
-- Name: FUNCTION reset_student_password(p_school_id uuid, p_username text, p_code_hash character, p_password_hash text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.reset_student_password(p_school_id uuid, p_username text, p_code_hash character, p_password_hash text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.reset_student_password(p_school_id uuid, p_username text, p_code_hash character, p_password_hash text) TO kidstech_app;
GRANT ALL ON FUNCTION app.reset_student_password(p_school_id uuid, p_username text, p_code_hash character, p_password_hash text) TO app_api;


--
-- Name: FUNCTION resolve_auth_session(p_token_hash character); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.resolve_auth_session(p_token_hash character) FROM PUBLIC;
GRANT ALL ON FUNCTION app.resolve_auth_session(p_token_hash character) TO kidstech_app;
GRANT ALL ON FUNCTION app.resolve_auth_session(p_token_hash character) TO app_api;


--
-- Name: FUNCTION resolve_legacy_school_user_session(p_token_hash text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.resolve_legacy_school_user_session(p_token_hash text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.resolve_legacy_school_user_session(p_token_hash text) TO kidstech_app;


--
-- Name: FUNCTION set_platform_school_course_assignment(p_school_id uuid, p_course_id uuid, p_class_id uuid, p_assigned boolean); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.set_platform_school_course_assignment(p_school_id uuid, p_course_id uuid, p_class_id uuid, p_assigned boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION app.set_platform_school_course_assignment(p_school_id uuid, p_course_id uuid, p_class_id uuid, p_assigned boolean) TO kidstech_platform;


--
-- Name: FUNCTION sync_legacy_user_permissions(); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.sync_legacy_user_permissions() FROM PUBLIC;
GRANT ALL ON FUNCTION app.sync_legacy_user_permissions() TO kidstech_app;
GRANT ALL ON FUNCTION app.sync_legacy_user_permissions() TO kidstech_platform;


--
-- Name: FUNCTION sync_platform_admin_identity(p_admin_id uuid); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.sync_platform_admin_identity(p_admin_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.sync_platform_admin_identity(p_admin_id uuid) TO kidstech_platform;
GRANT ALL ON FUNCTION app.sync_platform_admin_identity(p_admin_id uuid) TO app_api;


--
-- Name: FUNCTION sync_school_admin_membership(p_user_id uuid, p_school_id uuid); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION app.sync_school_admin_membership(p_user_id uuid, p_school_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.sync_school_admin_membership(p_user_id uuid, p_school_id uuid) TO kidstech_platform;


--
-- Name: FUNCTION find_school_admin_login_account(p_identity text); Type: ACL; Schema: public; Owner: app_internal
--

REVOKE ALL ON FUNCTION public.find_school_admin_login_account(p_identity text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.find_school_admin_login_account(p_identity text) TO kidstech_platform;


--
-- Name: FUNCTION find_school_user_session(p_token_hash text); Type: ACL; Schema: public; Owner: postgres
--

REVOKE ALL ON FUNCTION public.find_school_user_session(p_token_hash text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.find_school_user_session(p_token_hash text) TO kidstech_platform;


--
-- Name: FUNCTION find_staff_login_account(p_email text, p_role text); Type: ACL; Schema: public; Owner: app_internal
--

REVOKE ALL ON FUNCTION public.find_staff_login_account(p_email text, p_role text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.find_staff_login_account(p_email text, p_role text) TO kidstech_platform;


--
-- Name: FUNCTION find_teacher_login_account(p_email text); Type: ACL; Schema: public; Owner: postgres
--

REVOKE ALL ON FUNCTION public.find_teacher_login_account(p_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.find_teacher_login_account(p_email text) TO kidstech_platform;


--
-- Name: FUNCTION find_teacher_password_login_account(p_email text); Type: ACL; Schema: public; Owner: postgres
--

REVOKE ALL ON FUNCTION public.find_teacher_password_login_account(p_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.find_teacher_password_login_account(p_email text) TO kidstech_platform;


--
-- Name: FUNCTION find_teacher_session(p_token_hash text); Type: ACL; Schema: public; Owner: postgres
--

REVOKE ALL ON FUNCTION public.find_teacher_session(p_token_hash text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.find_teacher_session(p_token_hash text) TO kidstech_platform;


--
-- Name: FUNCTION get_platform_dashboard_statistics(); Type: ACL; Schema: public; Owner: postgres
--

REVOKE ALL ON FUNCTION public.get_platform_dashboard_statistics() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_platform_dashboard_statistics() TO kidstech_platform;


--
-- Name: FUNCTION normalize_school_admin_identity(value text); Type: ACL; Schema: public; Owner: postgres
--

GRANT ALL ON FUNCTION public.normalize_school_admin_identity(value text) TO kidstech_app;


--
-- Name: FUNCTION platform_assign_school_admin(p_application_id uuid, p_school_id uuid, p_permissions jsonb); Type: ACL; Schema: public; Owner: postgres
--

REVOKE ALL ON FUNCTION public.platform_assign_school_admin(p_application_id uuid, p_school_id uuid, p_permissions jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.platform_assign_school_admin(p_application_id uuid, p_school_id uuid, p_permissions jsonb) TO kidstech_platform;


--
-- Name: FUNCTION platform_assign_teacher(p_teacher_id uuid, p_school_id uuid, p_class_id uuid, p_is_class_teacher boolean, p_admin_id uuid); Type: ACL; Schema: public; Owner: postgres
--

REVOKE ALL ON FUNCTION public.platform_assign_teacher(p_teacher_id uuid, p_school_id uuid, p_class_id uuid, p_is_class_teacher boolean, p_admin_id uuid) FROM PUBLIC;


--
-- Name: FUNCTION platform_list_access_control_users(p_role text, p_admin_id uuid); Type: ACL; Schema: public; Owner: postgres
--

REVOKE ALL ON FUNCTION public.platform_list_access_control_users(p_role text, p_admin_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.platform_list_access_control_users(p_role text, p_admin_id uuid) TO kidstech_platform;


--
-- Name: FUNCTION platform_list_teachers(); Type: ACL; Schema: public; Owner: postgres
--

REVOKE ALL ON FUNCTION public.platform_list_teachers() FROM PUBLIC;
GRANT ALL ON FUNCTION public.platform_list_teachers() TO kidstech_platform;


--
-- Name: FUNCTION platform_set_access_control_permissions(p_user_id uuid, p_role text, p_permissions jsonb, p_admin_id uuid); Type: ACL; Schema: public; Owner: postgres
--

REVOKE ALL ON FUNCTION public.platform_set_access_control_permissions(p_user_id uuid, p_role text, p_permissions jsonb, p_admin_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.platform_set_access_control_permissions(p_user_id uuid, p_role text, p_permissions jsonb, p_admin_id uuid) TO kidstech_platform;


--
-- Name: TABLE admin_login_usernames; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.admin_login_usernames TO kidstech_app;


--
-- Name: TABLE audit_logs; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.audit_logs TO kidstech_app;
GRANT SELECT ON TABLE public.audit_logs TO kidstech_platform;


--
-- Name: COLUMN audit_logs.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(school_id) ON TABLE public.audit_logs TO app_internal;


--
-- Name: COLUMN audit_logs.actor_user_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(actor_user_id) ON TABLE public.audit_logs TO app_internal;


--
-- Name: COLUMN audit_logs.actor_type; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(actor_type) ON TABLE public.audit_logs TO app_internal;


--
-- Name: COLUMN audit_logs.action; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(action) ON TABLE public.audit_logs TO app_internal;


--
-- Name: COLUMN audit_logs.resource_type; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(resource_type) ON TABLE public.audit_logs TO app_internal;


--
-- Name: COLUMN audit_logs.resource_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(resource_id) ON TABLE public.audit_logs TO app_internal;


--
-- Name: COLUMN audit_logs.before_data; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(before_data) ON TABLE public.audit_logs TO app_internal;


--
-- Name: COLUMN audit_logs.after_data; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(after_data) ON TABLE public.audit_logs TO app_internal;


--
-- Name: TABLE auth_sessions; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.auth_sessions TO kidstech_app;


--
-- Name: COLUMN auth_sessions.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.auth_sessions TO app_internal;
GRANT SELECT(id) ON TABLE public.auth_sessions TO kidstech_app;
GRANT SELECT(id) ON TABLE public.auth_sessions TO app_api;
GRANT SELECT(id) ON TABLE public.auth_sessions TO kidstech_platform;


--
-- Name: COLUMN auth_sessions.user_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(user_id) ON TABLE public.auth_sessions TO app_internal;
GRANT SELECT(user_id),INSERT(user_id) ON TABLE public.auth_sessions TO kidstech_app;
GRANT SELECT(user_id),INSERT(user_id) ON TABLE public.auth_sessions TO app_api;
GRANT SELECT(user_id) ON TABLE public.auth_sessions TO kidstech_platform;


--
-- Name: COLUMN auth_sessions.membership_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(membership_id),UPDATE(membership_id) ON TABLE public.auth_sessions TO app_internal;
GRANT SELECT(membership_id),INSERT(membership_id),UPDATE(membership_id) ON TABLE public.auth_sessions TO kidstech_app;
GRANT SELECT(membership_id),INSERT(membership_id),UPDATE(membership_id) ON TABLE public.auth_sessions TO app_api;


--
-- Name: COLUMN auth_sessions.refresh_token_hash; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(refresh_token_hash) ON TABLE public.auth_sessions TO app_internal;
GRANT SELECT(refresh_token_hash),INSERT(refresh_token_hash) ON TABLE public.auth_sessions TO kidstech_app;
GRANT SELECT(refresh_token_hash),INSERT(refresh_token_hash) ON TABLE public.auth_sessions TO app_api;


--
-- Name: COLUMN auth_sessions.expires_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(expires_at) ON TABLE public.auth_sessions TO app_internal;
GRANT SELECT(expires_at),INSERT(expires_at) ON TABLE public.auth_sessions TO kidstech_app;
GRANT SELECT(expires_at),INSERT(expires_at) ON TABLE public.auth_sessions TO app_api;


--
-- Name: COLUMN auth_sessions.revoked_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(revoked_at),UPDATE(revoked_at) ON TABLE public.auth_sessions TO app_internal;
GRANT SELECT(revoked_at),UPDATE(revoked_at) ON TABLE public.auth_sessions TO kidstech_app;
GRANT SELECT(revoked_at),UPDATE(revoked_at) ON TABLE public.auth_sessions TO app_api;
GRANT SELECT(revoked_at),UPDATE(revoked_at) ON TABLE public.auth_sessions TO kidstech_platform;


--
-- Name: COLUMN auth_sessions.last_used_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT UPDATE(last_used_at) ON TABLE public.auth_sessions TO app_internal;
GRANT UPDATE(last_used_at) ON TABLE public.auth_sessions TO kidstech_app;
GRANT UPDATE(last_used_at) ON TABLE public.auth_sessions TO app_api;


--
-- Name: TABLE class_courses; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,DELETE ON TABLE public.class_courses TO kidstech_app;
GRANT DELETE ON TABLE public.class_courses TO app_internal;
GRANT DELETE ON TABLE public.class_courses TO app_api;


--
-- Name: COLUMN class_courses.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_id),INSERT(school_id) ON TABLE public.class_courses TO app_internal;
GRANT INSERT(school_id) ON TABLE public.class_courses TO kidstech_app;
GRANT INSERT(school_id) ON TABLE public.class_courses TO app_api;


--
-- Name: COLUMN class_courses.class_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(class_id),INSERT(class_id) ON TABLE public.class_courses TO app_internal;
GRANT INSERT(class_id) ON TABLE public.class_courses TO kidstech_app;
GRANT INSERT(class_id) ON TABLE public.class_courses TO app_api;


--
-- Name: COLUMN class_courses.course_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(course_id),INSERT(course_id) ON TABLE public.class_courses TO app_internal;
GRANT INSERT(course_id) ON TABLE public.class_courses TO kidstech_app;
GRANT INSERT(course_id) ON TABLE public.class_courses TO app_api;


--
-- Name: COLUMN class_courses.assigned_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(assigned_at),UPDATE(assigned_at) ON TABLE public.class_courses TO app_internal;
GRANT UPDATE(assigned_at) ON TABLE public.class_courses TO kidstech_app;
GRANT UPDATE(assigned_at) ON TABLE public.class_courses TO app_api;


--
-- Name: COLUMN class_courses.status; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(status),UPDATE(status) ON TABLE public.class_courses TO app_internal;
GRANT UPDATE(status) ON TABLE public.class_courses TO kidstech_app;
GRANT UPDATE(status) ON TABLE public.class_courses TO app_api;


--
-- Name: TABLE classes; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,DELETE ON TABLE public.classes TO kidstech_app;
GRANT DELETE ON TABLE public.classes TO app_api;


--
-- Name: COLUMN classes.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.classes TO app_internal;


--
-- Name: COLUMN classes.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_id),INSERT(school_id) ON TABLE public.classes TO app_internal;
GRANT INSERT(school_id) ON TABLE public.classes TO kidstech_app;
GRANT INSERT(school_id) ON TABLE public.classes TO app_api;


--
-- Name: COLUMN classes.name; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(name),INSERT(name) ON TABLE public.classes TO app_internal;
GRANT INSERT(name),UPDATE(name) ON TABLE public.classes TO kidstech_app;
GRANT INSERT(name),UPDATE(name) ON TABLE public.classes TO app_api;


--
-- Name: TABLE conversation_participants; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT ON TABLE public.conversation_participants TO kidstech_app;
GRANT SELECT ON TABLE public.conversation_participants TO kidstech_platform;


--
-- Name: COLUMN conversation_participants.conversation_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(conversation_id) ON TABLE public.conversation_participants TO kidstech_app;
GRANT INSERT(conversation_id) ON TABLE public.conversation_participants TO app_api;
GRANT INSERT(conversation_id) ON TABLE public.conversation_participants TO kidstech_platform;
GRANT SELECT(conversation_id) ON TABLE public.conversation_participants TO app_internal;


--
-- Name: COLUMN conversation_participants.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(school_id) ON TABLE public.conversation_participants TO kidstech_app;
GRANT INSERT(school_id) ON TABLE public.conversation_participants TO app_api;
GRANT INSERT(school_id) ON TABLE public.conversation_participants TO kidstech_platform;
GRANT SELECT(school_id) ON TABLE public.conversation_participants TO app_internal;


--
-- Name: COLUMN conversation_participants.participant_type; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(participant_type) ON TABLE public.conversation_participants TO kidstech_app;
GRANT INSERT(participant_type) ON TABLE public.conversation_participants TO app_api;
GRANT INSERT(participant_type) ON TABLE public.conversation_participants TO kidstech_platform;
GRANT SELECT(participant_type) ON TABLE public.conversation_participants TO app_internal;


--
-- Name: COLUMN conversation_participants.participant_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(participant_id) ON TABLE public.conversation_participants TO kidstech_app;
GRANT INSERT(participant_id) ON TABLE public.conversation_participants TO app_api;
GRANT INSERT(participant_id) ON TABLE public.conversation_participants TO kidstech_platform;
GRANT SELECT(participant_id) ON TABLE public.conversation_participants TO app_internal;


--
-- Name: COLUMN conversation_participants.school_user_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(school_user_id) ON TABLE public.conversation_participants TO kidstech_app;
GRANT INSERT(school_user_id) ON TABLE public.conversation_participants TO app_api;
GRANT INSERT(school_user_id) ON TABLE public.conversation_participants TO kidstech_platform;


--
-- Name: COLUMN conversation_participants.platform_admin_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(platform_admin_id) ON TABLE public.conversation_participants TO kidstech_app;
GRANT INSERT(platform_admin_id) ON TABLE public.conversation_participants TO app_api;
GRANT INSERT(platform_admin_id) ON TABLE public.conversation_participants TO kidstech_platform;


--
-- Name: COLUMN conversation_participants.last_read_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT UPDATE(last_read_at) ON TABLE public.conversation_participants TO kidstech_app;
GRANT UPDATE(last_read_at) ON TABLE public.conversation_participants TO app_api;
GRANT UPDATE(last_read_at) ON TABLE public.conversation_participants TO kidstech_platform;


--
-- Name: COLUMN conversation_participants.archived_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT UPDATE(archived_at) ON TABLE public.conversation_participants TO kidstech_app;
GRANT UPDATE(archived_at) ON TABLE public.conversation_participants TO app_api;
GRANT UPDATE(archived_at) ON TABLE public.conversation_participants TO kidstech_platform;


--
-- Name: COLUMN conversation_participants.starred_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT UPDATE(starred_at) ON TABLE public.conversation_participants TO kidstech_app;
GRANT UPDATE(starred_at) ON TABLE public.conversation_participants TO app_api;
GRANT UPDATE(starred_at) ON TABLE public.conversation_participants TO kidstech_platform;


--
-- Name: TABLE conversations; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT ON TABLE public.conversations TO kidstech_app;
GRANT SELECT ON TABLE public.conversations TO kidstech_platform;


--
-- Name: COLUMN conversations.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.conversations TO app_internal;


--
-- Name: COLUMN conversations.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(school_id) ON TABLE public.conversations TO kidstech_app;
GRANT INSERT(school_id) ON TABLE public.conversations TO app_api;
GRANT INSERT(school_id) ON TABLE public.conversations TO kidstech_platform;
GRANT SELECT(school_id) ON TABLE public.conversations TO app_internal;


--
-- Name: COLUMN conversations.conversation_type; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(conversation_type) ON TABLE public.conversations TO kidstech_app;
GRANT INSERT(conversation_type) ON TABLE public.conversations TO app_api;
GRANT INSERT(conversation_type) ON TABLE public.conversations TO kidstech_platform;


--
-- Name: COLUMN conversations.title; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(title) ON TABLE public.conversations TO kidstech_app;
GRANT INSERT(title) ON TABLE public.conversations TO app_api;
GRANT INSERT(title) ON TABLE public.conversations TO kidstech_platform;


--
-- Name: COLUMN conversations.created_by_type; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(created_by_type) ON TABLE public.conversations TO kidstech_app;
GRANT INSERT(created_by_type) ON TABLE public.conversations TO app_api;
GRANT INSERT(created_by_type) ON TABLE public.conversations TO kidstech_platform;
GRANT SELECT(created_by_type) ON TABLE public.conversations TO app_internal;


--
-- Name: COLUMN conversations.created_by_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(created_by_id) ON TABLE public.conversations TO kidstech_app;
GRANT INSERT(created_by_id) ON TABLE public.conversations TO app_api;
GRANT INSERT(created_by_id) ON TABLE public.conversations TO kidstech_platform;
GRANT SELECT(created_by_id) ON TABLE public.conversations TO app_internal;


--
-- Name: COLUMN conversations.updated_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT UPDATE(updated_at) ON TABLE public.conversations TO kidstech_app;
GRANT UPDATE(updated_at) ON TABLE public.conversations TO app_api;
GRANT UPDATE(updated_at) ON TABLE public.conversations TO kidstech_platform;


--
-- Name: TABLE courses; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT ON TABLE public.courses TO kidstech_app;


--
-- Name: COLUMN courses.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.courses TO app_internal;


--
-- Name: COLUMN courses.name; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(name),INSERT(name) ON TABLE public.courses TO app_internal;


--
-- Name: COLUMN courses.description; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(description),INSERT(description) ON TABLE public.courses TO app_internal;


--
-- Name: COLUMN courses.code; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(code) ON TABLE public.courses TO app_internal;


--
-- Name: COLUMN courses.status; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(status) ON TABLE public.courses TO app_internal;


--
-- Name: COLUMN exam_attempts.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.exam_attempts TO app_internal;


--
-- Name: COLUMN exam_attempts.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_id) ON TABLE public.exam_attempts TO app_internal;


--
-- Name: COLUMN exam_attempts.examination_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(examination_id) ON TABLE public.exam_attempts TO app_internal;


--
-- Name: COLUMN exam_attempts.status; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(status) ON TABLE public.exam_attempts TO app_internal;


--
-- Name: COLUMN examinations.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.examinations TO app_internal;


--
-- Name: COLUMN examinations.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_id) ON TABLE public.examinations TO app_internal;


--
-- Name: COLUMN examinations.status; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(status) ON TABLE public.examinations TO app_internal;


--
-- Name: TABLE messages; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT ON TABLE public.messages TO kidstech_app;
GRANT SELECT ON TABLE public.messages TO kidstech_platform;


--
-- Name: COLUMN messages.conversation_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(conversation_id) ON TABLE public.messages TO kidstech_app;
GRANT INSERT(conversation_id) ON TABLE public.messages TO app_api;
GRANT INSERT(conversation_id) ON TABLE public.messages TO kidstech_platform;


--
-- Name: COLUMN messages.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(school_id) ON TABLE public.messages TO kidstech_app;
GRANT INSERT(school_id) ON TABLE public.messages TO app_api;
GRANT INSERT(school_id) ON TABLE public.messages TO kidstech_platform;


--
-- Name: COLUMN messages.sender_type; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(sender_type) ON TABLE public.messages TO kidstech_app;
GRANT INSERT(sender_type) ON TABLE public.messages TO app_api;
GRANT INSERT(sender_type) ON TABLE public.messages TO kidstech_platform;


--
-- Name: COLUMN messages.sender_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(sender_id) ON TABLE public.messages TO kidstech_app;
GRANT INSERT(sender_id) ON TABLE public.messages TO app_api;
GRANT INSERT(sender_id) ON TABLE public.messages TO kidstech_platform;


--
-- Name: COLUMN messages.body; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(body) ON TABLE public.messages TO kidstech_app;
GRANT INSERT(body) ON TABLE public.messages TO app_api;
GRANT INSERT(body) ON TABLE public.messages TO kidstech_platform;


--
-- Name: TABLE permissions; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.permissions TO kidstech_app;


--
-- Name: COLUMN permissions.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.permissions TO app_internal;


--
-- Name: COLUMN permissions.key; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(key) ON TABLE public.permissions TO app_internal;


--
-- Name: TABLE platform_admin_sessions; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.platform_admin_sessions TO kidstech_app;


--
-- Name: COLUMN platform_admin_sessions.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.platform_admin_sessions TO kidstech_platform;


--
-- Name: COLUMN platform_admin_sessions.platform_admin_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(platform_admin_id),INSERT(platform_admin_id) ON TABLE public.platform_admin_sessions TO kidstech_platform;


--
-- Name: COLUMN platform_admin_sessions.token_hash; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(token_hash),INSERT(token_hash) ON TABLE public.platform_admin_sessions TO kidstech_platform;


--
-- Name: COLUMN platform_admin_sessions.expires_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(expires_at),INSERT(expires_at) ON TABLE public.platform_admin_sessions TO kidstech_platform;


--
-- Name: COLUMN platform_admin_sessions.last_used_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT UPDATE(last_used_at) ON TABLE public.platform_admin_sessions TO kidstech_platform;


--
-- Name: COLUMN platform_admin_sessions.revoked_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(revoked_at),UPDATE(revoked_at) ON TABLE public.platform_admin_sessions TO kidstech_platform;


--
-- Name: TABLE platform_admins; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.platform_admins TO kidstech_app;


--
-- Name: COLUMN platform_admins.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.platform_admins TO app_internal;
GRANT SELECT(id) ON TABLE public.platform_admins TO kidstech_platform;


--
-- Name: COLUMN platform_admins.username; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(username) ON TABLE public.platform_admins TO app_internal;
GRANT SELECT(username),INSERT(username) ON TABLE public.platform_admins TO kidstech_platform;


--
-- Name: COLUMN platform_admins.email; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(email) ON TABLE public.platform_admins TO app_internal;
GRANT SELECT(email),INSERT(email),UPDATE(email) ON TABLE public.platform_admins TO kidstech_platform;


--
-- Name: COLUMN platform_admins.password_hash; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(password_hash) ON TABLE public.platform_admins TO app_internal;
GRANT SELECT(password_hash),INSERT(password_hash),UPDATE(password_hash) ON TABLE public.platform_admins TO kidstech_platform;


--
-- Name: COLUMN platform_admins.google_sub; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(google_sub) ON TABLE public.platform_admins TO app_internal;
GRANT SELECT(google_sub),UPDATE(google_sub) ON TABLE public.platform_admins TO kidstech_platform;


--
-- Name: COLUMN platform_admins.status; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(status) ON TABLE public.platform_admins TO app_internal;
GRANT SELECT(status) ON TABLE public.platform_admins TO kidstech_platform;


--
-- Name: COLUMN platform_admins.created_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(created_at) ON TABLE public.platform_admins TO app_internal;
GRANT SELECT(created_at) ON TABLE public.platform_admins TO kidstech_platform;


--
-- Name: COLUMN platform_admins.updated_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(updated_at) ON TABLE public.platform_admins TO app_internal;
GRANT SELECT(updated_at),UPDATE(updated_at) ON TABLE public.platform_admins TO kidstech_platform;


--
-- Name: COLUMN platform_admins.is_super_admin; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(is_super_admin) ON TABLE public.platform_admins TO app_internal;
GRANT SELECT(is_super_admin),INSERT(is_super_admin) ON TABLE public.platform_admins TO kidstech_platform;


--
-- Name: TABLE platform_settings; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.platform_settings TO kidstech_app;


--
-- Name: TABLE role_permissions; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.role_permissions TO kidstech_app;
GRANT SELECT ON TABLE public.role_permissions TO app_internal;


--
-- Name: TABLE roles; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.roles TO kidstech_app;


--
-- Name: COLUMN roles.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.roles TO app_internal;
GRANT SELECT(id) ON TABLE public.roles TO kidstech_platform;


--
-- Name: COLUMN roles.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_id) ON TABLE public.roles TO app_internal;
GRANT SELECT(school_id) ON TABLE public.roles TO kidstech_platform;


--
-- Name: COLUMN roles.key; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(key) ON TABLE public.roles TO app_internal;
GRANT SELECT(key) ON TABLE public.roles TO kidstech_platform;


--
-- Name: TABLE school_admin_applications; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.school_admin_applications TO kidstech_app;


--
-- Name: COLUMN school_admin_applications.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.country; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(country) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.state; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(state) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.city; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(city) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.address; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(address) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.postal_code; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(postal_code) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.website; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(website) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.first_name; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(first_name) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.middle_name; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(middle_name) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.last_name; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(last_name) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.gender; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(gender) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.job_title; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(job_title) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.mobile_number; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(mobile_number) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.alternate_mobile_number; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(alternate_mobile_number) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.google_email; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(google_email) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.google_sub; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(google_sub) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.school_phone; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_phone) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.school_email; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_email) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.status; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(status) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.assigned_school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(assigned_school_id) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.permissions; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(permissions) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.submitted_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(submitted_at) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.auth_method; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(auth_method) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.username; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(username) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.password_hash; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(password_hash) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.school_name; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_name) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: COLUMN school_admin_applications.contact_email; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(contact_email) ON TABLE public.school_admin_applications TO kidstech_platform;


--
-- Name: TABLE school_admin_identity_phone_keys; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.school_admin_identity_phone_keys TO kidstech_app;


--
-- Name: TABLE school_admin_identity_registry; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.school_admin_identity_registry TO kidstech_app;


--
-- Name: COLUMN school_admin_identity_registry.application_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(application_id) ON TABLE public.school_admin_identity_registry TO kidstech_platform;


--
-- Name: COLUMN school_admin_identity_registry.user_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(user_id) ON TABLE public.school_admin_identity_registry TO kidstech_platform;


--
-- Name: TABLE school_invitations; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.school_invitations TO kidstech_app;


--
-- Name: TABLE school_memberships; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.school_memberships TO kidstech_app;


--
-- Name: COLUMN school_memberships.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.school_memberships TO app_internal;
GRANT SELECT(id) ON TABLE public.school_memberships TO kidstech_platform;


--
-- Name: COLUMN school_memberships.user_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(user_id),INSERT(user_id) ON TABLE public.school_memberships TO app_internal;
GRANT SELECT(user_id) ON TABLE public.school_memberships TO kidstech_platform;


--
-- Name: COLUMN school_memberships.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_id),INSERT(school_id) ON TABLE public.school_memberships TO app_internal;
GRANT SELECT(school_id) ON TABLE public.school_memberships TO kidstech_platform;


--
-- Name: COLUMN school_memberships.role_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(role_id),INSERT(role_id),UPDATE(role_id) ON TABLE public.school_memberships TO app_internal;
GRANT SELECT(role_id) ON TABLE public.school_memberships TO kidstech_platform;


--
-- Name: COLUMN school_memberships.status; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(status),INSERT(status),UPDATE(status) ON TABLE public.school_memberships TO app_internal;
GRANT SELECT(status) ON TABLE public.school_memberships TO kidstech_platform;


--
-- Name: TABLE school_user_sessions; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.school_user_sessions TO kidstech_app;


--
-- Name: COLUMN school_user_sessions.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.school_user_sessions TO app_internal;


--
-- Name: COLUMN school_user_sessions.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_id) ON TABLE public.school_user_sessions TO app_internal;


--
-- Name: COLUMN school_user_sessions.user_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(user_id) ON TABLE public.school_user_sessions TO app_internal;


--
-- Name: COLUMN school_user_sessions.token_hash; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(token_hash) ON TABLE public.school_user_sessions TO app_internal;


--
-- Name: COLUMN school_user_sessions.expires_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(expires_at) ON TABLE public.school_user_sessions TO app_internal;


--
-- Name: COLUMN school_user_sessions.revoked_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(revoked_at),UPDATE(revoked_at) ON TABLE public.school_user_sessions TO app_internal;


--
-- Name: TABLE schools; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.schools TO kidstech_app;


--
-- Name: COLUMN schools.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.schools TO app_internal;
GRANT SELECT(id) ON TABLE public.schools TO kidstech_platform;


--
-- Name: COLUMN schools.name; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(name) ON TABLE public.schools TO kidstech_platform;
GRANT SELECT(name) ON TABLE public.schools TO app_internal;


--
-- Name: COLUMN schools.slug; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(slug) ON TABLE public.schools TO kidstech_platform;


--
-- Name: COLUMN schools.registration_enabled; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(registration_enabled) ON TABLE public.schools TO kidstech_platform;


--
-- Name: COLUMN schools.status; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(status) ON TABLE public.schools TO app_internal;
GRANT SELECT(status) ON TABLE public.schools TO kidstech_platform;


--
-- Name: COLUMN schools.created_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(created_at) ON TABLE public.schools TO kidstech_platform;


--
-- Name: COLUMN schools.school_code; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_code) ON TABLE public.schools TO kidstech_platform;


--
-- Name: TABLE student_class_assignments; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.student_class_assignments TO kidstech_app;


--
-- Name: TABLE student_course_assignments; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.student_course_assignments TO kidstech_app;


--
-- Name: TABLE student_enrolments; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT ON TABLE public.student_enrolments TO kidstech_app;


--
-- Name: COLUMN student_enrolments.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_id) ON TABLE public.student_enrolments TO app_internal;
GRANT INSERT(school_id) ON TABLE public.student_enrolments TO kidstech_app;
GRANT INSERT(school_id) ON TABLE public.student_enrolments TO app_api;


--
-- Name: COLUMN student_enrolments.class_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(class_id) ON TABLE public.student_enrolments TO app_internal;
GRANT INSERT(class_id) ON TABLE public.student_enrolments TO kidstech_app;
GRANT INSERT(class_id) ON TABLE public.student_enrolments TO app_api;


--
-- Name: COLUMN student_enrolments.student_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(student_id) ON TABLE public.student_enrolments TO app_internal;
GRANT INSERT(student_id) ON TABLE public.student_enrolments TO kidstech_app;
GRANT INSERT(student_id) ON TABLE public.student_enrolments TO app_api;


--
-- Name: COLUMN student_enrolments.status; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(status) ON TABLE public.student_enrolments TO app_internal;
GRANT INSERT(status),UPDATE(status) ON TABLE public.student_enrolments TO kidstech_app;
GRANT INSERT(status),UPDATE(status) ON TABLE public.student_enrolments TO app_api;


--
-- Name: COLUMN student_enrolments.enrolled_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT UPDATE(enrolled_at) ON TABLE public.student_enrolments TO kidstech_app;
GRANT UPDATE(enrolled_at) ON TABLE public.student_enrolments TO app_api;


--
-- Name: TABLE student_invitations; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.student_invitations TO kidstech_app;


--
-- Name: TABLE student_password_reset_codes; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.student_password_reset_codes TO kidstech_app;


--
-- Name: COLUMN student_password_reset_codes.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_id) ON TABLE public.student_password_reset_codes TO app_internal;


--
-- Name: COLUMN student_password_reset_codes.user_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(user_id) ON TABLE public.student_password_reset_codes TO app_internal;


--
-- Name: COLUMN student_password_reset_codes.code_hash; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(code_hash) ON TABLE public.student_password_reset_codes TO app_internal;


--
-- Name: COLUMN student_password_reset_codes.expires_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(expires_at) ON TABLE public.student_password_reset_codes TO app_internal;


--
-- Name: COLUMN student_password_reset_codes.used_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(used_at),UPDATE(used_at) ON TABLE public.student_password_reset_codes TO app_internal;


--
-- Name: TABLE subjects; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT ON TABLE public.subjects TO kidstech_app;
GRANT SELECT ON TABLE public.subjects TO kidstech_platform;


--
-- Name: COLUMN subjects.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.subjects TO app_internal;


--
-- Name: COLUMN subjects.course_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(course_id),INSERT(course_id) ON TABLE public.subjects TO app_internal;


--
-- Name: COLUMN subjects.name; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(name),INSERT(name) ON TABLE public.subjects TO app_internal;


--
-- Name: COLUMN subjects.code; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(code) ON TABLE public.subjects TO app_internal;


--
-- Name: COLUMN subjects.status; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(status) ON TABLE public.subjects TO app_internal;


--
-- Name: TABLE teacher_assignments; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,DELETE ON TABLE public.teacher_assignments TO kidstech_app;
GRANT DELETE ON TABLE public.teacher_assignments TO app_internal;
GRANT DELETE ON TABLE public.teacher_assignments TO app_api;


--
-- Name: COLUMN teacher_assignments.teacher_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(teacher_id),INSERT(teacher_id) ON TABLE public.teacher_assignments TO app_internal;
GRANT INSERT(teacher_id) ON TABLE public.teacher_assignments TO kidstech_app;
GRANT INSERT(teacher_id) ON TABLE public.teacher_assignments TO app_api;


--
-- Name: COLUMN teacher_assignments.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_id),INSERT(school_id) ON TABLE public.teacher_assignments TO app_internal;
GRANT INSERT(school_id) ON TABLE public.teacher_assignments TO kidstech_app;
GRANT INSERT(school_id) ON TABLE public.teacher_assignments TO app_api;


--
-- Name: COLUMN teacher_assignments.is_class_teacher; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(is_class_teacher) ON TABLE public.teacher_assignments TO app_internal;


--
-- Name: COLUMN teacher_assignments.class_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(class_id),INSERT(class_id) ON TABLE public.teacher_assignments TO app_internal;
GRANT INSERT(class_id) ON TABLE public.teacher_assignments TO kidstech_app;
GRANT INSERT(class_id) ON TABLE public.teacher_assignments TO app_api;


--
-- Name: COLUMN teacher_assignments.assigned_by; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(assigned_by) ON TABLE public.teacher_assignments TO app_internal;


--
-- Name: COLUMN teacher_assignments.assigned_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(assigned_at),INSERT(assigned_at) ON TABLE public.teacher_assignments TO app_internal;


--
-- Name: COLUMN teacher_assignments.updated_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(updated_at) ON TABLE public.teacher_assignments TO app_internal;


--
-- Name: COLUMN teacher_assignments.role_type; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(role_type),INSERT(role_type) ON TABLE public.teacher_assignments TO app_internal;
GRANT INSERT(role_type) ON TABLE public.teacher_assignments TO kidstech_app;
GRANT INSERT(role_type) ON TABLE public.teacher_assignments TO app_api;


--
-- Name: COLUMN teacher_assignments.subject_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(subject_id) ON TABLE public.teacher_assignments TO kidstech_app;
GRANT INSERT(subject_id) ON TABLE public.teacher_assignments TO app_api;


--
-- Name: COLUMN teacher_assignments.course_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(course_id) ON TABLE public.teacher_assignments TO kidstech_app;
GRANT INSERT(course_id) ON TABLE public.teacher_assignments TO app_api;


--
-- Name: COLUMN teacher_assignments.created_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(created_at) ON TABLE public.teacher_assignments TO app_internal;


--
-- Name: TABLE teacher_invitations; Type: ACL; Schema: public; Owner: postgres
--

GRANT DELETE ON TABLE public.teacher_invitations TO kidstech_platform;


--
-- Name: COLUMN teacher_invitations.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.teacher_invitations TO app_internal;
GRANT SELECT(id) ON TABLE public.teacher_invitations TO kidstech_platform;


--
-- Name: COLUMN teacher_invitations.email; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(email) ON TABLE public.teacher_invitations TO app_internal;
GRANT SELECT(email),INSERT(email) ON TABLE public.teacher_invitations TO kidstech_platform;


--
-- Name: COLUMN teacher_invitations.first_name; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(first_name) ON TABLE public.teacher_invitations TO app_internal;
GRANT SELECT(first_name),INSERT(first_name) ON TABLE public.teacher_invitations TO kidstech_platform;


--
-- Name: COLUMN teacher_invitations.last_name; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(last_name) ON TABLE public.teacher_invitations TO app_internal;
GRANT SELECT(last_name),INSERT(last_name) ON TABLE public.teacher_invitations TO kidstech_platform;


--
-- Name: COLUMN teacher_invitations.token_hash; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(token_hash) ON TABLE public.teacher_invitations TO app_internal;
GRANT SELECT(token_hash),INSERT(token_hash) ON TABLE public.teacher_invitations TO kidstech_platform;


--
-- Name: COLUMN teacher_invitations.expires_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(expires_at) ON TABLE public.teacher_invitations TO app_internal;
GRANT SELECT(expires_at),INSERT(expires_at) ON TABLE public.teacher_invitations TO kidstech_platform;


--
-- Name: COLUMN teacher_invitations.accepted_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(accepted_at),UPDATE(accepted_at) ON TABLE public.teacher_invitations TO app_internal;
GRANT SELECT(accepted_at),UPDATE(accepted_at) ON TABLE public.teacher_invitations TO kidstech_platform;


--
-- Name: COLUMN teacher_invitations.revoked_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(revoked_at) ON TABLE public.teacher_invitations TO app_internal;
GRANT SELECT(revoked_at),UPDATE(revoked_at) ON TABLE public.teacher_invitations TO kidstech_platform;


--
-- Name: COLUMN teacher_invitations.created_by; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(created_by) ON TABLE public.teacher_invitations TO kidstech_platform;


--
-- Name: COLUMN teacher_invitations.created_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(created_at) ON TABLE public.teacher_invitations TO kidstech_platform;


--
-- Name: TABLE teacher_sessions; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT,UPDATE ON TABLE public.teacher_sessions TO kidstech_app;


--
-- Name: COLUMN teacher_sessions.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id) ON TABLE public.teacher_sessions TO kidstech_app;
GRANT SELECT(id) ON TABLE public.teacher_sessions TO kidstech_platform;


--
-- Name: COLUMN teacher_sessions.teacher_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(teacher_id),INSERT(teacher_id) ON TABLE public.teacher_sessions TO kidstech_platform;


--
-- Name: COLUMN teacher_sessions.token_hash; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(token_hash) ON TABLE public.teacher_sessions TO kidstech_app;
GRANT SELECT(token_hash),INSERT(token_hash) ON TABLE public.teacher_sessions TO kidstech_platform;


--
-- Name: COLUMN teacher_sessions.expires_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(expires_at) ON TABLE public.teacher_sessions TO kidstech_app;
GRANT SELECT(expires_at),INSERT(expires_at) ON TABLE public.teacher_sessions TO kidstech_platform;


--
-- Name: COLUMN teacher_sessions.last_used_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT UPDATE(last_used_at) ON TABLE public.teacher_sessions TO kidstech_platform;


--
-- Name: COLUMN teacher_sessions.revoked_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(revoked_at) ON TABLE public.teacher_sessions TO kidstech_app;
GRANT SELECT(revoked_at),UPDATE(revoked_at) ON TABLE public.teacher_sessions TO kidstech_platform;


--
-- Name: TABLE teacher_subject_assignments; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.teacher_subject_assignments TO kidstech_app;


--
-- Name: TABLE timetable_entries; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.timetable_entries TO kidstech_app;


--
-- Name: TABLE user_access_permissions; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.user_access_permissions TO kidstech_app;


--
-- Name: COLUMN user_access_permissions.user_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(user_id) ON TABLE public.user_access_permissions TO app_internal;


--
-- Name: COLUMN user_access_permissions.role; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(role) ON TABLE public.user_access_permissions TO app_internal;


--
-- Name: COLUMN user_access_permissions.permissions; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(permissions) ON TABLE public.user_access_permissions TO app_internal;


--
-- Name: COLUMN user_access_permissions.granted_by; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(granted_by) ON TABLE public.user_access_permissions TO app_internal;


--
-- Name: TABLE user_permission_overrides; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.user_permission_overrides TO kidstech_app;
GRANT DELETE ON TABLE public.user_permission_overrides TO app_internal;


--
-- Name: COLUMN user_permission_overrides.user_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(user_id),INSERT(user_id) ON TABLE public.user_permission_overrides TO app_internal;


--
-- Name: COLUMN user_permission_overrides.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_id),INSERT(school_id) ON TABLE public.user_permission_overrides TO app_internal;


--
-- Name: COLUMN user_permission_overrides.permission_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(permission_id),INSERT(permission_id) ON TABLE public.user_permission_overrides TO app_internal;


--
-- Name: COLUMN user_permission_overrides.effect; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(effect),INSERT(effect) ON TABLE public.user_permission_overrides TO app_internal;


--
-- Name: COLUMN user_permission_overrides.reason; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(reason) ON TABLE public.user_permission_overrides TO app_internal;


--
-- Name: COLUMN user_permission_overrides.created_by; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(created_by) ON TABLE public.user_permission_overrides TO app_internal;


--
-- Name: TABLE user_profiles; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.user_profiles TO kidstech_app;


--
-- Name: TABLE users; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.users TO kidstech_app;
GRANT INSERT ON TABLE public.users TO app_internal;
GRANT INSERT ON TABLE public.users TO app_api;
GRANT INSERT ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(id),INSERT(id) ON TABLE public.users TO app_internal;
GRANT SELECT(id) ON TABLE public.users TO kidstech_app;
GRANT SELECT(id) ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.school_id; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(school_id),INSERT(school_id),UPDATE(school_id) ON TABLE public.users TO app_internal;
GRANT SELECT(school_id) ON TABLE public.users TO kidstech_app;
GRANT SELECT(school_id) ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.first_name; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(first_name),INSERT(first_name) ON TABLE public.users TO app_internal;
GRANT SELECT(first_name) ON TABLE public.users TO kidstech_app;
GRANT SELECT(first_name) ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.middle_name; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(middle_name),INSERT(middle_name) ON TABLE public.users TO app_internal;
GRANT SELECT(middle_name) ON TABLE public.users TO kidstech_app;


--
-- Name: COLUMN users.last_name; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(last_name),INSERT(last_name) ON TABLE public.users TO app_internal;
GRANT SELECT(last_name) ON TABLE public.users TO kidstech_app;
GRANT SELECT(last_name) ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.username; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(username),INSERT(username) ON TABLE public.users TO app_internal;
GRANT SELECT(username) ON TABLE public.users TO kidstech_app;
GRANT SELECT(username) ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.email; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(email),INSERT(email) ON TABLE public.users TO app_internal;
GRANT SELECT(email) ON TABLE public.users TO kidstech_app;
GRANT UPDATE(email) ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.password_hash; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(password_hash),INSERT(password_hash),UPDATE(password_hash) ON TABLE public.users TO app_internal;
GRANT UPDATE(password_hash) ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.google_sub; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(google_sub),INSERT(google_sub) ON TABLE public.users TO app_internal;
GRANT SELECT(google_sub) ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.role; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(role),INSERT(role) ON TABLE public.users TO app_internal;
GRANT SELECT(role) ON TABLE public.users TO kidstech_app;
GRANT SELECT(role) ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.status; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(status),INSERT(status) ON TABLE public.users TO app_internal;
GRANT SELECT(status),UPDATE(status) ON TABLE public.users TO kidstech_app;
GRANT UPDATE(status) ON TABLE public.users TO app_api;
GRANT SELECT(status) ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.must_change_password; Type: ACL; Schema: public; Owner: postgres
--

GRANT UPDATE(must_change_password) ON TABLE public.users TO app_internal;


--
-- Name: COLUMN users.password_changed_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT UPDATE(password_changed_at) ON TABLE public.users TO app_internal;


--
-- Name: COLUMN users.approved_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT UPDATE(approved_at) ON TABLE public.users TO kidstech_app;
GRANT UPDATE(approved_at) ON TABLE public.users TO app_api;


--
-- Name: COLUMN users.approved_by; Type: ACL; Schema: public; Owner: postgres
--

GRANT UPDATE(approved_by) ON TABLE public.users TO kidstech_app;
GRANT UPDATE(approved_by) ON TABLE public.users TO app_api;


--
-- Name: COLUMN users.rejection_reason; Type: ACL; Schema: public; Owner: postgres
--

GRANT UPDATE(rejection_reason) ON TABLE public.users TO kidstech_app;
GRANT UPDATE(rejection_reason) ON TABLE public.users TO app_api;


--
-- Name: COLUMN users.created_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(created_at) ON TABLE public.users TO app_internal;
GRANT SELECT(created_at) ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.updated_at; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(updated_at),UPDATE(updated_at) ON TABLE public.users TO app_internal;
GRANT UPDATE(updated_at) ON TABLE public.users TO kidstech_app;
GRANT UPDATE(updated_at) ON TABLE public.users TO app_api;
GRANT UPDATE(updated_at) ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.auth_method; Type: ACL; Schema: public; Owner: postgres
--

GRANT SELECT(auth_method) ON TABLE public.users TO app_internal;
GRANT SELECT(auth_method) ON TABLE public.users TO kidstech_platform;


--
-- Name: COLUMN users.full_name; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(full_name) ON TABLE public.users TO app_internal;


--
-- Name: COLUMN users.is_active; Type: ACL; Schema: public; Owner: postgres
--

GRANT INSERT(is_active) ON TABLE public.users TO app_internal;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: postgres
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT,USAGE ON SEQUENCES TO kidstech_app;


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: postgres
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT,INSERT,DELETE,UPDATE ON TABLES TO kidstech_app;


--
-- PostgreSQL database dump complete
--

\unrestrict UDd2hVghg9YXANSzTOuLMd6OhsDNKpE38sG8gcXUgB95vXxAqKNE0cjSzYkasDx

