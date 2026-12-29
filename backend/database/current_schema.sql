--
-- PostgreSQL database dump
--

\restrict rwBss5Knyw41WyjTGBzvHBFqUCZU3uBfrsH48yV6oVZh6jZq8dyWSc94m2NadGq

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
-- Name: app; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA "app";


--
-- Name: SCHEMA "app"; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA "app" IS 'KidsTech v2 security-definer helpers and session-context functions.';


--
-- Name: SCHEMA "public"; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA "public" IS 'standard public schema';


--
-- Name: citext; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS "citext" WITH SCHEMA "public";


--
-- Name: EXTENSION "citext"; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION "citext" IS 'data type for case-insensitive character strings';


--
-- Name: pgcrypto; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "public";


--
-- Name: EXTENSION "pgcrypto"; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION "pgcrypto" IS 'cryptographic functions';


--
-- Name: accept_teacher_invitation("uuid", character, "text", "text", "text"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."accept_teacher_invitation"("p_invitation_id" "uuid", "p_token_hash" character, "p_username" "text", "p_password_hash" "text", "p_google_sub" "text") RETURNS TABLE("id" "uuid", "first_name" "text", "last_name" "text", "email" "text", "username" "text")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: FUNCTION "accept_teacher_invitation"("p_invitation_id" "uuid", "p_token_hash" character, "p_username" "text", "p_password_hash" "text", "p_google_sub" "text"); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION "app"."accept_teacher_invitation"("p_invitation_id" "uuid", "p_token_hash" character, "p_username" "text", "p_password_hash" "text", "p_google_sub" "text") IS 'Atomically accepts a valid teacher invitation; uses qualified UPDATE predicates and explicit TEXT casts for its declared return columns.';


--
-- Name: assign_teacher("uuid", "uuid", "uuid", boolean); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."assign_teacher"("p_teacher_id" "uuid", "p_school_id" "uuid", "p_class_id" "uuid", "p_is_class_teacher" boolean) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: auth_session_exists(character); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."auth_session_exists"("p_token_hash" character) RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.auth_sessions AS session
    WHERE session.refresh_token_hash = p_token_hash
  )
$$;


--
-- Name: create_platform_catalogue_course("text", "text"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."create_platform_catalogue_course"("p_name" "text", "p_description" "text") RETURNS TABLE("id" "uuid", "name" "text", "course_code" "text", "description" "text")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: create_platform_school_class("uuid", "text"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."create_platform_school_class"("p_school_id" "uuid", "p_name" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: create_unassigned_teacher_membership("uuid", "uuid"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."create_unassigned_teacher_membership"("p_user_id" "uuid", "p_invitation_id" "uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: current_email(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."current_email"() RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
    AS $$
  SELECT account.email::TEXT
    FROM public.users AS account
   WHERE account.id = app.current_user_id()
   LIMIT 1
$$;


--
-- Name: current_role_key(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."current_role_key"() RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: FUNCTION "current_role_key"(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION "app"."current_role_key"() IS 'Returns the role key from the verified active school_memberships row for this transaction.';


--
-- Name: current_school_id(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."current_school_id"() RETURNS "uuid"
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'pg_catalog'
    AS $$
  SELECT NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID
$$;


--
-- Name: current_user_id(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."current_user_id"() RETURNS "uuid"
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'pg_catalog'
    AS $$
  SELECT NULLIF(current_setting('app.current_user_id', TRUE), '')::UUID
$$;


--
-- Name: find_student_login_account("uuid", "text"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."find_student_login_account"("p_school_id" "uuid", "p_username" "text") RETURNS TABLE("id" "uuid", "first_name" "text", "middle_name" "text", "last_name" "text", "username" "text", "email" "text", "password_hash" "text", "google_sub" "text", "auth_method" "text", "role" "text", "status" "text")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: get_platform_school_assignments("uuid"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."get_platform_school_assignments"("p_school_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: get_platform_school_classes("uuid"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."get_platform_school_classes"("p_school_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: get_platform_school_courses("uuid"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."get_platform_school_courses"("p_school_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: get_staff_login_account("uuid", "uuid", "text"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."get_staff_login_account"("p_user_id" "uuid", "p_school_id" "uuid", "p_role" "text") RETURNS TABLE("id" "uuid", "first_name" "text", "middle_name" "text", "last_name" "text", "username" "text", "email" "text", "password_hash" "text", "google_sub" "text", "auth_method" "text", "role" "text", "status" "text")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: get_unassigned_school_admin_login_account("uuid"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."get_unassigned_school_admin_login_account"("p_user_id" "uuid") RETURNS TABLE("id" "uuid", "first_name" "text", "middle_name" "text", "last_name" "text", "username" "text", "email" "text", "password_hash" "text", "google_sub" "text", "auth_method" "text", "role" "text", "status" "text")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: guard_conversation_participant_state(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."guard_conversation_participant_state"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'pg_catalog', 'app'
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


--
-- Name: has_current_permission("text"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."has_current_permission"("p_permission_key" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: has_platform_permission("text"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."has_platform_permission"("p_permission_key" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.users AS account
      JOIN public.school_memberships AS membership
        ON membership.user_id = account.id
      JOIN public.roles AS role
        ON role.id = membership.role_id
      JOIN public.user_permission_overrides AS permission_override
        ON permission_override.user_id = account.id
       AND permission_override.school_id IS NULL
       AND permission_override.effect = 'allow'
      JOIN public.permissions AS permission
        ON permission.id = permission_override.permission_id
       AND permission.key = p_permission_key
     WHERE account.id = app.current_user_id()
       AND account.role = 'platform_admin'
       AND account.status = 'active'
       AND membership.school_id IS NULL
       AND membership.status = 'active'
       AND role.key = 'platform_admin'
  )
$$;


--
-- Name: has_platform_school_permission("uuid", "text"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."has_platform_school_permission"("p_school_id" "uuid", "p_permission_key" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.users AS account
      JOIN public.school_memberships AS membership
        ON membership.user_id = account.id
      JOIN public.roles AS role
        ON role.id = membership.role_id
      JOIN public.user_permission_overrides AS permission_override
        ON permission_override.user_id = account.id
       AND permission_override.school_id = p_school_id
       AND permission_override.effect = 'allow'
      JOIN public.permissions AS permission
        ON permission.id = permission_override.permission_id
       AND permission.key = p_permission_key
      JOIN public.schools AS school
        ON school.id = p_school_id
       AND school.status = 'active'
     WHERE account.id = app.current_user_id()
       AND account.role = 'platform_admin'
       AND account.status = 'active'
       AND membership.school_id IS NULL
       AND membership.status = 'active'
       AND role.key = 'platform_admin'
  )
$$;


--
-- Name: is_active_school_participant("uuid", "uuid", "text"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."is_active_school_participant"("p_school_id" "uuid", "p_participant_id" "uuid", "p_participant_type" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: is_current_conversation_creator("uuid", "uuid"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."is_current_conversation_creator"("p_conversation_id" "uuid", "p_school_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: is_current_conversation_participant("uuid", "uuid"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."is_current_conversation_participant"("p_conversation_id" "uuid", "p_school_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: is_enrolled("uuid"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."is_enrolled"("p_class_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: FUNCTION "is_enrolled"("p_class_id" "uuid"); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION "app"."is_enrolled"("p_class_id" "uuid") IS 'Checks active student enrolment in the current school context.';


--
-- Name: is_member_of("uuid"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."is_member_of"("p_school_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: FUNCTION "is_member_of"("p_school_id" "uuid"); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION "app"."is_member_of"("p_school_id" "uuid") IS 'Checks active membership using canonical database identity; NULL matches a global membership.';


--
-- Name: is_registration_membership_valid("uuid", "uuid", "uuid", "text"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."is_registration_membership_valid"("p_user_id" "uuid", "p_school_id" "uuid", "p_role_id" "uuid", "p_membership_status" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: prevent_session_unrevocation(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."prevent_session_unrevocation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'pg_catalog'
    AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'A revoked session cannot be reactivated.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: reset_school_admin_password("uuid", "uuid", "text", "text"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."reset_school_admin_password"("p_user_id" "uuid", "p_school_id" "uuid", "p_email" "text", "p_password_hash" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: reset_student_password("uuid", "text", character, "text"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."reset_student_password"("p_school_id" "uuid", "p_username" "text", "p_code_hash" character, "p_password_hash" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: resolve_auth_session(character); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."resolve_auth_session"("p_token_hash" character) RETURNS TABLE("session_id" "uuid", "user_id" "uuid", "membership_id" "uuid", "expires_at" timestamp with time zone, "revoked_at" timestamp with time zone)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: resolve_legacy_school_user_session("text"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."resolve_legacy_school_user_session"("p_token_hash" "text") RETURNS TABLE("session_id" "uuid", "school_id" "uuid", "user_id" "uuid", "first_name" "text", "middle_name" "text", "last_name" "text", "role" "text", "username" "text", "email" "text")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: FUNCTION "resolve_legacy_school_user_session"("p_token_hash" "text"); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION "app"."resolve_legacy_school_user_session"("p_token_hash" "text") IS 'Resolves only active legacy school-user sessions by opaque token hash for the school application role.';


--
-- Name: set_platform_school_course_assignment("uuid", "uuid", "uuid", boolean); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."set_platform_school_course_assignment"("p_school_id" "uuid", "p_course_id" "uuid", "p_class_id" "uuid", "p_assigned" boolean) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: sync_legacy_user_permissions(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."sync_legacy_user_permissions"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: sync_platform_admin_identity("uuid"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."sync_platform_admin_identity"("p_admin_id" "uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: sync_school_admin_membership("uuid", "uuid"); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION "app"."sync_school_admin_membership"("p_user_id" "uuid", "p_school_id" "uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: enforce_assignment_grade_maximum(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."enforce_assignment_grade_maximum"() RETURNS "trigger"
    LANGUAGE "plpgsql"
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


--
-- Name: enforce_awarded_exam_marks_maximum(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."enforce_awarded_exam_marks_maximum"() RETURNS "trigger"
    LANGUAGE "plpgsql"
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


--
-- Name: enforce_class_subject_course(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."enforce_class_subject_course"() RETURNS "trigger"
    LANGUAGE "plpgsql"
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


--
-- Name: find_school_admin_login_account("text"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."find_school_admin_login_account"("p_identity" "text") RETURNS TABLE("user_id" "uuid", "school_id" "uuid", "account_role" "text")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    SET "row_security" TO 'off'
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


--
-- Name: FUNCTION "find_school_admin_login_account"("p_identity" "text"); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION "public"."find_school_admin_login_account"("p_identity" "text") IS 'Returns matching active-school administrator account identifiers for username/password sign-in; account details remain protected by school RLS.';


--
-- Name: find_school_user_session("text"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."find_school_user_session"("p_token_hash" "text") RETURNS TABLE("session_id" "uuid", "school_id" "uuid", "user_id" "uuid", "first_name" "text", "middle_name" "text", "last_name" "text", "role" "text", "username" "text", "email" "text")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    SET "row_security" TO 'off'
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


--
-- Name: find_staff_login_account("text", "text"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."find_staff_login_account"("p_email" "text", "p_role" "text") RETURNS TABLE("user_id" "uuid", "school_id" "uuid", "account_role" "text")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    SET "row_security" TO 'off'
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


--
-- Name: FUNCTION "find_staff_login_account"("p_email" "text", "p_role" "text"); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION "public"."find_staff_login_account"("p_email" "text", "p_role" "text") IS 'Returns matching active-school staff account identifiers for email-based Google sign-in; account details remain protected by school RLS.';


--
-- Name: find_teacher_login_account("text"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."find_teacher_login_account"("p_email" "text") RETURNS TABLE("id" "uuid", "first_name" "text", "last_name" "text", "email" "text", "google_sub" "text", "school_id" "uuid", "username" "text", "status" "text")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    SET "row_security" TO 'off'
    AS $$
  SELECT id, first_name::TEXT, last_name::TEXT, email::TEXT,
         google_sub::TEXT, school_id, username::TEXT, status::TEXT
  FROM public.users
  WHERE role = 'teacher' AND LOWER(email) = LOWER(BTRIM(p_email))
  LIMIT 1
$$;


--
-- Name: find_teacher_password_login_account("text"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."find_teacher_password_login_account"("p_email" "text") RETURNS TABLE("id" "uuid", "first_name" "text", "last_name" "text", "email" "text", "password_hash" "text", "school_id" "uuid", "status" "text")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    SET "row_security" TO 'off'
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


--
-- Name: find_teacher_session("text"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."find_teacher_session"("p_token_hash" "text") RETURNS TABLE("session_id" "uuid", "teacher_id" "uuid", "first_name" "text", "last_name" "text", "email" "text", "school_id" "uuid", "is_class_teacher" boolean, "class_id" "uuid")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    SET "row_security" TO 'off'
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


--
-- Name: get_platform_dashboard_statistics(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."get_platform_dashboard_statistics"() RETURNS TABLE("total_schools" integer, "active_schools" integer, "total_students" integer, "total_teachers" integer)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    SET "row_security" TO 'off'
    AS $$
  SELECT
    (SELECT COUNT(*)::INTEGER FROM public.schools),
    (SELECT COUNT(*)::INTEGER FROM public.schools WHERE status = 'active'),
    (SELECT COUNT(*)::INTEGER FROM public.users WHERE role = 'student'),
    (SELECT COUNT(*)::INTEGER FROM public.users WHERE role = 'teacher')
$$;


--
-- Name: normalize_school_admin_identity("text"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."normalize_school_admin_identity"("value" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT LOWER(REGEXP_REPLACE(NORMALIZE(COALESCE(value, ''), NFKD), '[^[:alnum:]]', '', 'g'));
$$;


--
-- Name: platform_assign_school_admin("uuid", "uuid", "jsonb"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."platform_assign_school_admin"("p_application_id" "uuid", "p_school_id" "uuid", "p_permissions" "jsonb") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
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


--
-- Name: platform_assign_teacher("uuid", "uuid", "uuid", boolean, "uuid"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."platform_assign_teacher"("p_teacher_id" "uuid", "p_school_id" "uuid", "p_class_id" "uuid", "p_is_class_teacher" boolean, "p_admin_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    SET "row_security" TO 'off'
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


--
-- Name: platform_list_access_control_users("text", "uuid"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."platform_list_access_control_users"("p_role" "text", "p_admin_id" "uuid") RETURNS TABLE("id" "uuid", "firstName" "text", "lastName" "text", "username" "text", "email" "text", "role" "text", "permissions" "jsonb")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    SET "row_security" TO 'off'
    AS $$
BEGIN
  IF p_role NOT IN ('school_admin', 'teacher', 'student') THEN
    RAISE EXCEPTION 'Invalid account role' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.platform_admins AS platform_admin
    WHERE platform_admin.id = p_admin_id
      AND platform_admin.is_super_admin = TRUE
      AND platform_admin.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Super Admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT account.id,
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
    ORDER BY account.first_name, account.last_name, account.username
    LIMIT 500;
END
$$;


--
-- Name: platform_list_teachers(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."platform_list_teachers"() RETURNS TABLE("id" "uuid", "first_name" "text", "last_name" "text", "email" "text", "school_id" "uuid", "school_name" "text", "is_class_teacher" boolean, "class_id" "uuid", "class_name" "text", "created_at" timestamp with time zone)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    SET "row_security" TO 'off'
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


--
-- Name: platform_set_access_control_permissions("uuid", "text", "jsonb", "uuid"); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."platform_set_access_control_permissions"("p_user_id" "uuid", "p_role" "text", "p_permissions" "jsonb", "p_admin_id" "uuid") RETURNS TABLE("school_id" "uuid")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    SET "row_security" TO 'off'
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


--
-- Name: prevent_assignment_maximum_reduction(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."prevent_assignment_maximum_reduction"() RETURNS "trigger"
    LANGUAGE "plpgsql"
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


--
-- Name: prevent_published_exam_question_mutation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."prevent_published_exam_question_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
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


--
-- Name: prevent_published_exam_reset(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."prevent_published_exam_reset"() RETURNS "trigger"
    LANGUAGE "plpgsql"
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


--
-- Name: prevent_published_question_mutation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."prevent_published_question_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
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


--
-- Name: validate_student_answer_options(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."validate_student_answer_options"() RETURNS "trigger"
    LANGUAGE "plpgsql"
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


SET default_tablespace = '';

SET default_table_access_method = "heap";

--
-- Name: academic_years; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."academic_years" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "name" character varying(100) NOT NULL,
    "start_date" "date" NOT NULL,
    "end_date" "date" NOT NULL,
    "is_current" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "academic_years_date_order" CHECK (("end_date" >= "start_date"))
);

ALTER TABLE ONLY "public"."academic_years" FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE "academic_years"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE "public"."academic_years" IS 'School-owned academic periods. Legacy classes are linked in the academic delivery stage after year assignment is defined.';


--
-- Name: admin_login_usernames; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."admin_login_usernames" (
    "username" character varying(64) NOT NULL,
    "account_type" character varying(32) NOT NULL,
    "platform_admin_id" "uuid",
    CONSTRAINT "admin_login_usernames_platform_admin_consistency" CHECK ((((("account_type")::"text" = 'platform_admin'::"text") AND ("platform_admin_id" IS NOT NULL)) OR ((("account_type")::"text" <> 'platform_admin'::"text") AND ("platform_admin_id" IS NULL))))
);


--
-- Name: assignment_grades; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."assignment_grades" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "submission_id" "uuid" NOT NULL,
    "graded_by" "uuid" NOT NULL,
    "score" numeric(8,2) NOT NULL,
    "grade" character varying(20),
    "feedback" "text" DEFAULT ''::"text" NOT NULL,
    "graded_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "assignment_grades_score_check" CHECK (("score" >= (0)::numeric))
);

ALTER TABLE ONLY "public"."assignment_grades" FORCE ROW LEVEL SECURITY;


--
-- Name: assignment_submissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."assignment_submissions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "assignment_id" "uuid" NOT NULL,
    "student_id" "uuid" NOT NULL,
    "submission_text" "text",
    "file_asset_id" "uuid",
    "status" character varying(20) DEFAULT 'submitted'::character varying NOT NULL,
    "submitted_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "assignment_submissions_status_check" CHECK ((("status")::"text" = ANY ((ARRAY['draft'::character varying, 'submitted'::character varying, 'late'::character varying, 'returned'::character varying, 'graded'::character varying])::"text"[])))
);

ALTER TABLE ONLY "public"."assignment_submissions" FORCE ROW LEVEL SECURITY;


--
-- Name: assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."assignments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "class_id" "uuid" NOT NULL,
    "subject_id" "uuid" NOT NULL,
    "title" character varying(200) NOT NULL,
    "instructions" "text" DEFAULT ''::"text" NOT NULL,
    "due_at" timestamp with time zone,
    "total_marks" numeric(8,2) DEFAULT 100 NOT NULL,
    "status" character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "assignments_status_check" CHECK ((("status")::"text" = ANY ((ARRAY['draft'::character varying, 'published'::character varying, 'closed'::character varying, 'archived'::character varying])::"text"[]))),
    CONSTRAINT "assignments_total_marks_check" CHECK (("total_marks" > (0)::numeric))
);

ALTER TABLE ONLY "public"."assignments" FORCE ROW LEVEL SECURITY;


--
-- Name: audit_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."audit_logs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid",
    "actor_user_id" "uuid",
    "actor_type" character varying(24) NOT NULL,
    "action" character varying(120) NOT NULL,
    "resource_type" character varying(80) NOT NULL,
    "resource_id" "uuid",
    "before_data" "jsonb",
    "after_data" "jsonb",
    "ip_address" "inet",
    "user_agent" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "audit_logs_actor_type_check" CHECK ((("actor_type")::"text" = ANY ((ARRAY['student'::character varying, 'teacher'::character varying, 'school_admin'::character varying, 'platform_admin'::character varying, 'system'::character varying])::"text"[])))
);

ALTER TABLE ONLY "public"."audit_logs" FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE "audit_logs"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE "public"."audit_logs" IS 'Append-oriented audit trail. Platform-wide rows use NULL school_id; school events carry their tenant key.';


--
-- Name: auth_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."auth_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "membership_id" "uuid" NOT NULL,
    "refresh_token_hash" character(64) NOT NULL,
    "user_agent" "text",
    "expires_at" timestamp with time zone NOT NULL,
    "revoked_at" timestamp with time zone,
    "last_used_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE ONLY "public"."auth_sessions" FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE "auth_sessions"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE "public"."auth_sessions" IS 'Canonical bearer-session store. Legacy session tables remain during authentication transition.';


--
-- Name: class_courses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."class_courses" (
    "school_id" "uuid" NOT NULL,
    "class_id" "uuid" NOT NULL,
    "course_id" "uuid" NOT NULL,
    "assigned_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "status" character varying(20) DEFAULT 'active'::character varying NOT NULL,
    CONSTRAINT "class_courses_status_check" CHECK ((("status")::"text" = ANY ((ARRAY['active'::character varying, 'inactive'::character varying, 'archived'::character varying])::"text"[])))
);

ALTER TABLE ONLY "public"."class_courses" FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE "class_courses"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE "public"."class_courses" IS 'Tenant-scoped bridge connecting school classes to globally defined courses.';


--
-- Name: class_teacher_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."class_teacher_assignments" (
    "school_id" "uuid" NOT NULL,
    "class_id" "uuid" NOT NULL,
    "teacher_id" "uuid" NOT NULL,
    "assigned_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: classes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."classes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "name" character varying(100) NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "academic_year_id" "uuid"
);

ALTER TABLE ONLY "public"."classes" FORCE ROW LEVEL SECURITY;


--
-- Name: conversation_participants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."conversation_participants" (
    "conversation_id" "uuid" NOT NULL,
    "school_id" "uuid" NOT NULL,
    "participant_type" character varying(20) NOT NULL,
    "participant_id" "uuid" NOT NULL,
    "school_user_id" "uuid",
    "platform_admin_id" "uuid",
    "joined_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_read_at" timestamp with time zone,
    "archived_at" timestamp with time zone,
    "starred_at" timestamp with time zone,
    CONSTRAINT "conversation_participants_check" CHECK ((((("participant_type")::"text" = 'platform_admin'::"text") AND ("platform_admin_id" = "participant_id") AND ("school_user_id" IS NULL)) OR ((("participant_type")::"text" <> 'platform_admin'::"text") AND ("school_user_id" = "participant_id") AND ("platform_admin_id" IS NULL)))),
    CONSTRAINT "conversation_participants_participant_type_check" CHECK ((("participant_type")::"text" = ANY (ARRAY[('student'::character varying)::"text", ('teacher'::character varying)::"text", ('school_admin'::character varying)::"text", ('platform_admin'::character varying)::"text"])))
);

ALTER TABLE ONLY "public"."conversation_participants" FORCE ROW LEVEL SECURITY;


--
-- Name: conversations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."conversations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "conversation_type" character varying(12) DEFAULT 'direct'::character varying NOT NULL,
    "title" character varying(160),
    "created_by_type" character varying(20) NOT NULL,
    "created_by_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "conversations_check" CHECK ((((("conversation_type")::"text" = 'direct'::"text") AND ("title" IS NULL)) OR (("conversation_type")::"text" = 'group'::"text"))),
    CONSTRAINT "conversations_conversation_type_check" CHECK ((("conversation_type")::"text" = ANY (ARRAY[('direct'::character varying)::"text", ('group'::character varying)::"text"]))),
    CONSTRAINT "conversations_created_by_type_check" CHECK ((("created_by_type")::"text" = ANY (ARRAY[('student'::character varying)::"text", ('teacher'::character varying)::"text", ('school_admin'::character varying)::"text", ('platform_admin'::character varying)::"text"])))
);

ALTER TABLE ONLY "public"."conversations" FORCE ROW LEVEL SECURITY;


--
-- Name: courses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."courses" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" character varying(120) NOT NULL,
    "description" character varying(500) DEFAULT ''::character varying NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "course_code" character varying(24) DEFAULT ('KT-'::"text" || "upper"(SUBSTRING("md5"((("random"())::"text" || ("clock_timestamp"())::"text")) FROM 1 FOR 10))) NOT NULL,
    "code" character varying(40) DEFAULT ('COURSE-'::"text" || "upper"("replace"(("gen_random_uuid"())::"text", '-'::"text", ''::"text"))) NOT NULL,
    "status" character varying(20) DEFAULT 'active'::character varying NOT NULL,
    CONSTRAINT "courses_status_check" CHECK ((("status")::"text" = ANY ((ARRAY['active'::character varying, 'inactive'::character varying, 'archived'::character varying])::"text"[])))
);


--
-- Name: TABLE "courses"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE "public"."courses" IS 'Global course catalogue. Schools associate courses with classes through class_courses.';


--
-- Name: COLUMN "courses"."course_code"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN "public"."courses"."course_code" IS 'School-scoped course reference; informational only and never used for student registration or self-enrolment.';


--
-- Name: COLUMN "courses"."code"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN "public"."courses"."code" IS 'Stable global catalogue identifier. Legacy school-scoped course_code remains during transition.';


--
-- Name: exam_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."exam_attempts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "examination_id" "uuid" NOT NULL,
    "student_id" "uuid" NOT NULL,
    "attempt_number" integer DEFAULT 1 NOT NULL,
    "status" character varying(20) DEFAULT 'in_progress'::character varying NOT NULL,
    "started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "submitted_at" timestamp with time zone,
    "score" numeric(10,2),
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "exam_attempts_attempt_number_check" CHECK (("attempt_number" > 0)),
    CONSTRAINT "exam_attempts_status_check" CHECK ((("status")::"text" = ANY ((ARRAY['in_progress'::character varying, 'submitted'::character varying, 'auto_submitted'::character varying, 'graded'::character varying, 'voided'::character varying])::"text"[])))
);

ALTER TABLE ONLY "public"."exam_attempts" FORCE ROW LEVEL SECURITY;


--
-- Name: exam_questions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."exam_questions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "examination_id" "uuid" NOT NULL,
    "question_id" "uuid" NOT NULL,
    "sort_order" integer NOT NULL,
    "marks" numeric(8,2) NOT NULL,
    "snapshot" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "exam_questions_marks_check" CHECK (("marks" > (0)::numeric))
);

ALTER TABLE ONLY "public"."exam_questions" FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN "exam_questions"."snapshot"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN "public"."exam_questions"."snapshot" IS 'Immutable published question, option and mark snapshot. Examination delivery must read this snapshot rather than mutable question-bank records.';


--
-- Name: examinations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."examinations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "class_id" "uuid" NOT NULL,
    "subject_id" "uuid" NOT NULL,
    "title" character varying(200) NOT NULL,
    "instructions" "text" DEFAULT ''::"text" NOT NULL,
    "duration_minutes" integer NOT NULL,
    "starts_at" timestamp with time zone,
    "ends_at" timestamp with time zone,
    "status" character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    "published_at" timestamp with time zone,
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "examinations_check" CHECK ((("ends_at" IS NULL) OR ("starts_at" IS NULL) OR ("ends_at" > "starts_at"))),
    CONSTRAINT "examinations_duration_minutes_check" CHECK (("duration_minutes" > 0)),
    CONSTRAINT "examinations_status_check" CHECK ((("status")::"text" = ANY ((ARRAY['draft'::character varying, 'published'::character varying, 'in_progress'::character varying, 'closed'::character varying, 'archived'::character varying])::"text"[])))
);

ALTER TABLE ONLY "public"."examinations" FORCE ROW LEVEL SECURITY;


--
-- Name: file_assets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."file_assets" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "uploaded_by" "uuid" NOT NULL,
    "storage_key" "text" NOT NULL,
    "original_name" character varying(255) NOT NULL,
    "mime_type" character varying(160) NOT NULL,
    "byte_size" bigint NOT NULL,
    "checksum_sha256" character(64),
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "file_assets_byte_size_check" CHECK (("byte_size" >= 0))
);

ALTER TABLE ONLY "public"."file_assets" FORCE ROW LEVEL SECURITY;


--
-- Name: learning_materials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."learning_materials" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "subject_id" "uuid" NOT NULL,
    "class_id" "uuid" NOT NULL,
    "title" character varying(200) NOT NULL,
    "description" "text" DEFAULT ''::"text" NOT NULL,
    "file_asset_id" "uuid",
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE ONLY "public"."learning_materials" FORCE ROW LEVEL SECURITY;


--
-- Name: messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."messages" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "conversation_id" "uuid" NOT NULL,
    "school_id" "uuid" NOT NULL,
    "sender_type" character varying(20) NOT NULL,
    "sender_id" "uuid" NOT NULL,
    "body" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "edited_at" timestamp with time zone,
    "deleted_at" timestamp with time zone,
    CONSTRAINT "messages_body_check" CHECK ((("length"("body") >= 1) AND ("length"("body") <= 10000) AND ("length"("btrim"("body")) > 0))),
    CONSTRAINT "messages_sender_type_check" CHECK ((("sender_type")::"text" = ANY (ARRAY[('student'::character varying)::"text", ('teacher'::character varying)::"text", ('school_admin'::character varying)::"text", ('platform_admin'::character varying)::"text"])))
);

ALTER TABLE ONLY "public"."messages" FORCE ROW LEVEL SECURITY;


--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."notifications" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "notification_type" character varying(60) NOT NULL,
    "title" character varying(180) NOT NULL,
    "body" "text" DEFAULT ''::"text" NOT NULL,
    "payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "read_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE ONLY "public"."notifications" FORCE ROW LEVEL SECURITY;


--
-- Name: permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."permissions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "key" "text" NOT NULL,
    "module" "text" NOT NULL,
    "action" "text" NOT NULL,
    "description" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "permissions_key_format" CHECK (("key" ~ '^[a-z][a-z0-9_.-]*$'::"text"))
);


--
-- Name: platform_admin_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."platform_admin_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "platform_admin_id" "uuid" NOT NULL,
    "token_hash" character(64) NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "last_used_at" timestamp with time zone,
    "revoked_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: platform_admins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."platform_admins" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "username" character varying(64) NOT NULL,
    "email" character varying(254),
    "password_hash" "text" NOT NULL,
    "google_sub" character varying(255),
    "status" character varying(20) DEFAULT 'active'::character varying NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "is_super_admin" boolean DEFAULT false NOT NULL,
    CONSTRAINT "platform_admins_status_check" CHECK ((("status")::"text" = ANY (ARRAY[('active'::character varying)::"text", ('suspended'::character varying)::"text", ('deactivated'::character varying)::"text"])))
);


--
-- Name: platform_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."platform_settings" (
    "key" character varying(120) NOT NULL,
    "value" "jsonb" NOT NULL,
    "updated_by" "uuid",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: TABLE "platform_settings"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE "public"."platform_settings" IS 'Global platform configuration. Access is restricted to authorized platform operations.';


--
-- Name: question_banks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."question_banks" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "subject_id" "uuid" NOT NULL,
    "name" character varying(160) NOT NULL,
    "description" "text" DEFAULT ''::"text" NOT NULL,
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE ONLY "public"."question_banks" FORCE ROW LEVEL SECURITY;


--
-- Name: question_options; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."question_options" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "question_id" "uuid" NOT NULL,
    "option_key" character varying(12) NOT NULL,
    "option_text" "text" NOT NULL,
    "is_correct" boolean DEFAULT false NOT NULL,
    "sort_order" integer DEFAULT 0 NOT NULL
);

ALTER TABLE ONLY "public"."question_options" FORCE ROW LEVEL SECURITY;


--
-- Name: questions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."questions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "question_bank_id" "uuid" NOT NULL,
    "question_type" character varying(24) DEFAULT 'multiple_choice'::character varying NOT NULL,
    "prompt" "text" NOT NULL,
    "explanation" "text" DEFAULT ''::"text" NOT NULL,
    "default_marks" numeric(8,2) DEFAULT 1 NOT NULL,
    "difficulty" character varying(16) DEFAULT 'medium'::character varying NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "questions_default_marks_check" CHECK (("default_marks" > (0)::numeric)),
    CONSTRAINT "questions_difficulty_check" CHECK ((("difficulty")::"text" = ANY ((ARRAY['easy'::character varying, 'medium'::character varying, 'hard'::character varying])::"text"[]))),
    CONSTRAINT "questions_question_type_check" CHECK ((("question_type")::"text" = ANY ((ARRAY['multiple_choice'::character varying, 'multiple_select'::character varying, 'true_false'::character varying, 'short_answer'::character varying, 'essay'::character varying])::"text"[])))
);

ALTER TABLE ONLY "public"."questions" FORCE ROW LEVEL SECURITY;


--
-- Name: report_card_subjects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."report_card_subjects" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "report_card_id" "uuid" NOT NULL,
    "subject_id" "uuid" NOT NULL,
    "ca_score" numeric(8,2) DEFAULT 0 NOT NULL,
    "exam_score" numeric(8,2) DEFAULT 0 NOT NULL,
    "maximum_score" numeric(8,2) DEFAULT 100 NOT NULL,
    "total_score" numeric(8,2) DEFAULT 0 NOT NULL,
    "grade" character varying(20),
    "teacher_comment" "text" DEFAULT ''::"text" NOT NULL,
    CONSTRAINT "report_card_subjects_ca_score_check" CHECK (("ca_score" >= (0)::numeric)),
    CONSTRAINT "report_card_subjects_check" CHECK ((("ca_score" + "exam_score") <= "maximum_score")),
    CONSTRAINT "report_card_subjects_check1" CHECK (("total_score" = ("ca_score" + "exam_score"))),
    CONSTRAINT "report_card_subjects_exam_score_check" CHECK (("exam_score" >= (0)::numeric)),
    CONSTRAINT "report_card_subjects_maximum_score_check" CHECK (("maximum_score" > (0)::numeric)),
    CONSTRAINT "report_card_subjects_total_score_check" CHECK (("total_score" >= (0)::numeric))
);

ALTER TABLE ONLY "public"."report_card_subjects" FORCE ROW LEVEL SECURITY;


--
-- Name: report_cards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."report_cards" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "student_id" "uuid" NOT NULL,
    "academic_year_id" "uuid" NOT NULL,
    "term" character varying(40) NOT NULL,
    "status" character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    "total_score" numeric(12,2) DEFAULT 0 NOT NULL,
    "average_score" numeric(8,2) DEFAULT 0 NOT NULL,
    "class_position" integer,
    "teacher_comment" "text" DEFAULT ''::"text" NOT NULL,
    "principal_comment" "text" DEFAULT ''::"text" NOT NULL,
    "prepared_by" "uuid" NOT NULL,
    "published_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "report_cards_average_score_check" CHECK ((("average_score" >= (0)::numeric) AND ("average_score" <= (100)::numeric))),
    CONSTRAINT "report_cards_class_position_check" CHECK ((("class_position" IS NULL) OR ("class_position" > 0))),
    CONSTRAINT "report_cards_status_check" CHECK ((("status")::"text" = ANY ((ARRAY['draft'::character varying, 'published'::character varying, 'withdrawn'::character varying])::"text"[]))),
    CONSTRAINT "report_cards_total_score_check" CHECK (("total_score" >= (0)::numeric))
);

ALTER TABLE ONLY "public"."report_cards" FORCE ROW LEVEL SECURITY;


--
-- Name: result_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."result_records" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "student_id" "uuid" NOT NULL,
    "examination_id" "uuid",
    "assignment_id" "uuid",
    "result_type" character varying(20) NOT NULL,
    "title" character varying(200) NOT NULL,
    "score" numeric(10,2) NOT NULL,
    "maximum_score" numeric(10,2) NOT NULL,
    "grade" character varying(20),
    "remarks" "text" DEFAULT ''::"text" NOT NULL,
    "recorded_by" "uuid" NOT NULL,
    "recorded_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "result_records_check" CHECK (("score" <= "maximum_score")),
    CONSTRAINT "result_records_check1" CHECK ((((("result_type")::"text" = 'examination'::"text") AND ("examination_id" IS NOT NULL) AND ("assignment_id" IS NULL)) OR ((("result_type")::"text" = 'assignment'::"text") AND ("assignment_id" IS NOT NULL) AND ("examination_id" IS NULL)) OR ((("result_type")::"text" = ANY ((ARRAY['continuous_assessment'::character varying, 'other'::character varying])::"text"[])) AND ("examination_id" IS NULL) AND ("assignment_id" IS NULL)))),
    CONSTRAINT "result_records_maximum_score_check" CHECK (("maximum_score" > (0)::numeric)),
    CONSTRAINT "result_records_result_type_check" CHECK ((("result_type")::"text" = ANY ((ARRAY['examination'::character varying, 'assignment'::character varying, 'continuous_assessment'::character varying, 'other'::character varying])::"text"[]))),
    CONSTRAINT "result_records_score_check" CHECK (("score" >= (0)::numeric))
);

ALTER TABLE ONLY "public"."result_records" FORCE ROW LEVEL SECURITY;


--
-- Name: role_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."role_permissions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "role_id" "uuid" NOT NULL,
    "permission_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."roles" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid",
    "key" "text" NOT NULL,
    "name" "text" NOT NULL,
    "scope" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "roles_scope_check" CHECK (("scope" = ANY (ARRAY['platform'::"text", 'school'::"text"]))),
    CONSTRAINT "roles_scope_school_consistency" CHECK (((("scope" = 'platform'::"text") AND ("school_id" IS NULL)) OR (("scope" = 'school'::"text") AND ("school_id" IS NOT NULL))))
);

ALTER TABLE ONLY "public"."roles" FORCE ROW LEVEL SECURITY;


--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."schema_migrations" (
    "filename" "text" NOT NULL,
    "applied_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: school_admin_applications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."school_admin_applications" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "country" character varying(80) NOT NULL,
    "state" character varying(80) NOT NULL,
    "city" character varying(80) NOT NULL,
    "address" character varying(200) DEFAULT ''::character varying NOT NULL,
    "postal_code" character varying(10) DEFAULT ''::character varying NOT NULL,
    "website" character varying(255),
    "first_name" character varying(80) NOT NULL,
    "middle_name" character varying(80) DEFAULT ''::character varying NOT NULL,
    "last_name" character varying(80) NOT NULL,
    "gender" character varying(32) NOT NULL,
    "job_title" character varying(100) NOT NULL,
    "mobile_number" character varying(32) NOT NULL,
    "alternate_mobile_number" character varying(32) DEFAULT ''::character varying NOT NULL,
    "google_email" character varying(254),
    "google_sub" character varying(255),
    "school_phone" character varying(32),
    "school_email" character varying(254),
    "status" character varying(24) DEFAULT 'pending_approval'::character varying NOT NULL,
    "assigned_school_id" "uuid",
    "permissions" "jsonb",
    "rejection_reason" character varying(500),
    "submitted_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "reviewed_at" timestamp with time zone,
    "terms_version" character varying(32),
    "privacy_version" character varying(32),
    "acceptable_use_version" character varying(32),
    "policies_accepted_at" timestamp with time zone,
    "auth_method" character varying(16) DEFAULT 'google'::character varying NOT NULL,
    "username" character varying(64),
    "password_hash" "text",
    "school_name" character varying(160),
    "contact_email" character varying(254),
    CONSTRAINT "school_admin_application_assignment_check" CHECK ((((("status")::"text" = 'approved'::"text") AND ((("assigned_school_id" IS NULL) AND ("permissions" IS NULL)) OR (("assigned_school_id" IS NOT NULL) AND ("permissions" IS NOT NULL)))) OR ((("status")::"text" <> 'approved'::"text") AND ("assigned_school_id" IS NULL) AND ("permissions" IS NULL)))),
    CONSTRAINT "school_admin_application_auth_method_check" CHECK ((((("auth_method")::"text" = 'google'::"text") AND ("google_email" IS NOT NULL) AND ("google_sub" IS NOT NULL) AND ("username" IS NULL) AND ("password_hash" IS NULL)) OR ((("auth_method")::"text" = 'kids_tech'::"text") AND ("google_email" IS NULL) AND ("google_sub" IS NULL) AND ("username" IS NOT NULL) AND ("password_hash" IS NOT NULL)))),
    CONSTRAINT "school_admin_applications_gender_check" CHECK ((("gender")::"text" = ANY (ARRAY[('Male'::character varying)::"text", ('Female'::character varying)::"text", ('Other'::character varying)::"text"]))),
    CONSTRAINT "school_admin_applications_policy_acceptance_check" CHECK (((("terms_version" IS NULL) AND ("privacy_version" IS NULL) AND ("acceptable_use_version" IS NULL) AND ("policies_accepted_at" IS NULL)) OR (("terms_version" IS NOT NULL) AND ("privacy_version" IS NOT NULL) AND ("acceptable_use_version" IS NOT NULL) AND ("policies_accepted_at" IS NOT NULL)))),
    CONSTRAINT "school_admin_applications_status_check" CHECK ((("status")::"text" = ANY (ARRAY[('pending_approval'::character varying)::"text", ('approved'::character varying)::"text", ('rejected'::character varying)::"text"])))
);


--
-- Name: school_admin_identity_phone_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."school_admin_identity_phone_keys" (
    "normalized_phone" "text" NOT NULL,
    "identity_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: school_admin_identity_registry; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."school_admin_identity_registry" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "application_id" "uuid",
    "user_id" "uuid",
    "auth_method" character varying(16),
    "normalized_email" "text",
    "normalized_username" "text",
    "normalized_school_key" "text",
    "google_sub" character varying(255),
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "school_admin_identity_registry_auth_method_check" CHECK (((("auth_method")::"text" = ANY (ARRAY[('google'::character varying)::"text", ('kids_tech'::character varying)::"text"])) OR ("auth_method" IS NULL)))
);


--
-- Name: school_invitations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."school_invitations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid",
    "email" "public"."citext" NOT NULL,
    "role_id" "uuid" NOT NULL,
    "token_hash" character(64) NOT NULL,
    "status" character varying(20) DEFAULT 'pending'::character varying NOT NULL,
    "invited_by" "uuid",
    "expires_at" timestamp with time zone NOT NULL,
    "accepted_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "school_invitations_acceptance_consistency" CHECK ((((("status")::"text" = 'accepted'::"text") AND ("accepted_at" IS NOT NULL)) OR (("status")::"text" <> 'accepted'::"text"))),
    CONSTRAINT "school_invitations_status_check" CHECK ((("status")::"text" = ANY ((ARRAY['pending'::character varying, 'accepted'::character varying, 'expired'::character varying, 'revoked'::character varying])::"text"[])))
);

ALTER TABLE ONLY "public"."school_invitations" FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE "school_invitations"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE "public"."school_invitations" IS 'Unified school and platform invitation records. Legacy student_invitations and teacher_invitations remain available during transition.';


--
-- Name: school_memberships; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."school_memberships" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "school_id" "uuid",
    "role_id" "uuid" NOT NULL,
    "status" "text" DEFAULT 'active'::"text" NOT NULL,
    "joined_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "school_memberships_status_check" CHECK (("status" = ANY (ARRAY['active'::"text", 'pending'::"text", 'suspended'::"text", 'revoked'::"text"])))
);

ALTER TABLE ONLY "public"."school_memberships" FORCE ROW LEVEL SECURITY;


--
-- Name: school_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."school_settings" (
    "school_id" "uuid" NOT NULL,
    "settings" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "updated_by" "uuid",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE ONLY "public"."school_settings" FORCE ROW LEVEL SECURITY;


--
-- Name: school_user_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."school_user_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid",
    "user_id" "uuid" NOT NULL,
    "token_hash" character(64) NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "last_used_at" timestamp with time zone,
    "revoked_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: schools; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."schools" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" character varying(160) NOT NULL,
    "slug" character varying(80) NOT NULL,
    "registration_enabled" boolean DEFAULT false NOT NULL,
    "status" character varying(20) DEFAULT 'suspended'::character varying NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "school_code" character varying(6) NOT NULL,
    "country" character varying(80),
    "state" character varying(80),
    "city" character varying(80),
    "address" character varying(200),
    CONSTRAINT "schools_status_check" CHECK ((("status")::"text" = ANY (ARRAY[('active'::character varying)::"text", ('suspended'::character varying)::"text", ('deactivated'::character varying)::"text"])))
);


--
-- Name: student_answers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."student_answers" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "attempt_id" "uuid" NOT NULL,
    "exam_question_id" "uuid" NOT NULL,
    "selected_option_ids" "uuid"[] DEFAULT '{}'::"uuid"[] NOT NULL,
    "answer_text" "text",
    "awarded_marks" numeric(8,2),
    "feedback" "text" DEFAULT ''::"text" NOT NULL,
    "answered_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE ONLY "public"."student_answers" FORCE ROW LEVEL SECURITY;


--
-- Name: student_class_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."student_class_assignments" (
    "school_id" "uuid" NOT NULL,
    "class_id" "uuid" NOT NULL,
    "student_id" "uuid" NOT NULL,
    "assigned_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: student_course_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."student_course_assignments" (
    "school_id" "uuid" NOT NULL,
    "course_id" "uuid" NOT NULL,
    "student_id" "uuid" NOT NULL,
    "assigned_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: student_enrolments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."student_enrolments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "class_id" "uuid" NOT NULL,
    "student_id" "uuid" NOT NULL,
    "status" character varying(20) DEFAULT 'active'::character varying NOT NULL,
    "enrolled_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "student_enrolments_status_check" CHECK ((("status")::"text" = ANY ((ARRAY['active'::character varying, 'completed'::character varying, 'withdrawn'::character varying, 'suspended'::character varying])::"text"[])))
);

ALTER TABLE ONLY "public"."student_enrolments" FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE "student_enrolments"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE "public"."student_enrolments" IS 'School-scoped student class enrolment history; status supports transfers and completion without deleting history.';


--
-- Name: student_invitations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."student_invitations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "code_hash" character(64) NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "max_uses" integer DEFAULT 1 NOT NULL,
    "uses" integer DEFAULT 0 NOT NULL,
    "revoked_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "student_invitations_check" CHECK ((("uses" >= 0) AND ("uses" <= "max_uses"))),
    CONSTRAINT "student_invitations_max_uses_check" CHECK (("max_uses" > 0))
);


--
-- Name: student_password_reset_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."student_password_reset_codes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "code_hash" character(64) NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "used_at" timestamp with time zone,
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: subjects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."subjects" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "course_id" "uuid" NOT NULL,
    "name" character varying(120) NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "code" character varying(40) DEFAULT ('SUBJECT-'::"text" || "upper"("replace"(("gen_random_uuid"())::"text", '-'::"text", ''::"text"))) NOT NULL,
    "status" character varying(20) DEFAULT 'active'::character varying NOT NULL,
    CONSTRAINT "subjects_status_check" CHECK ((("status")::"text" = ANY ((ARRAY['active'::character varying, 'inactive'::character varying, 'archived'::character varying])::"text"[])))
);


--
-- Name: TABLE "subjects"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE "public"."subjects" IS 'Global subject catalogue. Each subject belongs to one global course.';


--
-- Name: COLUMN "subjects"."code"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN "public"."subjects"."code" IS 'Stable subject identifier within its course. Generated from the immutable UUID for legacy rows.';


--
-- Name: teacher_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."teacher_assignments" (
    "teacher_id" "uuid" NOT NULL,
    "school_id" "uuid" NOT NULL,
    "is_class_teacher" boolean DEFAULT false NOT NULL,
    "class_id" "uuid",
    "assigned_by" "uuid",
    "assigned_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "role_type" character varying(24) NOT NULL,
    "subject_id" "uuid",
    "course_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "teacher_assignments_role_target_check" CHECK ((((("role_type")::"text" = 'class_teacher'::"text") AND ("class_id" IS NOT NULL) AND ("subject_id" IS NULL) AND ("course_id" IS NULL)) OR ((("role_type")::"text" = ANY ((ARRAY['subject_teacher'::character varying, 'exam_teacher'::character varying])::"text"[])) AND ("class_id" IS NOT NULL) AND ("subject_id" IS NOT NULL) AND ("course_id" IS NOT NULL)))),
    CONSTRAINT "teacher_assignments_role_type_check" CHECK ((("role_type")::"text" = ANY ((ARRAY['class_teacher'::character varying, 'subject_teacher'::character varying, 'exam_teacher'::character varying])::"text"[])))
);

ALTER TABLE ONLY "public"."teacher_assignments" FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE "teacher_assignments"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE "public"."teacher_assignments" IS 'Unified teacher assignment model for class, subject and examination responsibilities. Replaces the separate assignment concepts after transition.';


--
-- Name: teacher_invitations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."teacher_invitations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "email" character varying(254) NOT NULL,
    "first_name" character varying(80) NOT NULL,
    "last_name" character varying(80) NOT NULL,
    "token_hash" character(64) NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "accepted_at" timestamp with time zone,
    "revoked_at" timestamp with time zone,
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: teacher_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."teacher_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "teacher_id" "uuid" NOT NULL,
    "token_hash" character(64) NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "last_used_at" timestamp with time zone,
    "revoked_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: teacher_subject_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."teacher_subject_assignments" (
    "school_id" "uuid" NOT NULL,
    "subject_id" "uuid" NOT NULL,
    "teacher_id" "uuid" NOT NULL,
    "assigned_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


--
-- Name: timetable_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."timetable_entries" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid" NOT NULL,
    "class_id" "uuid" NOT NULL,
    "subject_id" "uuid" NOT NULL,
    "teacher_id" "uuid" NOT NULL,
    "day_of_week" smallint NOT NULL,
    "start_time" time without time zone NOT NULL,
    "end_time" time without time zone NOT NULL,
    "room" character varying(80),
    "status" character varying(16) DEFAULT 'draft'::character varying NOT NULL,
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "timetable_entries_day_of_week_check" CHECK ((("day_of_week" >= 1) AND ("day_of_week" <= 7))),
    CONSTRAINT "timetable_entries_status_check" CHECK ((("status")::"text" = ANY (ARRAY[('draft'::character varying)::"text", ('published'::character varying)::"text"]))),
    CONSTRAINT "timetable_entry_valid_time" CHECK (("end_time" > "start_time"))
);


--
-- Name: user_access_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."user_access_permissions" (
    "user_id" "uuid" NOT NULL,
    "role" "text" NOT NULL,
    "permissions" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "granted_by" "uuid" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "user_access_permissions_permissions_check" CHECK (("jsonb_typeof"("permissions") = 'object'::"text")),
    CONSTRAINT "user_access_permissions_role_check" CHECK (("role" = ANY (ARRAY['school_admin'::"text", 'teacher'::"text", 'student'::"text"])))
);


--
-- Name: user_permission_overrides; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."user_permission_overrides" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "school_id" "uuid",
    "permission_id" "uuid" NOT NULL,
    "effect" "text" NOT NULL,
    "reason" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by" "uuid",
    CONSTRAINT "user_permission_overrides_effect_check" CHECK (("effect" = ANY (ARRAY['allow'::"text", 'deny'::"text"])))
);

ALTER TABLE ONLY "public"."user_permission_overrides" FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE "user_permission_overrides"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE "public"."user_permission_overrides" IS 'Per-user permission exceptions. Explicit deny takes precedence over role grants; overrides never bypass membership or RLS boundaries.';


--
-- Name: user_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."user_profiles" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "phone" "text",
    "avatar_url" "text",
    "locale" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE ONLY "public"."user_profiles" FORCE ROW LEVEL SECURITY;


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."users" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "school_id" "uuid",
    "first_name" character varying(80) NOT NULL,
    "middle_name" character varying(80),
    "last_name" character varying(80) NOT NULL,
    "username" character varying(64) NOT NULL,
    "email" character varying(254),
    "phone_number" character varying(32),
    "password_hash" "text",
    "google_sub" character varying(255),
    "role" character varying(20) NOT NULL,
    "status" character varying(24) DEFAULT 'active'::character varying NOT NULL,
    "must_change_password" boolean DEFAULT false NOT NULL,
    "password_changed_at" timestamp with time zone,
    "approved_at" timestamp with time zone,
    "approved_by" "uuid",
    "rejection_reason" character varying(500),
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "profile_data" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "auth_method" character varying(16) DEFAULT 'google'::character varying NOT NULL,
    "full_name" "text",
    "is_active" boolean,
    CONSTRAINT "users_role_v2_check" CHECK ((("role")::"text" = ANY ((ARRAY['student'::character varying, 'teacher'::character varying, 'school_admin'::character varying, 'platform_admin'::character varying])::"text"[]))),
    CONSTRAINT "users_status_check" CHECK ((("status")::"text" = ANY (ARRAY[('active'::character varying)::"text", ('pending_approval'::character varying)::"text", ('rejected'::character varying)::"text", ('suspended'::character varying)::"text"])))
);

ALTER TABLE ONLY "public"."users" FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN "users"."profile_data"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN "public"."users"."profile_data" IS 'Additional student profile attributes stored with the authoritative school user account.';


--
-- Name: academic_years academic_years_id_school_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."academic_years"
    ADD CONSTRAINT "academic_years_id_school_unique" UNIQUE ("id", "school_id");


--
-- Name: academic_years academic_years_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."academic_years"
    ADD CONSTRAINT "academic_years_pkey" PRIMARY KEY ("id");


--
-- Name: academic_years academic_years_school_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."academic_years"
    ADD CONSTRAINT "academic_years_school_name_unique" UNIQUE ("school_id", "name");


--
-- Name: admin_login_usernames admin_login_usernames_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."admin_login_usernames"
    ADD CONSTRAINT "admin_login_usernames_pkey" PRIMARY KEY ("username");


--
-- Name: admin_login_usernames admin_login_usernames_platform_admin_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."admin_login_usernames"
    ADD CONSTRAINT "admin_login_usernames_platform_admin_id_key" UNIQUE ("platform_admin_id");


--
-- Name: assignment_grades assignment_grades_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignment_grades"
    ADD CONSTRAINT "assignment_grades_pkey" PRIMARY KEY ("id");


--
-- Name: assignment_grades assignment_grades_submission_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignment_grades"
    ADD CONSTRAINT "assignment_grades_submission_id_key" UNIQUE ("submission_id");


--
-- Name: assignment_submissions assignment_submissions_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignment_submissions"
    ADD CONSTRAINT "assignment_submissions_id_school_id_key" UNIQUE ("id", "school_id");


--
-- Name: assignment_submissions assignment_submissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignment_submissions"
    ADD CONSTRAINT "assignment_submissions_pkey" PRIMARY KEY ("id");


--
-- Name: assignment_submissions assignment_submissions_school_id_assignment_id_student_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignment_submissions"
    ADD CONSTRAINT "assignment_submissions_school_id_assignment_id_student_id_key" UNIQUE ("school_id", "assignment_id", "student_id");


--
-- Name: assignments assignments_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignments"
    ADD CONSTRAINT "assignments_id_school_id_key" UNIQUE ("id", "school_id");


--
-- Name: assignments assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignments"
    ADD CONSTRAINT "assignments_pkey" PRIMARY KEY ("id");


--
-- Name: audit_logs audit_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id");


--
-- Name: auth_sessions auth_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."auth_sessions"
    ADD CONSTRAINT "auth_sessions_pkey" PRIMARY KEY ("id");


--
-- Name: auth_sessions auth_sessions_refresh_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."auth_sessions"
    ADD CONSTRAINT "auth_sessions_refresh_token_hash_key" UNIQUE ("refresh_token_hash");


--
-- Name: class_courses class_courses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."class_courses"
    ADD CONSTRAINT "class_courses_pkey" PRIMARY KEY ("class_id", "course_id");


--
-- Name: class_teacher_assignments class_teacher_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."class_teacher_assignments"
    ADD CONSTRAINT "class_teacher_assignments_pkey" PRIMARY KEY ("class_id", "teacher_id");


--
-- Name: classes classes_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."classes"
    ADD CONSTRAINT "classes_id_school_id_key" UNIQUE ("id", "school_id");


--
-- Name: classes classes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."classes"
    ADD CONSTRAINT "classes_pkey" PRIMARY KEY ("id");


--
-- Name: classes classes_school_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."classes"
    ADD CONSTRAINT "classes_school_id_name_key" UNIQUE ("school_id", "name");


--
-- Name: conversation_participants conversation_participants_conversation_id_school_id_partici_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."conversation_participants"
    ADD CONSTRAINT "conversation_participants_conversation_id_school_id_partici_key" UNIQUE ("conversation_id", "school_id", "participant_type", "participant_id");


--
-- Name: conversation_participants conversation_participants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."conversation_participants"
    ADD CONSTRAINT "conversation_participants_pkey" PRIMARY KEY ("conversation_id", "participant_type", "participant_id");


--
-- Name: conversations conversations_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_id_school_id_key" UNIQUE ("id", "school_id");


--
-- Name: conversations conversations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_pkey" PRIMARY KEY ("id");


--
-- Name: courses courses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."courses"
    ADD CONSTRAINT "courses_pkey" PRIMARY KEY ("id");


--
-- Name: exam_attempts exam_attempts_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."exam_attempts"
    ADD CONSTRAINT "exam_attempts_id_school_id_key" UNIQUE ("id", "school_id");


--
-- Name: exam_attempts exam_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."exam_attempts"
    ADD CONSTRAINT "exam_attempts_pkey" PRIMARY KEY ("id");


--
-- Name: exam_attempts exam_attempts_school_id_examination_id_student_id_attempt_n_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."exam_attempts"
    ADD CONSTRAINT "exam_attempts_school_id_examination_id_student_id_attempt_n_key" UNIQUE ("school_id", "examination_id", "student_id", "attempt_number");


--
-- Name: exam_questions exam_questions_examination_id_question_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."exam_questions"
    ADD CONSTRAINT "exam_questions_examination_id_question_id_key" UNIQUE ("examination_id", "question_id");


--
-- Name: exam_questions exam_questions_examination_id_sort_order_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."exam_questions"
    ADD CONSTRAINT "exam_questions_examination_id_sort_order_key" UNIQUE ("examination_id", "sort_order");


--
-- Name: exam_questions exam_questions_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."exam_questions"
    ADD CONSTRAINT "exam_questions_id_school_id_key" UNIQUE ("id", "school_id");


--
-- Name: exam_questions exam_questions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."exam_questions"
    ADD CONSTRAINT "exam_questions_pkey" PRIMARY KEY ("id");


--
-- Name: examinations examinations_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."examinations"
    ADD CONSTRAINT "examinations_id_school_id_key" UNIQUE ("id", "school_id");


--
-- Name: examinations examinations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."examinations"
    ADD CONSTRAINT "examinations_pkey" PRIMARY KEY ("id");


--
-- Name: file_assets file_assets_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."file_assets"
    ADD CONSTRAINT "file_assets_id_school_id_key" UNIQUE ("id", "school_id");


--
-- Name: file_assets file_assets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."file_assets"
    ADD CONSTRAINT "file_assets_pkey" PRIMARY KEY ("id");


--
-- Name: file_assets file_assets_school_id_storage_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."file_assets"
    ADD CONSTRAINT "file_assets_school_id_storage_key_key" UNIQUE ("school_id", "storage_key");


--
-- Name: learning_materials learning_materials_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."learning_materials"
    ADD CONSTRAINT "learning_materials_id_school_id_key" UNIQUE ("id", "school_id");


--
-- Name: learning_materials learning_materials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."learning_materials"
    ADD CONSTRAINT "learning_materials_pkey" PRIMARY KEY ("id");


--
-- Name: messages messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_pkey" PRIMARY KEY ("id");


--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_pkey" PRIMARY KEY ("id");


--
-- Name: permissions permissions_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."permissions"
    ADD CONSTRAINT "permissions_key_key" UNIQUE ("key");


--
-- Name: permissions permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."permissions"
    ADD CONSTRAINT "permissions_pkey" PRIMARY KEY ("id");


--
-- Name: platform_admin_sessions platform_admin_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."platform_admin_sessions"
    ADD CONSTRAINT "platform_admin_sessions_pkey" PRIMARY KEY ("id");


--
-- Name: platform_admin_sessions platform_admin_sessions_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."platform_admin_sessions"
    ADD CONSTRAINT "platform_admin_sessions_token_hash_key" UNIQUE ("token_hash");


--
-- Name: platform_admins platform_admins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."platform_admins"
    ADD CONSTRAINT "platform_admins_pkey" PRIMARY KEY ("id");


--
-- Name: platform_settings platform_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."platform_settings"
    ADD CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("key");


--
-- Name: question_banks question_banks_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."question_banks"
    ADD CONSTRAINT "question_banks_id_school_id_key" UNIQUE ("id", "school_id");


--
-- Name: question_banks question_banks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."question_banks"
    ADD CONSTRAINT "question_banks_pkey" PRIMARY KEY ("id");


--
-- Name: question_options question_options_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."question_options"
    ADD CONSTRAINT "question_options_pkey" PRIMARY KEY ("id");


--
-- Name: question_options question_options_question_id_option_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."question_options"
    ADD CONSTRAINT "question_options_question_id_option_key_key" UNIQUE ("question_id", "option_key");


--
-- Name: questions questions_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."questions"
    ADD CONSTRAINT "questions_id_school_id_key" UNIQUE ("id", "school_id");


--
-- Name: questions questions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."questions"
    ADD CONSTRAINT "questions_pkey" PRIMARY KEY ("id");


--
-- Name: report_card_subjects report_card_subjects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."report_card_subjects"
    ADD CONSTRAINT "report_card_subjects_pkey" PRIMARY KEY ("id");


--
-- Name: report_card_subjects report_card_subjects_report_card_id_subject_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."report_card_subjects"
    ADD CONSTRAINT "report_card_subjects_report_card_id_subject_id_key" UNIQUE ("report_card_id", "subject_id");


--
-- Name: report_cards report_cards_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."report_cards"
    ADD CONSTRAINT "report_cards_id_school_id_key" UNIQUE ("id", "school_id");


--
-- Name: report_cards report_cards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."report_cards"
    ADD CONSTRAINT "report_cards_pkey" PRIMARY KEY ("id");


--
-- Name: report_cards report_cards_school_id_student_id_academic_year_id_term_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."report_cards"
    ADD CONSTRAINT "report_cards_school_id_student_id_academic_year_id_term_key" UNIQUE ("school_id", "student_id", "academic_year_id", "term");


--
-- Name: result_records result_records_id_school_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."result_records"
    ADD CONSTRAINT "result_records_id_school_id_key" UNIQUE ("id", "school_id");


--
-- Name: result_records result_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."result_records"
    ADD CONSTRAINT "result_records_pkey" PRIMARY KEY ("id");


--
-- Name: role_permissions role_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."role_permissions"
    ADD CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("id");


--
-- Name: role_permissions role_permissions_role_permission_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."role_permissions"
    ADD CONSTRAINT "role_permissions_role_permission_unique" UNIQUE ("role_id", "permission_id");


--
-- Name: roles roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."roles"
    ADD CONSTRAINT "roles_pkey" PRIMARY KEY ("id");


--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."schema_migrations"
    ADD CONSTRAINT "schema_migrations_pkey" PRIMARY KEY ("filename");


--
-- Name: school_admin_applications school_admin_applications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_admin_applications"
    ADD CONSTRAINT "school_admin_applications_pkey" PRIMARY KEY ("id");


--
-- Name: school_admin_identity_registry school_admin_identity_registry_application_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_admin_identity_registry"
    ADD CONSTRAINT "school_admin_identity_registry_application_id_key" UNIQUE ("application_id");


--
-- Name: school_admin_identity_registry school_admin_identity_registry_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_admin_identity_registry"
    ADD CONSTRAINT "school_admin_identity_registry_pkey" PRIMARY KEY ("id");


--
-- Name: school_admin_identity_registry school_admin_identity_registry_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_admin_identity_registry"
    ADD CONSTRAINT "school_admin_identity_registry_user_id_key" UNIQUE ("user_id");


--
-- Name: school_invitations school_invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_invitations"
    ADD CONSTRAINT "school_invitations_pkey" PRIMARY KEY ("id");


--
-- Name: school_invitations school_invitations_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_invitations"
    ADD CONSTRAINT "school_invitations_token_hash_key" UNIQUE ("token_hash");


--
-- Name: school_memberships school_memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_memberships"
    ADD CONSTRAINT "school_memberships_pkey" PRIMARY KEY ("id");


--
-- Name: school_memberships school_memberships_school_user_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_memberships"
    ADD CONSTRAINT "school_memberships_school_user_unique" UNIQUE ("school_id", "user_id");


--
-- Name: school_settings school_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_settings"
    ADD CONSTRAINT "school_settings_pkey" PRIMARY KEY ("school_id");


--
-- Name: school_user_sessions school_user_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_user_sessions"
    ADD CONSTRAINT "school_user_sessions_pkey" PRIMARY KEY ("id");


--
-- Name: school_user_sessions school_user_sessions_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_user_sessions"
    ADD CONSTRAINT "school_user_sessions_token_hash_key" UNIQUE ("token_hash");


--
-- Name: schools schools_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."schools"
    ADD CONSTRAINT "schools_pkey" PRIMARY KEY ("id");


--
-- Name: schools schools_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."schools"
    ADD CONSTRAINT "schools_slug_key" UNIQUE ("slug");


--
-- Name: student_answers student_answers_attempt_id_exam_question_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_answers"
    ADD CONSTRAINT "student_answers_attempt_id_exam_question_id_key" UNIQUE ("attempt_id", "exam_question_id");


--
-- Name: student_answers student_answers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_answers"
    ADD CONSTRAINT "student_answers_pkey" PRIMARY KEY ("id");


--
-- Name: student_class_assignments student_class_assignments_student_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_class_assignments"
    ADD CONSTRAINT "student_class_assignments_student_id_key" UNIQUE ("student_id");


--
-- Name: student_course_assignments student_course_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_course_assignments"
    ADD CONSTRAINT "student_course_assignments_pkey" PRIMARY KEY ("course_id", "student_id");


--
-- Name: student_enrolments student_enrolments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_enrolments"
    ADD CONSTRAINT "student_enrolments_pkey" PRIMARY KEY ("id");


--
-- Name: student_enrolments student_enrolments_school_class_student_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_enrolments"
    ADD CONSTRAINT "student_enrolments_school_class_student_unique" UNIQUE ("school_id", "class_id", "student_id");


--
-- Name: student_invitations student_invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_invitations"
    ADD CONSTRAINT "student_invitations_pkey" PRIMARY KEY ("id");


--
-- Name: student_invitations student_invitations_school_code_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_invitations"
    ADD CONSTRAINT "student_invitations_school_code_unique" UNIQUE ("school_id", "code_hash");


--
-- Name: student_password_reset_codes student_password_reset_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_password_reset_codes"
    ADD CONSTRAINT "student_password_reset_codes_pkey" PRIMARY KEY ("id");


--
-- Name: subjects subjects_course_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."subjects"
    ADD CONSTRAINT "subjects_course_id_name_key" UNIQUE ("course_id", "name");


--
-- Name: subjects subjects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."subjects"
    ADD CONSTRAINT "subjects_pkey" PRIMARY KEY ("id");


--
-- Name: teacher_assignments teacher_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_assignments"
    ADD CONSTRAINT "teacher_assignments_pkey" PRIMARY KEY ("id");


--
-- Name: teacher_invitations teacher_invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_invitations"
    ADD CONSTRAINT "teacher_invitations_pkey" PRIMARY KEY ("id");


--
-- Name: teacher_invitations teacher_invitations_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_invitations"
    ADD CONSTRAINT "teacher_invitations_token_hash_key" UNIQUE ("token_hash");


--
-- Name: teacher_sessions teacher_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_sessions"
    ADD CONSTRAINT "teacher_sessions_pkey" PRIMARY KEY ("id");


--
-- Name: teacher_sessions teacher_sessions_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_sessions"
    ADD CONSTRAINT "teacher_sessions_token_hash_key" UNIQUE ("token_hash");


--
-- Name: teacher_subject_assignments teacher_subject_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_subject_assignments"
    ADD CONSTRAINT "teacher_subject_assignments_pkey" PRIMARY KEY ("subject_id", "teacher_id");


--
-- Name: timetable_entries timetable_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."timetable_entries"
    ADD CONSTRAINT "timetable_entries_pkey" PRIMARY KEY ("id");


--
-- Name: timetable_entries timetable_entry_id_school_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."timetable_entries"
    ADD CONSTRAINT "timetable_entry_id_school_unique" UNIQUE ("id", "school_id");


--
-- Name: user_access_permissions user_access_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."user_access_permissions"
    ADD CONSTRAINT "user_access_permissions_pkey" PRIMARY KEY ("user_id");


--
-- Name: user_permission_overrides user_permission_overrides_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."user_permission_overrides"
    ADD CONSTRAINT "user_permission_overrides_pkey" PRIMARY KEY ("id");


--
-- Name: user_profiles user_profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."user_profiles"
    ADD CONSTRAINT "user_profiles_pkey" PRIMARY KEY ("id");


--
-- Name: user_profiles user_profiles_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."user_profiles"
    ADD CONSTRAINT "user_profiles_user_id_key" UNIQUE ("user_id");


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."users"
    ADD CONSTRAINT "users_pkey" PRIMARY KEY ("id");


--
-- Name: users users_school_username_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."users"
    ADD CONSTRAINT "users_school_username_unique" UNIQUE ("school_id", "username");


--
-- Name: academic_student_classes_school_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "academic_student_classes_school_idx" ON "public"."student_class_assignments" USING "btree" ("school_id", "class_id");


--
-- Name: academic_student_courses_school_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "academic_student_courses_school_idx" ON "public"."student_course_assignments" USING "btree" ("school_id", "student_id");


--
-- Name: academic_years_one_current_per_school; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "academic_years_one_current_per_school" ON "public"."academic_years" USING "btree" ("school_id") WHERE ("is_current" = true);


--
-- Name: academic_years_school_dates_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "academic_years_school_dates_idx" ON "public"."academic_years" USING "btree" ("school_id", "start_date", "end_date");


--
-- Name: assignment_submissions_school_student_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "assignment_submissions_school_student_idx" ON "public"."assignment_submissions" USING "btree" ("school_id", "student_id", "status");


--
-- Name: assignments_school_class_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "assignments_school_class_due_idx" ON "public"."assignments" USING "btree" ("school_id", "class_id", "due_at");


--
-- Name: audit_logs_actor_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "audit_logs_actor_created_idx" ON "public"."audit_logs" USING "btree" ("actor_user_id", "created_at" DESC);


--
-- Name: audit_logs_school_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "audit_logs_school_created_idx" ON "public"."audit_logs" USING "btree" ("school_id", "created_at" DESC);


--
-- Name: auth_sessions_membership_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "auth_sessions_membership_idx" ON "public"."auth_sessions" USING "btree" ("membership_id") WHERE ("revoked_at" IS NULL);


--
-- Name: auth_sessions_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "auth_sessions_user_idx" ON "public"."auth_sessions" USING "btree" ("user_id", "expires_at" DESC);


--
-- Name: class_courses_school_class_course_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "class_courses_school_class_course_unique" ON "public"."class_courses" USING "btree" ("school_id", "class_id", "course_id");


--
-- Name: class_courses_school_course_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "class_courses_school_course_idx" ON "public"."class_courses" USING "btree" ("school_id", "course_id", "class_id");


--
-- Name: classes_id_school_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "classes_id_school_unique" ON "public"."classes" USING "btree" ("id", "school_id");


--
-- Name: conversation_participants_inbox_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "conversation_participants_inbox_idx" ON "public"."conversation_participants" USING "btree" ("school_id", "participant_type", "participant_id", "conversation_id");


--
-- Name: conversations_school_updated_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "conversations_school_updated_idx" ON "public"."conversations" USING "btree" ("school_id", "updated_at" DESC);


--
-- Name: courses_global_code_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "courses_global_code_unique" ON "public"."courses" USING "btree" ("code");


--
-- Name: courses_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "courses_status_idx" ON "public"."courses" USING "btree" ("status");


--
-- Name: exam_attempts_school_student_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "exam_attempts_school_student_idx" ON "public"."exam_attempts" USING "btree" ("school_id", "student_id", "examination_id");


--
-- Name: examinations_school_class_window_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "examinations_school_class_window_idx" ON "public"."examinations" USING "btree" ("school_id", "class_id", "starts_at", "ends_at");


--
-- Name: learning_materials_school_class_subject_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "learning_materials_school_class_subject_idx" ON "public"."learning_materials" USING "btree" ("school_id", "class_id", "subject_id");


--
-- Name: messages_conversation_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "messages_conversation_created_idx" ON "public"."messages" USING "btree" ("school_id", "conversation_id", "created_at" DESC, "id" DESC);


--
-- Name: notifications_user_inbox_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "notifications_user_inbox_idx" ON "public"."notifications" USING "btree" ("school_id", "user_id", "created_at" DESC);


--
-- Name: platform_admin_sessions_admin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "platform_admin_sessions_admin_idx" ON "public"."platform_admin_sessions" USING "btree" ("platform_admin_id") WHERE ("revoked_at" IS NULL);


--
-- Name: platform_admins_email_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "platform_admins_email_unique" ON "public"."platform_admins" USING "btree" ("lower"(("email")::"text")) WHERE ("email" IS NOT NULL);


--
-- Name: platform_admins_google_sub_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "platform_admins_google_sub_unique" ON "public"."platform_admins" USING "btree" ("google_sub") WHERE ("google_sub" IS NOT NULL);


--
-- Name: platform_admins_single_super_admin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "platform_admins_single_super_admin_idx" ON "public"."platform_admins" USING "btree" ("is_super_admin") WHERE ("is_super_admin" = true);


--
-- Name: platform_admins_username_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "platform_admins_username_unique" ON "public"."platform_admins" USING "btree" ("lower"(("username")::"text"));


--
-- Name: question_banks_school_subject_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "question_banks_school_subject_idx" ON "public"."question_banks" USING "btree" ("school_id", "subject_id");


--
-- Name: questions_school_bank_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "questions_school_bank_idx" ON "public"."questions" USING "btree" ("school_id", "question_bank_id");


--
-- Name: result_records_school_exam_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "result_records_school_exam_idx" ON "public"."result_records" USING "btree" ("school_id", "examination_id") WHERE ("examination_id" IS NOT NULL);


--
-- Name: result_records_school_student_recorded_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "result_records_school_student_recorded_idx" ON "public"."result_records" USING "btree" ("school_id", "student_id", "recorded_at" DESC);


--
-- Name: roles_platform_key_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "roles_platform_key_unique" ON "public"."roles" USING "btree" ("key") WHERE ("school_id" IS NULL);


--
-- Name: roles_school_key_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "roles_school_key_unique" ON "public"."roles" USING "btree" ("school_id", "key") WHERE ("school_id" IS NOT NULL);


--
-- Name: school_admin_applications_active_google_sub_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "school_admin_applications_active_google_sub_unique" ON "public"."school_admin_applications" USING "btree" ("google_sub") WHERE (("status")::"text" = ANY (ARRAY[('pending_approval'::character varying)::"text", ('approved'::character varying)::"text"]));


--
-- Name: school_admin_applications_active_username_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "school_admin_applications_active_username_unique" ON "public"."school_admin_applications" USING "btree" ("lower"(("username")::"text")) WHERE ((("auth_method")::"text" = 'kids_tech'::"text") AND ("username" IS NOT NULL) AND (("status")::"text" = ANY (ARRAY[('pending_approval'::character varying)::"text", ('approved'::character varying)::"text"])));


--
-- Name: school_admin_applications_status_submitted_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "school_admin_applications_status_submitted_idx" ON "public"."school_admin_applications" USING "btree" ("status", "submitted_at" DESC);


--
-- Name: school_admin_applications_unassigned_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "school_admin_applications_unassigned_idx" ON "public"."school_admin_applications" USING "btree" ("status", "reviewed_at" DESC) WHERE ((("status")::"text" = 'approved'::"text") AND ("assigned_school_id" IS NULL));


--
-- Name: school_admin_identity_email_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "school_admin_identity_email_unique" ON "public"."school_admin_identity_registry" USING "btree" ("normalized_email") WHERE ("normalized_email" IS NOT NULL);


--
-- Name: school_admin_identity_google_sub_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "school_admin_identity_google_sub_unique" ON "public"."school_admin_identity_registry" USING "btree" ("google_sub") WHERE ("google_sub" IS NOT NULL);


--
-- Name: school_admin_identity_phone_key_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "school_admin_identity_phone_key_unique" ON "public"."school_admin_identity_phone_keys" USING "btree" ("normalized_phone");


--
-- Name: school_admin_identity_school_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "school_admin_identity_school_unique" ON "public"."school_admin_identity_registry" USING "btree" ("normalized_school_key") WHERE ("normalized_school_key" IS NOT NULL);


--
-- Name: school_admin_identity_username_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "school_admin_identity_username_unique" ON "public"."school_admin_identity_registry" USING "btree" ("normalized_username") WHERE ("normalized_username" IS NOT NULL);


--
-- Name: school_invitations_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "school_invitations_expiry_idx" ON "public"."school_invitations" USING "btree" ("expires_at") WHERE (("status")::"text" = 'pending'::"text");


--
-- Name: school_invitations_invited_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "school_invitations_invited_by_idx" ON "public"."school_invitations" USING "btree" ("invited_by") WHERE ("invited_by" IS NOT NULL);


--
-- Name: school_invitations_pending_global_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "school_invitations_pending_global_unique" ON "public"."school_invitations" USING "btree" ("email", "role_id") WHERE ((("status")::"text" = 'pending'::"text") AND ("school_id" IS NULL));


--
-- Name: school_invitations_pending_school_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "school_invitations_pending_school_unique" ON "public"."school_invitations" USING "btree" ("school_id", "email", "role_id") WHERE ((("status")::"text" = 'pending'::"text") AND ("school_id" IS NOT NULL));


--
-- Name: school_memberships_id_user_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "school_memberships_id_user_unique" ON "public"."school_memberships" USING "btree" ("id", "user_id");


--
-- Name: school_memberships_unassigned_role_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "school_memberships_unassigned_role_unique" ON "public"."school_memberships" USING "btree" ("user_id", "role_id") WHERE ("school_id" IS NULL);


--
-- Name: school_memberships_user_school_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "school_memberships_user_school_unique" ON "public"."school_memberships" USING "btree" ("user_id", "school_id");


--
-- Name: school_user_sessions_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "school_user_sessions_user_idx" ON "public"."school_user_sessions" USING "btree" ("school_id", "user_id") WHERE ("revoked_at" IS NULL);


--
-- Name: schools_school_code_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "schools_school_code_unique" ON "public"."schools" USING "btree" ("school_code");


--
-- Name: student_answers_school_attempt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "student_answers_school_attempt_idx" ON "public"."student_answers" USING "btree" ("school_id", "attempt_id");


--
-- Name: student_enrolments_one_active_class_per_student; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "student_enrolments_one_active_class_per_student" ON "public"."student_enrolments" USING "btree" ("school_id", "student_id") WHERE (("status")::"text" = 'active'::"text");


--
-- Name: student_enrolments_school_class_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "student_enrolments_school_class_idx" ON "public"."student_enrolments" USING "btree" ("school_id", "class_id", "status");


--
-- Name: student_enrolments_school_student_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "student_enrolments_school_student_idx" ON "public"."student_enrolments" USING "btree" ("school_id", "student_id", "status");


--
-- Name: student_password_reset_codes_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "student_password_reset_codes_lookup_idx" ON "public"."student_password_reset_codes" USING "btree" ("school_id", "user_id", "expires_at") WHERE ("used_at" IS NULL);


--
-- Name: subjects_course_code_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "subjects_course_code_unique" ON "public"."subjects" USING "btree" ("course_id", "code");


--
-- Name: subjects_id_course_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "subjects_id_course_unique" ON "public"."subjects" USING "btree" ("id", "course_id");


--
-- Name: subjects_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "subjects_status_idx" ON "public"."subjects" USING "btree" ("status");


--
-- Name: teacher_assignments_class_school_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "teacher_assignments_class_school_idx" ON "public"."teacher_assignments" USING "btree" ("school_id", "class_id") WHERE ("class_id" IS NOT NULL);


--
-- Name: teacher_assignments_id_school_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "teacher_assignments_id_school_unique" ON "public"."teacher_assignments" USING "btree" ("id", "school_id");


--
-- Name: teacher_assignments_role_target_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "teacher_assignments_role_target_unique" ON "public"."teacher_assignments" USING "btree" ("school_id", "teacher_id", "role_type", COALESCE("class_id", '00000000-0000-0000-0000-000000000000'::"uuid"), COALESCE("subject_id", '00000000-0000-0000-0000-000000000000'::"uuid"));


--
-- Name: teacher_assignments_subject_school_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "teacher_assignments_subject_school_idx" ON "public"."teacher_assignments" USING "btree" ("school_id", "subject_id") WHERE ("subject_id" IS NOT NULL);


--
-- Name: teacher_assignments_teacher_school_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "teacher_assignments_teacher_school_idx" ON "public"."teacher_assignments" USING "btree" ("school_id", "teacher_id");


--
-- Name: teacher_invitations_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "teacher_invitations_email_idx" ON "public"."teacher_invitations" USING "btree" ("lower"(("email")::"text"), "created_at" DESC);


--
-- Name: teacher_invitations_one_open_per_email; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "teacher_invitations_one_open_per_email" ON "public"."teacher_invitations" USING "btree" ("lower"(("email")::"text")) WHERE (("accepted_at" IS NULL) AND ("revoked_at" IS NULL));


--
-- Name: teacher_sessions_teacher_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "teacher_sessions_teacher_idx" ON "public"."teacher_sessions" USING "btree" ("teacher_id") WHERE ("revoked_at" IS NULL);


--
-- Name: timetable_entries_published_student_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "timetable_entries_published_student_idx" ON "public"."timetable_entries" USING "btree" ("school_id", "class_id", "day_of_week", "start_time") WHERE (("status")::"text" = 'published'::"text");


--
-- Name: timetable_entries_school_class_day_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "timetable_entries_school_class_day_idx" ON "public"."timetable_entries" USING "btree" ("school_id", "class_id", "day_of_week", "start_time");


--
-- Name: timetable_entries_school_teacher_day_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "timetable_entries_school_teacher_day_idx" ON "public"."timetable_entries" USING "btree" ("school_id", "teacher_id", "day_of_week", "start_time");


--
-- Name: user_access_permissions_role_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "user_access_permissions_role_idx" ON "public"."user_access_permissions" USING "btree" ("role", "updated_at" DESC);


--
-- Name: user_permission_overrides_global_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "user_permission_overrides_global_unique" ON "public"."user_permission_overrides" USING "btree" ("user_id", "permission_id") WHERE ("school_id" IS NULL);


--
-- Name: user_permission_overrides_school_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "user_permission_overrides_school_unique" ON "public"."user_permission_overrides" USING "btree" ("user_id", "school_id", "permission_id") WHERE ("school_id" IS NOT NULL);


--
-- Name: users_google_sub_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "users_google_sub_unique" ON "public"."users" USING "btree" ("google_sub") WHERE ("google_sub" IS NOT NULL);


--
-- Name: users_id_school_id_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "users_id_school_id_unique" ON "public"."users" USING "btree" ("id", "school_id");


--
-- Name: users_id_school_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "users_id_school_unique" ON "public"."users" USING "btree" ("id", "school_id");


--
-- Name: users_school_admin_username_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "users_school_admin_username_unique" ON "public"."users" USING "btree" ("lower"(("username")::"text")) WHERE (("role")::"text" = 'school_admin'::"text");


--
-- Name: users_school_email_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "users_school_email_unique" ON "public"."users" USING "btree" ("school_id", "lower"(("email")::"text")) WHERE ("email" IS NOT NULL);


--
-- Name: users_school_role_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "users_school_role_status_idx" ON "public"."users" USING "btree" ("school_id", "role", "status");


--
-- Name: users_teacher_email_global_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "users_teacher_email_global_unique" ON "public"."users" USING "btree" ("lower"(("email")::"text")) WHERE ((("role")::"text" = 'teacher'::"text") AND ("email" IS NOT NULL));


--
-- Name: assignment_grades assignment_grade_maximum_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "assignment_grade_maximum_trg" BEFORE INSERT OR UPDATE OF "submission_id", "school_id", "score" ON "public"."assignment_grades" FOR EACH ROW EXECUTE FUNCTION "public"."enforce_assignment_grade_maximum"();


--
-- Name: assignments assignment_maximum_reduction_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "assignment_maximum_reduction_trg" BEFORE UPDATE OF "total_marks" ON "public"."assignments" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_assignment_maximum_reduction"();


--
-- Name: assignments assignments_class_subject_course_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "assignments_class_subject_course_trg" BEFORE INSERT OR UPDATE OF "school_id", "class_id", "subject_id" ON "public"."assignments" FOR EACH ROW EXECUTE FUNCTION "public"."enforce_class_subject_course"();


--
-- Name: auth_sessions auth_sessions_no_unrevoke; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "auth_sessions_no_unrevoke" BEFORE UPDATE OF "revoked_at" ON "public"."auth_sessions" FOR EACH ROW EXECUTE FUNCTION "app"."prevent_session_unrevocation"();


--
-- Name: conversation_participants conversation_participant_state_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "conversation_participant_state_guard" BEFORE UPDATE ON "public"."conversation_participants" FOR EACH ROW EXECUTE FUNCTION "app"."guard_conversation_participant_state"();


--
-- Name: exam_questions exam_questions_published_immutable_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "exam_questions_published_immutable_trg" BEFORE INSERT OR DELETE OR UPDATE ON "public"."exam_questions" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_published_exam_question_mutation"();


--
-- Name: examinations examinations_class_subject_course_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "examinations_class_subject_course_trg" BEFORE INSERT OR UPDATE OF "school_id", "class_id", "subject_id" ON "public"."examinations" FOR EACH ROW EXECUTE FUNCTION "public"."enforce_class_subject_course"();


--
-- Name: examinations examinations_no_reset_to_draft_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "examinations_no_reset_to_draft_trg" BEFORE UPDATE OF "status" ON "public"."examinations" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_published_exam_reset"();


--
-- Name: learning_materials learning_materials_class_subject_course_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "learning_materials_class_subject_course_trg" BEFORE INSERT OR UPDATE OF "school_id", "class_id", "subject_id" ON "public"."learning_materials" FOR EACH ROW EXECUTE FUNCTION "public"."enforce_class_subject_course"();


--
-- Name: platform_admin_sessions platform_admin_sessions_no_unrevoke; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "platform_admin_sessions_no_unrevoke" BEFORE UPDATE OF "revoked_at" ON "public"."platform_admin_sessions" FOR EACH ROW EXECUTE FUNCTION "app"."prevent_session_unrevocation"();


--
-- Name: question_options question_options_published_immutable_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "question_options_published_immutable_trg" BEFORE INSERT OR DELETE OR UPDATE ON "public"."question_options" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_published_question_mutation"();


--
-- Name: questions questions_published_immutable_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "questions_published_immutable_trg" BEFORE DELETE OR UPDATE ON "public"."questions" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_published_question_mutation"();


--
-- Name: school_user_sessions school_user_sessions_no_unrevoke; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "school_user_sessions_no_unrevoke" BEFORE UPDATE OF "revoked_at" ON "public"."school_user_sessions" FOR EACH ROW EXECUTE FUNCTION "app"."prevent_session_unrevocation"();


--
-- Name: student_answers student_answer_marks_maximum_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "student_answer_marks_maximum_trg" BEFORE INSERT OR UPDATE OF "exam_question_id", "school_id", "awarded_marks" ON "public"."student_answers" FOR EACH ROW EXECUTE FUNCTION "public"."enforce_awarded_exam_marks_maximum"();


--
-- Name: student_answers student_answer_options_snapshot_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "student_answer_options_snapshot_trg" BEFORE INSERT OR UPDATE OF "exam_question_id", "school_id", "selected_option_ids" ON "public"."student_answers" FOR EACH ROW EXECUTE FUNCTION "public"."validate_student_answer_options"();


--
-- Name: teacher_sessions teacher_sessions_no_unrevoke; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "teacher_sessions_no_unrevoke" BEFORE UPDATE OF "revoked_at" ON "public"."teacher_sessions" FOR EACH ROW EXECUTE FUNCTION "app"."prevent_session_unrevocation"();


--
-- Name: user_access_permissions user_access_permissions_sync_v2; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "user_access_permissions_sync_v2" AFTER INSERT OR UPDATE OF "permissions", "role" ON "public"."user_access_permissions" FOR EACH ROW EXECUTE FUNCTION "app"."sync_legacy_user_permissions"();


--
-- Name: academic_years academic_years_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."academic_years"
    ADD CONSTRAINT "academic_years_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: admin_login_usernames admin_login_usernames_platform_admin_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."admin_login_usernames"
    ADD CONSTRAINT "admin_login_usernames_platform_admin_id_fkey" FOREIGN KEY ("platform_admin_id") REFERENCES "public"."platform_admins"("id") ON DELETE CASCADE;


--
-- Name: assignment_grades assignment_grades_graded_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignment_grades"
    ADD CONSTRAINT "assignment_grades_graded_by_school_id_fkey" FOREIGN KEY ("graded_by", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE RESTRICT;


--
-- Name: assignment_grades assignment_grades_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignment_grades"
    ADD CONSTRAINT "assignment_grades_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: assignment_grades assignment_grades_submission_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignment_grades"
    ADD CONSTRAINT "assignment_grades_submission_id_school_id_fkey" FOREIGN KEY ("submission_id", "school_id") REFERENCES "public"."assignment_submissions"("id", "school_id") ON DELETE CASCADE;


--
-- Name: assignment_submissions assignment_submissions_assignment_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignment_submissions"
    ADD CONSTRAINT "assignment_submissions_assignment_id_school_id_fkey" FOREIGN KEY ("assignment_id", "school_id") REFERENCES "public"."assignments"("id", "school_id") ON DELETE CASCADE;


--
-- Name: assignment_submissions assignment_submissions_file_asset_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignment_submissions"
    ADD CONSTRAINT "assignment_submissions_file_asset_school_fk" FOREIGN KEY ("file_asset_id", "school_id") REFERENCES "public"."file_assets"("id", "school_id") ON DELETE SET NULL ("file_asset_id");


--
-- Name: assignment_submissions assignment_submissions_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignment_submissions"
    ADD CONSTRAINT "assignment_submissions_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: assignment_submissions assignment_submissions_student_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignment_submissions"
    ADD CONSTRAINT "assignment_submissions_student_id_school_id_fkey" FOREIGN KEY ("student_id", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE CASCADE;


--
-- Name: assignments assignments_class_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignments"
    ADD CONSTRAINT "assignments_class_id_school_id_fkey" FOREIGN KEY ("class_id", "school_id") REFERENCES "public"."classes"("id", "school_id") ON DELETE CASCADE;


--
-- Name: assignments assignments_created_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignments"
    ADD CONSTRAINT "assignments_created_by_school_id_fkey" FOREIGN KEY ("created_by", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE RESTRICT;


--
-- Name: assignments assignments_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignments"
    ADD CONSTRAINT "assignments_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: assignments assignments_subject_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."assignments"
    ADD CONSTRAINT "assignments_subject_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE RESTRICT;


--
-- Name: audit_logs audit_logs_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE RESTRICT;


--
-- Name: auth_sessions auth_sessions_membership_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."auth_sessions"
    ADD CONSTRAINT "auth_sessions_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "public"."school_memberships"("id") ON DELETE RESTRICT;


--
-- Name: auth_sessions auth_sessions_membership_user_consistency; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."auth_sessions"
    ADD CONSTRAINT "auth_sessions_membership_user_consistency" FOREIGN KEY ("membership_id", "user_id") REFERENCES "public"."school_memberships"("id", "user_id") DEFERRABLE;


--
-- Name: auth_sessions auth_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."auth_sessions"
    ADD CONSTRAINT "auth_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;


--
-- Name: class_courses class_courses_class_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."class_courses"
    ADD CONSTRAINT "class_courses_class_school_fk" FOREIGN KEY ("class_id", "school_id") REFERENCES "public"."classes"("id", "school_id") ON DELETE CASCADE;


--
-- Name: class_courses class_courses_course_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."class_courses"
    ADD CONSTRAINT "class_courses_course_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE RESTRICT;


--
-- Name: class_courses class_courses_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."class_courses"
    ADD CONSTRAINT "class_courses_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: class_teacher_assignments class_teacher_assignments_class_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."class_teacher_assignments"
    ADD CONSTRAINT "class_teacher_assignments_class_id_school_id_fkey" FOREIGN KEY ("class_id", "school_id") REFERENCES "public"."classes"("id", "school_id") ON DELETE CASCADE;


--
-- Name: class_teacher_assignments class_teacher_assignments_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."class_teacher_assignments"
    ADD CONSTRAINT "class_teacher_assignments_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: class_teacher_assignments class_teacher_assignments_teacher_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."class_teacher_assignments"
    ADD CONSTRAINT "class_teacher_assignments_teacher_id_school_id_fkey" FOREIGN KEY ("teacher_id", "school_id") REFERENCES "public"."users"("id", "school_id") ON DELETE CASCADE;


--
-- Name: classes classes_academic_year_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."classes"
    ADD CONSTRAINT "classes_academic_year_school_fk" FOREIGN KEY ("academic_year_id", "school_id") REFERENCES "public"."academic_years"("id", "school_id") ON DELETE RESTRICT;


--
-- Name: classes classes_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."classes"
    ADD CONSTRAINT "classes_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: conversation_participants conversation_participants_conversation_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."conversation_participants"
    ADD CONSTRAINT "conversation_participants_conversation_id_school_id_fkey" FOREIGN KEY ("conversation_id", "school_id") REFERENCES "public"."conversations"("id", "school_id") ON DELETE CASCADE;


--
-- Name: conversation_participants conversation_participants_school_membership_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."conversation_participants"
    ADD CONSTRAINT "conversation_participants_school_membership_fk" FOREIGN KEY ("school_user_id", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE CASCADE;


--
-- Name: conversations conversations_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."conversations"
    ADD CONSTRAINT "conversations_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: exam_attempts exam_attempts_examination_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."exam_attempts"
    ADD CONSTRAINT "exam_attempts_examination_id_school_id_fkey" FOREIGN KEY ("examination_id", "school_id") REFERENCES "public"."examinations"("id", "school_id") ON DELETE CASCADE;


--
-- Name: exam_attempts exam_attempts_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."exam_attempts"
    ADD CONSTRAINT "exam_attempts_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: exam_attempts exam_attempts_student_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."exam_attempts"
    ADD CONSTRAINT "exam_attempts_student_id_school_id_fkey" FOREIGN KEY ("student_id", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE CASCADE;


--
-- Name: exam_questions exam_questions_examination_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."exam_questions"
    ADD CONSTRAINT "exam_questions_examination_id_school_id_fkey" FOREIGN KEY ("examination_id", "school_id") REFERENCES "public"."examinations"("id", "school_id") ON DELETE CASCADE;


--
-- Name: exam_questions exam_questions_question_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."exam_questions"
    ADD CONSTRAINT "exam_questions_question_id_school_id_fkey" FOREIGN KEY ("question_id", "school_id") REFERENCES "public"."questions"("id", "school_id") ON DELETE RESTRICT;


--
-- Name: exam_questions exam_questions_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."exam_questions"
    ADD CONSTRAINT "exam_questions_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: examinations examinations_class_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."examinations"
    ADD CONSTRAINT "examinations_class_id_school_id_fkey" FOREIGN KEY ("class_id", "school_id") REFERENCES "public"."classes"("id", "school_id") ON DELETE CASCADE;


--
-- Name: examinations examinations_created_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."examinations"
    ADD CONSTRAINT "examinations_created_by_school_id_fkey" FOREIGN KEY ("created_by", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE RESTRICT;


--
-- Name: examinations examinations_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."examinations"
    ADD CONSTRAINT "examinations_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: examinations examinations_subject_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."examinations"
    ADD CONSTRAINT "examinations_subject_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE RESTRICT;


--
-- Name: file_assets file_assets_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."file_assets"
    ADD CONSTRAINT "file_assets_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: file_assets file_assets_uploaded_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."file_assets"
    ADD CONSTRAINT "file_assets_uploaded_by_school_id_fkey" FOREIGN KEY ("uploaded_by", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE RESTRICT;


--
-- Name: learning_materials learning_materials_class_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."learning_materials"
    ADD CONSTRAINT "learning_materials_class_id_school_id_fkey" FOREIGN KEY ("class_id", "school_id") REFERENCES "public"."classes"("id", "school_id") ON DELETE CASCADE;


--
-- Name: learning_materials learning_materials_created_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."learning_materials"
    ADD CONSTRAINT "learning_materials_created_by_school_id_fkey" FOREIGN KEY ("created_by", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE RESTRICT;


--
-- Name: learning_materials learning_materials_file_asset_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."learning_materials"
    ADD CONSTRAINT "learning_materials_file_asset_school_fk" FOREIGN KEY ("file_asset_id", "school_id") REFERENCES "public"."file_assets"("id", "school_id") ON DELETE RESTRICT;


--
-- Name: learning_materials learning_materials_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."learning_materials"
    ADD CONSTRAINT "learning_materials_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: learning_materials learning_materials_subject_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."learning_materials"
    ADD CONSTRAINT "learning_materials_subject_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE RESTRICT;


--
-- Name: messages messages_conversation_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_conversation_id_school_id_fkey" FOREIGN KEY ("conversation_id", "school_id") REFERENCES "public"."conversations"("id", "school_id") ON DELETE CASCADE;


--
-- Name: messages messages_conversation_id_school_id_sender_type_sender_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."messages"
    ADD CONSTRAINT "messages_conversation_id_school_id_sender_type_sender_id_fkey" FOREIGN KEY ("conversation_id", "school_id", "sender_type", "sender_id") REFERENCES "public"."conversation_participants"("conversation_id", "school_id", "participant_type", "participant_id") ON DELETE CASCADE;


--
-- Name: notifications notifications_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: notifications notifications_user_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_user_id_school_id_fkey" FOREIGN KEY ("user_id", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE CASCADE;


--
-- Name: platform_admin_sessions platform_admin_sessions_platform_admin_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."platform_admin_sessions"
    ADD CONSTRAINT "platform_admin_sessions_platform_admin_id_fkey" FOREIGN KEY ("platform_admin_id") REFERENCES "public"."platform_admins"("id") ON DELETE CASCADE;


--
-- Name: question_banks question_banks_created_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."question_banks"
    ADD CONSTRAINT "question_banks_created_by_school_id_fkey" FOREIGN KEY ("created_by", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE RESTRICT;


--
-- Name: question_banks question_banks_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."question_banks"
    ADD CONSTRAINT "question_banks_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: question_banks question_banks_subject_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."question_banks"
    ADD CONSTRAINT "question_banks_subject_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE RESTRICT;


--
-- Name: question_options question_options_question_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."question_options"
    ADD CONSTRAINT "question_options_question_id_school_id_fkey" FOREIGN KEY ("question_id", "school_id") REFERENCES "public"."questions"("id", "school_id") ON DELETE CASCADE;


--
-- Name: question_options question_options_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."question_options"
    ADD CONSTRAINT "question_options_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: questions questions_created_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."questions"
    ADD CONSTRAINT "questions_created_by_school_id_fkey" FOREIGN KEY ("created_by", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE RESTRICT;


--
-- Name: questions questions_question_bank_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."questions"
    ADD CONSTRAINT "questions_question_bank_id_school_id_fkey" FOREIGN KEY ("question_bank_id", "school_id") REFERENCES "public"."question_banks"("id", "school_id") ON DELETE CASCADE;


--
-- Name: questions questions_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."questions"
    ADD CONSTRAINT "questions_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: report_card_subjects report_card_subjects_report_card_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."report_card_subjects"
    ADD CONSTRAINT "report_card_subjects_report_card_id_school_id_fkey" FOREIGN KEY ("report_card_id", "school_id") REFERENCES "public"."report_cards"("id", "school_id") ON DELETE CASCADE;


--
-- Name: report_card_subjects report_card_subjects_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."report_card_subjects"
    ADD CONSTRAINT "report_card_subjects_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: report_card_subjects report_card_subjects_subject_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."report_card_subjects"
    ADD CONSTRAINT "report_card_subjects_subject_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE RESTRICT;


--
-- Name: report_cards report_cards_academic_year_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."report_cards"
    ADD CONSTRAINT "report_cards_academic_year_id_school_id_fkey" FOREIGN KEY ("academic_year_id", "school_id") REFERENCES "public"."academic_years"("id", "school_id") ON DELETE RESTRICT;


--
-- Name: report_cards report_cards_prepared_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."report_cards"
    ADD CONSTRAINT "report_cards_prepared_by_school_id_fkey" FOREIGN KEY ("prepared_by", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE RESTRICT;


--
-- Name: report_cards report_cards_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."report_cards"
    ADD CONSTRAINT "report_cards_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: report_cards report_cards_student_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."report_cards"
    ADD CONSTRAINT "report_cards_student_id_school_id_fkey" FOREIGN KEY ("student_id", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE CASCADE;


--
-- Name: result_records result_records_assignment_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."result_records"
    ADD CONSTRAINT "result_records_assignment_id_school_id_fkey" FOREIGN KEY ("assignment_id", "school_id") REFERENCES "public"."assignments"("id", "school_id") ON DELETE RESTRICT;


--
-- Name: result_records result_records_examination_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."result_records"
    ADD CONSTRAINT "result_records_examination_id_school_id_fkey" FOREIGN KEY ("examination_id", "school_id") REFERENCES "public"."examinations"("id", "school_id") ON DELETE RESTRICT;


--
-- Name: result_records result_records_recorded_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."result_records"
    ADD CONSTRAINT "result_records_recorded_by_school_id_fkey" FOREIGN KEY ("recorded_by", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE RESTRICT;


--
-- Name: result_records result_records_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."result_records"
    ADD CONSTRAINT "result_records_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: result_records result_records_student_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."result_records"
    ADD CONSTRAINT "result_records_student_id_school_id_fkey" FOREIGN KEY ("student_id", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE CASCADE;


--
-- Name: role_permissions role_permissions_permission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."role_permissions"
    ADD CONSTRAINT "role_permissions_permission_id_fkey" FOREIGN KEY ("permission_id") REFERENCES "public"."permissions"("id") ON DELETE CASCADE;


--
-- Name: role_permissions role_permissions_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."role_permissions"
    ADD CONSTRAINT "role_permissions_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE CASCADE;


--
-- Name: roles roles_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."roles"
    ADD CONSTRAINT "roles_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: school_admin_applications school_admin_applications_assigned_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_admin_applications"
    ADD CONSTRAINT "school_admin_applications_assigned_school_id_fkey" FOREIGN KEY ("assigned_school_id") REFERENCES "public"."schools"("id") ON DELETE RESTRICT;


--
-- Name: school_admin_identity_phone_keys school_admin_identity_phone_keys_identity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_admin_identity_phone_keys"
    ADD CONSTRAINT "school_admin_identity_phone_keys_identity_id_fkey" FOREIGN KEY ("identity_id") REFERENCES "public"."school_admin_identity_registry"("id") ON DELETE CASCADE;


--
-- Name: school_admin_identity_registry school_admin_identity_registry_application_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_admin_identity_registry"
    ADD CONSTRAINT "school_admin_identity_registry_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "public"."school_admin_applications"("id") ON DELETE CASCADE;


--
-- Name: school_admin_identity_registry school_admin_identity_registry_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_admin_identity_registry"
    ADD CONSTRAINT "school_admin_identity_registry_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;


--
-- Name: school_invitations school_invitations_invited_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_invitations"
    ADD CONSTRAINT "school_invitations_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;


--
-- Name: school_invitations school_invitations_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_invitations"
    ADD CONSTRAINT "school_invitations_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE RESTRICT;


--
-- Name: school_invitations school_invitations_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_invitations"
    ADD CONSTRAINT "school_invitations_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: school_memberships school_memberships_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_memberships"
    ADD CONSTRAINT "school_memberships_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE RESTRICT;


--
-- Name: school_memberships school_memberships_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_memberships"
    ADD CONSTRAINT "school_memberships_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: school_memberships school_memberships_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_memberships"
    ADD CONSTRAINT "school_memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;


--
-- Name: school_settings school_settings_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_settings"
    ADD CONSTRAINT "school_settings_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: school_settings school_settings_updated_by_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_settings"
    ADD CONSTRAINT "school_settings_updated_by_school_id_fkey" FOREIGN KEY ("updated_by", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE RESTRICT;


--
-- Name: school_user_sessions school_user_sessions_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_user_sessions"
    ADD CONSTRAINT "school_user_sessions_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: school_user_sessions school_user_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."school_user_sessions"
    ADD CONSTRAINT "school_user_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;


--
-- Name: student_answers student_answers_attempt_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_answers"
    ADD CONSTRAINT "student_answers_attempt_id_school_id_fkey" FOREIGN KEY ("attempt_id", "school_id") REFERENCES "public"."exam_attempts"("id", "school_id") ON DELETE CASCADE;


--
-- Name: student_answers student_answers_exam_question_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_answers"
    ADD CONSTRAINT "student_answers_exam_question_id_school_id_fkey" FOREIGN KEY ("exam_question_id", "school_id") REFERENCES "public"."exam_questions"("id", "school_id") ON DELETE RESTRICT;


--
-- Name: student_answers student_answers_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_answers"
    ADD CONSTRAINT "student_answers_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: student_class_assignments student_class_assignments_class_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_class_assignments"
    ADD CONSTRAINT "student_class_assignments_class_id_school_id_fkey" FOREIGN KEY ("class_id", "school_id") REFERENCES "public"."classes"("id", "school_id") ON DELETE CASCADE;


--
-- Name: student_class_assignments student_class_assignments_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_class_assignments"
    ADD CONSTRAINT "student_class_assignments_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: student_class_assignments student_class_assignments_student_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_class_assignments"
    ADD CONSTRAINT "student_class_assignments_student_id_school_id_fkey" FOREIGN KEY ("student_id", "school_id") REFERENCES "public"."users"("id", "school_id") ON DELETE CASCADE;


--
-- Name: student_course_assignments student_course_assignments_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_course_assignments"
    ADD CONSTRAINT "student_course_assignments_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: student_course_assignments student_course_assignments_student_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_course_assignments"
    ADD CONSTRAINT "student_course_assignments_student_id_school_id_fkey" FOREIGN KEY ("student_id", "school_id") REFERENCES "public"."users"("id", "school_id") ON DELETE CASCADE;


--
-- Name: student_enrolments student_enrolments_class_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_enrolments"
    ADD CONSTRAINT "student_enrolments_class_school_fk" FOREIGN KEY ("class_id", "school_id") REFERENCES "public"."classes"("id", "school_id") ON DELETE CASCADE;


--
-- Name: student_enrolments student_enrolments_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_enrolments"
    ADD CONSTRAINT "student_enrolments_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: student_enrolments student_enrolments_student_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_enrolments"
    ADD CONSTRAINT "student_enrolments_student_school_fk" FOREIGN KEY ("student_id", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE CASCADE;


--
-- Name: student_invitations student_invitations_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_invitations"
    ADD CONSTRAINT "student_invitations_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: student_password_reset_codes student_password_reset_codes_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_password_reset_codes"
    ADD CONSTRAINT "student_password_reset_codes_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE RESTRICT;


--
-- Name: student_password_reset_codes student_password_reset_codes_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_password_reset_codes"
    ADD CONSTRAINT "student_password_reset_codes_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: student_password_reset_codes student_password_reset_codes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."student_password_reset_codes"
    ADD CONSTRAINT "student_password_reset_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;


--
-- Name: subjects subjects_course_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."subjects"
    ADD CONSTRAINT "subjects_course_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE RESTRICT;


--
-- Name: teacher_assignments teacher_assignments_class_course_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_assignments"
    ADD CONSTRAINT "teacher_assignments_class_course_fk" FOREIGN KEY ("school_id", "class_id", "course_id") REFERENCES "public"."class_courses"("school_id", "class_id", "course_id") ON DELETE RESTRICT;


--
-- Name: teacher_assignments teacher_assignments_class_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_assignments"
    ADD CONSTRAINT "teacher_assignments_class_school_fk" FOREIGN KEY ("class_id", "school_id") REFERENCES "public"."classes"("id", "school_id") ON DELETE CASCADE;


--
-- Name: teacher_assignments teacher_assignments_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_assignments"
    ADD CONSTRAINT "teacher_assignments_school_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: teacher_assignments teacher_assignments_subject_course_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_assignments"
    ADD CONSTRAINT "teacher_assignments_subject_course_fk" FOREIGN KEY ("subject_id", "course_id") REFERENCES "public"."subjects"("id", "course_id") ON DELETE RESTRICT;


--
-- Name: teacher_assignments teacher_assignments_teacher_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_assignments"
    ADD CONSTRAINT "teacher_assignments_teacher_id_fkey" FOREIGN KEY ("teacher_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;


--
-- Name: teacher_assignments teacher_assignments_teacher_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_assignments"
    ADD CONSTRAINT "teacher_assignments_teacher_school_fk" FOREIGN KEY ("teacher_id", "school_id") REFERENCES "public"."school_memberships"("user_id", "school_id") ON DELETE CASCADE;


--
-- Name: teacher_sessions teacher_sessions_teacher_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_sessions"
    ADD CONSTRAINT "teacher_sessions_teacher_id_fkey" FOREIGN KEY ("teacher_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;


--
-- Name: teacher_subject_assignments teacher_subject_assignments_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_subject_assignments"
    ADD CONSTRAINT "teacher_subject_assignments_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: teacher_subject_assignments teacher_subject_assignments_teacher_id_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."teacher_subject_assignments"
    ADD CONSTRAINT "teacher_subject_assignments_teacher_id_school_id_fkey" FOREIGN KEY ("teacher_id", "school_id") REFERENCES "public"."users"("id", "school_id") ON DELETE CASCADE;


--
-- Name: timetable_entries timetable_entries_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."timetable_entries"
    ADD CONSTRAINT "timetable_entries_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: timetable_entries timetable_entry_class_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."timetable_entries"
    ADD CONSTRAINT "timetable_entry_class_school_fk" FOREIGN KEY ("class_id", "school_id") REFERENCES "public"."classes"("id", "school_id") ON DELETE CASCADE;


--
-- Name: timetable_entries timetable_entry_creator_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."timetable_entries"
    ADD CONSTRAINT "timetable_entry_creator_school_fk" FOREIGN KEY ("created_by", "school_id") REFERENCES "public"."users"("id", "school_id") ON DELETE RESTRICT;


--
-- Name: timetable_entries timetable_entry_teacher_school_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."timetable_entries"
    ADD CONSTRAINT "timetable_entry_teacher_school_fk" FOREIGN KEY ("teacher_id", "school_id") REFERENCES "public"."users"("id", "school_id") ON DELETE CASCADE;


--
-- Name: user_access_permissions user_access_permissions_granted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."user_access_permissions"
    ADD CONSTRAINT "user_access_permissions_granted_by_fkey" FOREIGN KEY ("granted_by") REFERENCES "public"."platform_admins"("id");


--
-- Name: user_access_permissions user_access_permissions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."user_access_permissions"
    ADD CONSTRAINT "user_access_permissions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;


--
-- Name: user_permission_overrides user_permission_overrides_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."user_permission_overrides"
    ADD CONSTRAINT "user_permission_overrides_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;


--
-- Name: user_permission_overrides user_permission_overrides_permission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."user_permission_overrides"
    ADD CONSTRAINT "user_permission_overrides_permission_id_fkey" FOREIGN KEY ("permission_id") REFERENCES "public"."permissions"("id") ON DELETE CASCADE;


--
-- Name: user_permission_overrides user_permission_overrides_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."user_permission_overrides"
    ADD CONSTRAINT "user_permission_overrides_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE CASCADE;


--
-- Name: user_permission_overrides user_permission_overrides_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."user_permission_overrides"
    ADD CONSTRAINT "user_permission_overrides_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;


--
-- Name: user_profiles user_profiles_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."user_profiles"
    ADD CONSTRAINT "user_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;


--
-- Name: users users_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."users"
    ADD CONSTRAINT "users_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;


--
-- Name: users users_school_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."users"
    ADD CONSTRAINT "users_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE RESTRICT;


--
-- Name: academic_years; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."academic_years" ENABLE ROW LEVEL SECURITY;

--
-- Name: assignment_grades; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."assignment_grades" ENABLE ROW LEVEL SECURITY;

--
-- Name: assignment_submissions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."assignment_submissions" ENABLE ROW LEVEL SECURITY;

--
-- Name: assignments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."assignments" ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_logs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."audit_logs" ENABLE ROW LEVEL SECURITY;

--
-- Name: auth_sessions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."auth_sessions" ENABLE ROW LEVEL SECURITY;

--
-- Name: class_courses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."class_courses" ENABLE ROW LEVEL SECURITY;

--
-- Name: class_courses class_courses_school_admin_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "class_courses_school_admin_delete" ON "public"."class_courses" FOR DELETE TO "kidstech_app", "app_api" USING ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.courses.edit'::"text")));


--
-- Name: class_courses class_courses_school_admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "class_courses_school_admin_insert" ON "public"."class_courses" FOR INSERT TO "kidstech_app", "app_api" WITH CHECK ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.courses.edit'::"text")));


--
-- Name: class_courses class_courses_school_admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "class_courses_school_admin_update" ON "public"."class_courses" FOR UPDATE TO "kidstech_app", "app_api" USING ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.courses.edit'::"text"))) WITH CHECK ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.courses.edit'::"text")));


--
-- Name: class_courses class_courses_scoped_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "class_courses_scoped_select" ON "public"."class_courses" FOR SELECT TO "kidstech_app", "app_api" USING (((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND ("app"."has_current_permission"('academics.view'::"text") OR "app"."has_current_permission"('academics.courses.edit'::"text") OR "app"."has_current_permission"('academics.assign_teachers'::"text"))) OR (("app"."current_role_key"() = 'student'::"text") AND (("status")::"text" = 'active'::"text") AND ("app"."has_current_permission"('student.courses.view'::"text") OR "app"."has_current_permission"('student.timetable.view'::"text")) AND (EXISTS ( SELECT 1
   FROM "public"."student_enrolments" "enrolment"
  WHERE (("enrolment"."school_id" = "class_courses"."school_id") AND ("enrolment"."class_id" = "class_courses"."class_id") AND ("enrolment"."student_id" = "app"."current_user_id"()) AND (("enrolment"."status")::"text" = 'active'::"text"))))) OR (("app"."current_role_key"() = 'teacher'::"text") AND ("school_id" = "app"."current_school_id"()) AND (("status")::"text" = 'active'::"text") AND "app"."has_current_permission"('teacher.subjects.view'::"text") AND (EXISTS ( SELECT 1
   FROM "public"."teacher_assignments" "assignment"
  WHERE (("assignment"."teacher_id" = "app"."current_user_id"()) AND ("assignment"."school_id" = "class_courses"."school_id") AND (("assignment"."role_type")::"text" = 'subject_teacher'::"text") AND ("assignment"."course_id" = "class_courses"."course_id") AND (("assignment"."class_id" IS NULL) OR ("assignment"."class_id" = "class_courses"."class_id"))))))));


--
-- Name: class_teacher_assignments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."class_teacher_assignments" ENABLE ROW LEVEL SECURITY;

--
-- Name: class_teacher_assignments class_teacher_assignments_school_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "class_teacher_assignments_school_isolation" ON "public"."class_teacher_assignments" USING (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid")) WITH CHECK (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid"));


--
-- Name: classes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."classes" ENABLE ROW LEVEL SECURITY;

--
-- Name: classes classes_school_admin_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "classes_school_admin_delete" ON "public"."classes" FOR DELETE TO "kidstech_app", "app_api" USING ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.classes.delete'::"text")));


--
-- Name: classes classes_school_admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "classes_school_admin_insert" ON "public"."classes" FOR INSERT TO "kidstech_app", "app_api" WITH CHECK ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.classes.create'::"text")));


--
-- Name: classes classes_school_admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "classes_school_admin_update" ON "public"."classes" FOR UPDATE TO "kidstech_app", "app_api" USING ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.classes.edit'::"text"))) WITH CHECK ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.classes.edit'::"text")));


--
-- Name: classes classes_scoped_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "classes_scoped_select" ON "public"."classes" FOR SELECT TO "kidstech_app", "app_api" USING (((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND ("app"."has_current_permission"('academics.view'::"text") OR "app"."has_current_permission"('academics.classes.create'::"text") OR "app"."has_current_permission"('academics.classes.edit'::"text") OR "app"."has_current_permission"('academics.classes.delete'::"text") OR "app"."has_current_permission"('academics.assign_students'::"text") OR "app"."has_current_permission"('academics.assign_teachers'::"text") OR "app"."has_current_permission"('academics.courses.edit'::"text"))) OR (("app"."current_role_key"() = 'teacher'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND (EXISTS ( SELECT 1
   FROM "public"."teacher_assignments" "assignment"
  WHERE (("assignment"."school_id" = "classes"."school_id") AND ("assignment"."teacher_id" = "app"."current_user_id"()) AND (((("assignment"."role_type")::"text" = 'class_teacher'::"text") AND ("assignment"."class_id" = "classes"."id") AND "app"."has_current_permission"('teacher.class.view'::"text")) OR ((("assignment"."role_type")::"text" = 'subject_teacher'::"text") AND (("assignment"."class_id" = "classes"."id") OR (("assignment"."class_id" IS NULL) AND (EXISTS ( SELECT 1
           FROM "public"."class_courses" "allocation"
          WHERE (("allocation"."school_id" = "classes"."school_id") AND ("allocation"."class_id" = "classes"."id") AND ("allocation"."course_id" = "assignment"."course_id") AND (("allocation"."status")::"text" = 'active'::"text")))))) AND "app"."has_current_permission"('teacher.subjects.view'::"text"))))))) OR (("app"."current_role_key"() = 'student'::"text") AND "app"."has_current_permission"('student.timetable.view'::"text") AND (EXISTS ( SELECT 1
   FROM "public"."student_enrolments" "enrolment"
  WHERE (("enrolment"."school_id" = "classes"."school_id") AND ("enrolment"."class_id" = "classes"."id") AND ("enrolment"."student_id" = "app"."current_user_id"()) AND (("enrolment"."status")::"text" = 'active'::"text")))))));


--
-- Name: conversation_participants; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."conversation_participants" ENABLE ROW LEVEL SECURITY;

--
-- Name: conversation_participants conversation_participants_creator_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "conversation_participants_creator_insert" ON "public"."conversation_participants" FOR INSERT TO "kidstech_app", "kidstech_platform", "app_api" WITH CHECK (("app"."is_current_conversation_creator"("conversation_id", "school_id") AND "app"."is_active_school_participant"("school_id", "participant_id", ("participant_type")::"text")));


--
-- Name: conversation_participants conversation_participants_member_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "conversation_participants_member_select" ON "public"."conversation_participants" FOR SELECT TO "kidstech_app", "kidstech_platform", "app_api" USING (("app"."is_current_conversation_participant"("conversation_id", "school_id") AND ("app"."has_platform_school_permission"("school_id", 'platform.school.access'::"text") OR (("app"."current_role_key"() = ANY (ARRAY['student'::"text", 'teacher'::"text", 'school_admin'::"text"])) AND ("app"."has_current_permission"('messages.view'::"text") OR "app"."has_current_permission"('messages.manage'::"text") OR ((("participant_type")::"text" = "app"."current_role_key"()) AND ("participant_id" = "app"."current_user_id"()) AND "app"."has_current_permission"('messages.send'::"text")))))));


--
-- Name: conversation_participants conversation_participants_own_state_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "conversation_participants_own_state_update" ON "public"."conversation_participants" FOR UPDATE TO "kidstech_app", "kidstech_platform", "app_api" USING (("app"."is_current_conversation_participant"("conversation_id", "school_id") AND ("participant_id" = "app"."current_user_id"()) AND (((("participant_type")::"text" = 'platform_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."has_platform_school_permission"("school_id", 'platform.school.access'::"text")) OR ((("participant_type")::"text" = "app"."current_role_key"()) AND ("app"."current_role_key"() = ANY (ARRAY['student'::"text", 'teacher'::"text", 'school_admin'::"text"])) AND ("app"."has_current_permission"('messages.view'::"text") OR "app"."has_current_permission"('messages.manage'::"text")))))) WITH CHECK (("app"."is_current_conversation_participant"("conversation_id", "school_id") AND ("participant_id" = "app"."current_user_id"()) AND (((("participant_type")::"text" = 'platform_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."has_platform_school_permission"("school_id", 'platform.school.access'::"text")) OR ((("participant_type")::"text" = "app"."current_role_key"()) AND ("app"."current_role_key"() = ANY (ARRAY['student'::"text", 'teacher'::"text", 'school_admin'::"text"])) AND ("app"."has_current_permission"('messages.view'::"text") OR "app"."has_current_permission"('messages.manage'::"text"))))));


--
-- Name: conversations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."conversations" ENABLE ROW LEVEL SECURITY;

--
-- Name: conversations conversations_participant_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "conversations_participant_insert" ON "public"."conversations" FOR INSERT TO "kidstech_app", "kidstech_platform", "app_api" WITH CHECK ((("created_by_id" = "app"."current_user_id"()) AND (((("created_by_type")::"text" = 'platform_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."has_platform_school_permission"("school_id", 'platform.school.access'::"text")) OR ((("created_by_type")::"text" = ANY ((ARRAY['student'::character varying, 'teacher'::character varying, 'school_admin'::character varying])::"text"[])) AND (("created_by_type")::"text" = "app"."current_role_key"()) AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('messages.send'::"text")))));


--
-- Name: conversations conversations_participant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "conversations_participant_select" ON "public"."conversations" FOR SELECT TO "kidstech_app", "kidstech_platform", "app_api" USING ((("app"."is_current_conversation_participant"("id", "school_id") AND ("app"."has_platform_school_permission"("school_id", 'platform.school.access'::"text") OR (("app"."current_role_key"() = ANY (ARRAY['student'::"text", 'teacher'::"text", 'school_admin'::"text"])) AND ("app"."has_current_permission"('messages.view'::"text") OR "app"."has_current_permission"('messages.send'::"text"))))) OR ("app"."is_current_conversation_creator"("id", "school_id") AND ("app"."has_platform_school_permission"("school_id", 'platform.school.access'::"text") OR (("app"."current_role_key"() = ANY (ARRAY['student'::"text", 'teacher'::"text", 'school_admin'::"text"])) AND "app"."has_current_permission"('messages.send'::"text"))))));


--
-- Name: conversations conversations_participant_touch; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "conversations_participant_touch" ON "public"."conversations" FOR UPDATE TO "kidstech_app", "kidstech_platform", "app_api" USING (("app"."is_current_conversation_participant"("id", "school_id") AND ("app"."has_platform_school_permission"("school_id", 'platform.school.access'::"text") OR (("app"."current_role_key"() = ANY (ARRAY['student'::"text", 'teacher'::"text", 'school_admin'::"text"])) AND "app"."has_current_permission"('messages.send'::"text"))))) WITH CHECK (("app"."is_current_conversation_participant"("id", "school_id") AND ("app"."has_platform_school_permission"("school_id", 'platform.school.access'::"text") OR (("app"."current_role_key"() = ANY (ARRAY['student'::"text", 'teacher'::"text", 'school_admin'::"text"])) AND "app"."has_current_permission"('messages.send'::"text")))));


--
-- Name: exam_attempts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."exam_attempts" ENABLE ROW LEVEL SECURITY;

--
-- Name: exam_questions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."exam_questions" ENABLE ROW LEVEL SECURITY;

--
-- Name: examinations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."examinations" ENABLE ROW LEVEL SECURITY;

--
-- Name: file_assets; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."file_assets" ENABLE ROW LEVEL SECURITY;

--
-- Name: learning_materials; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."learning_materials" ENABLE ROW LEVEL SECURITY;

--
-- Name: messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."messages" ENABLE ROW LEVEL SECURITY;

--
-- Name: messages messages_participant_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "messages_participant_insert" ON "public"."messages" FOR INSERT TO "kidstech_app", "kidstech_platform", "app_api" WITH CHECK ((("sender_id" = "app"."current_user_id"()) AND "app"."is_current_conversation_participant"("conversation_id", "school_id") AND (((("sender_type")::"text" = 'platform_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."has_platform_school_permission"("school_id", 'platform.school.access'::"text")) OR ((("sender_type")::"text" = ANY ((ARRAY['student'::character varying, 'teacher'::character varying, 'school_admin'::character varying])::"text"[])) AND (("sender_type")::"text" = "app"."current_role_key"()) AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('messages.send'::"text")))));


--
-- Name: messages messages_participant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "messages_participant_select" ON "public"."messages" FOR SELECT TO "kidstech_app", "kidstech_platform", "app_api" USING (("app"."is_current_conversation_participant"("conversation_id", "school_id") AND ("app"."has_platform_school_permission"("school_id", 'platform.school.access'::"text") OR (("app"."current_role_key"() = ANY (ARRAY['student'::"text", 'teacher'::"text", 'school_admin'::"text"])) AND "app"."has_current_permission"('messages.view'::"text")) OR ((("sender_type")::"text" = "app"."current_role_key"()) AND ("sender_id" = "app"."current_user_id"()) AND "app"."has_current_permission"('messages.send'::"text")))));


--
-- Name: notifications; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."notifications" ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_logs p_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_admin_all" ON "public"."audit_logs" FOR SELECT TO "kidstech_app", "app_api" USING (((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"())) OR (("app"."current_role_key"() = 'platform_admin'::"text") AND "app"."has_platform_permission"('platform.audit.view'::"text"))));


--
-- Name: roles p_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_admin_all" ON "public"."roles" TO "kidstech_app", "app_api" USING (((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"())) OR (("app"."current_role_key"() = 'platform_admin'::"text") AND ("school_id" IS NULL)))) WITH CHECK (((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"())) OR (("app"."current_role_key"() = 'platform_admin'::"text") AND ("school_id" IS NULL))));


--
-- Name: school_invitations p_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_admin_all" ON "public"."school_invitations" TO "kidstech_app", "app_api" USING (((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"())) OR (("app"."current_role_key"() = 'platform_admin'::"text") AND ("school_id" IS NULL)))) WITH CHECK (((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"())) OR (("app"."current_role_key"() = 'platform_admin'::"text") AND ("school_id" IS NULL))));


--
-- Name: school_memberships p_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_admin_all" ON "public"."school_memberships" TO "kidstech_app", "app_api" USING (((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"())) OR (("app"."current_role_key"() = 'platform_admin'::"text") AND ("school_id" IS NULL)))) WITH CHECK (((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"())) OR (("app"."current_role_key"() = 'platform_admin'::"text") AND ("school_id" IS NULL))));


--
-- Name: user_permission_overrides p_admin_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_admin_all" ON "public"."user_permission_overrides" TO "kidstech_app", "app_api" USING (((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"())) OR (("app"."current_role_key"() = 'platform_admin'::"text") AND ("school_id" IS NULL)))) WITH CHECK (((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"())) OR (("app"."current_role_key"() = 'platform_admin'::"text") AND ("school_id" IS NULL))));


--
-- Name: auth_sessions p_auth_session_platform_self; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_auth_session_platform_self" ON "public"."auth_sessions" FOR UPDATE TO "kidstech_platform" USING (("user_id" = "app"."current_user_id"())) WITH CHECK (("user_id" = "app"."current_user_id"()));


--
-- Name: auth_sessions p_auth_session_self; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_auth_session_self" ON "public"."auth_sessions" TO "kidstech_app", "app_api" USING (("user_id" = "app"."current_user_id"())) WITH CHECK (("user_id" = "app"."current_user_id"()));


--
-- Name: roles p_platform_global_roles; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_platform_global_roles" ON "public"."roles" FOR SELECT TO "kidstech_platform" USING (("school_id" IS NULL));


--
-- Name: school_memberships p_platform_membership_self; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_platform_membership_self" ON "public"."school_memberships" FOR SELECT TO "kidstech_platform" USING (("user_id" = "app"."current_user_id"()));


--
-- Name: school_memberships p_registration; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_registration" ON "public"."school_memberships" FOR INSERT TO "kidstech_app", "app_api" WITH CHECK ((("school_id" = "app"."current_school_id"()) AND ("app"."current_user_id"() IS NULL) AND "app"."is_registration_membership_valid"("user_id", "school_id", "role_id", "status")));


--
-- Name: school_memberships p_school_admin_memberships_directory; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_school_admin_memberships_directory" ON "public"."school_memberships" FOR SELECT TO "kidstech_app", "app_api" USING ((("school_id" = "app"."current_school_id"()) AND ("app"."current_role_key"() = 'school_admin'::"text") AND (EXISTS ( SELECT 1
   FROM "public"."roles" "role"
  WHERE (("role"."id" = "school_memberships"."role_id") AND ((("role"."key" = 'student'::"text") AND ("app"."has_current_permission"('students.view'::"text") OR "app"."has_current_permission"('academics.assign_students'::"text"))) OR (("role"."key" = 'teacher'::"text") AND "app"."has_current_permission"('academics.assign_teachers'::"text"))))))));


--
-- Name: audit_logs p_tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_tenant" ON "public"."audit_logs" FOR INSERT TO "kidstech_app", "app_api" WITH CHECK ((("school_id" = "app"."current_school_id"()) AND ("actor_user_id" = "app"."current_user_id"()) AND "app"."is_member_of"("school_id")));


--
-- Name: roles p_tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_tenant" ON "public"."roles" FOR SELECT TO "kidstech_app", "app_api" USING ((("school_id" IS NULL) OR "app"."is_member_of"("school_id")));


--
-- Name: school_invitations p_tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_tenant" ON "public"."school_invitations" TO "kidstech_app", "app_api" USING (false) WITH CHECK (false);


--
-- Name: school_memberships p_tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_tenant" ON "public"."school_memberships" FOR SELECT TO "kidstech_app", "app_api" USING (("user_id" = "app"."current_user_id"()));


--
-- Name: user_permission_overrides p_tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_tenant" ON "public"."user_permission_overrides" FOR SELECT TO "kidstech_app", "app_api" USING ((("user_id" = "app"."current_user_id"()) AND (("school_id" IS NULL) OR ("school_id" = "app"."current_school_id"()))));


--
-- Name: user_profiles p_user_profile_self; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_user_profile_self" ON "public"."user_profiles" TO "kidstech_app", "app_api" USING (("user_id" = "app"."current_user_id"())) WITH CHECK (("user_id" = "app"."current_user_id"()));


--
-- Name: users p_users_message_directory; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_users_message_directory" ON "public"."users" FOR SELECT TO "kidstech_app", "app_api" USING ((("school_id" = "app"."current_school_id"()) AND ("app"."has_current_permission"('messages.view'::"text") OR "app"."has_current_permission"('messages.send'::"text"))));


--
-- Name: users p_users_platform_admin_provisioning; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_users_platform_admin_provisioning" ON "public"."users" FOR SELECT TO "kidstech_platform" USING (((("role")::"text" = 'school_admin'::"text") AND (NOT ("school_id" IS DISTINCT FROM "app"."current_school_id"())) AND (EXISTS ( SELECT 1
   FROM "public"."platform_admins" "admin"
  WHERE (("admin"."id" = "app"."current_user_id"()) AND (("admin"."status")::"text" = 'active'::"text") AND ("admin"."is_super_admin" = true))))));


--
-- Name: users p_users_platform_admin_provisioning_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_users_platform_admin_provisioning_insert" ON "public"."users" FOR INSERT TO "kidstech_platform" WITH CHECK (((("role")::"text" = 'school_admin'::"text") AND (NOT ("school_id" IS DISTINCT FROM "app"."current_school_id"())) AND (EXISTS ( SELECT 1
   FROM "public"."platform_admins" "admin"
  WHERE (("admin"."id" = "app"."current_user_id"()) AND (("admin"."status")::"text" = 'active'::"text") AND ("admin"."is_super_admin" = true))))));


--
-- Name: users p_users_platform_identity_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_users_platform_identity_update" ON "public"."users" FOR UPDATE TO "kidstech_platform" USING ((("id" = "app"."current_user_id"()) AND (("role")::"text" = 'platform_admin'::"text") AND ("school_id" IS NULL))) WITH CHECK ((("id" = "app"."current_user_id"()) AND (("role")::"text" = 'platform_admin'::"text") AND ("school_id" IS NULL)));


--
-- Name: users p_users_platform_school; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_users_platform_school" ON "public"."users" FOR SELECT TO "kidstech_platform" USING ((("id" = "app"."current_user_id"()) OR (("school_id" = "app"."current_school_id"()) AND "app"."has_platform_school_permission"("school_id", 'platform.school.access'::"text"))));


--
-- Name: users p_users_registration; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_users_registration" ON "public"."users" FOR INSERT TO "kidstech_app", "app_api" WITH CHECK ((("app"."current_user_id"() IS NULL) AND ("school_id" = "app"."current_school_id"()) AND (("role")::"text" = 'student'::"text") AND (("status")::"text" = 'active'::"text") AND (EXISTS ( SELECT 1
   FROM "public"."schools" "school"
  WHERE (("school"."id" = "users"."school_id") AND (("school"."status")::"text" = 'active'::"text") AND ("school"."registration_enabled" = true))))));


--
-- Name: users p_users_school_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_users_school_admin" ON "public"."users" TO "kidstech_app", "app_api" USING ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()))) WITH CHECK ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"())));


--
-- Name: users p_users_self; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_users_self" ON "public"."users" TO "kidstech_app", "app_api" USING (("id" = "app"."current_user_id"())) WITH CHECK (("id" = "app"."current_user_id"()));


--
-- Name: users p_users_student_timetable_teacher_directory; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_users_student_timetable_teacher_directory" ON "public"."users" FOR SELECT TO "kidstech_app", "app_api" USING ((("app"."current_role_key"() = 'student'::"text") AND "app"."has_current_permission"('student.timetable.view'::"text") AND ("school_id" = "app"."current_school_id"()) AND (("role")::"text" = 'teacher'::"text") AND (("status")::"text" = 'active'::"text") AND (EXISTS ( SELECT 1
   FROM ("public"."student_enrolments" "enrolment"
     JOIN "public"."timetable_entries" "entry" ON ((("entry"."school_id" = "enrolment"."school_id") AND ("entry"."class_id" = "enrolment"."class_id") AND (("entry"."status")::"text" = 'published'::"text"))))
  WHERE (("enrolment"."school_id" = "app"."current_school_id"()) AND ("enrolment"."student_id" = "app"."current_user_id"()) AND (("enrolment"."status")::"text" = 'active'::"text") AND ("entry"."teacher_id" = "users"."id"))))));


--
-- Name: users p_users_teacher_registration; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_users_teacher_registration" ON "public"."users" FOR INSERT TO "kidstech_app", "app_api" WITH CHECK ((("app"."current_user_id"() IS NULL) AND ("school_id" = "app"."current_school_id"()) AND (("role")::"text" = 'teacher'::"text") AND (("status")::"text" = 'pending_approval'::"text") AND ("google_sub" IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM "public"."schools" "school"
  WHERE (("school"."id" = "users"."school_id") AND (("school"."status")::"text" = 'active'::"text"))))));


--
-- Name: users p_users_teacher_students; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "p_users_teacher_students" ON "public"."users" FOR SELECT TO "kidstech_app", "app_api" USING ((("id" = "app"."current_user_id"()) OR (("app"."current_role_key"() = 'teacher'::"text") AND "app"."has_current_permission"('teacher.class.view'::"text") AND ("school_id" = "app"."current_school_id"()) AND (EXISTS ( SELECT 1
   FROM ("public"."teacher_assignments" "assignment"
     JOIN "public"."student_enrolments" "enrolment" ON ((("enrolment"."school_id" = "assignment"."school_id") AND ("enrolment"."class_id" = "assignment"."class_id") AND (("enrolment"."status")::"text" = 'active'::"text"))))
  WHERE (("assignment"."teacher_id" = "app"."current_user_id"()) AND ("assignment"."school_id" = "app"."current_school_id"()) AND ("assignment"."class_id" IS NOT NULL) AND ("enrolment"."student_id" = "users"."id")))))));


--
-- Name: question_banks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."question_banks" ENABLE ROW LEVEL SECURITY;

--
-- Name: question_options; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."question_options" ENABLE ROW LEVEL SECURITY;

--
-- Name: questions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."questions" ENABLE ROW LEVEL SECURITY;

--
-- Name: report_card_subjects; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."report_card_subjects" ENABLE ROW LEVEL SECURITY;

--
-- Name: report_cards; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."report_cards" ENABLE ROW LEVEL SECURITY;

--
-- Name: result_records; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."result_records" ENABLE ROW LEVEL SECURITY;

--
-- Name: roles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."roles" ENABLE ROW LEVEL SECURITY;

--
-- Name: school_admin_applications; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."school_admin_applications" ENABLE ROW LEVEL SECURITY;

--
-- Name: school_admin_applications school_admin_applications_platform_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "school_admin_applications_platform_access" ON "public"."school_admin_applications" USING (true) WITH CHECK (true);


--
-- Name: school_admin_identity_phone_keys; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."school_admin_identity_phone_keys" ENABLE ROW LEVEL SECURITY;

--
-- Name: school_admin_identity_phone_keys school_admin_identity_phone_keys_platform_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "school_admin_identity_phone_keys_platform_access" ON "public"."school_admin_identity_phone_keys" USING (true) WITH CHECK (true);


--
-- Name: school_admin_identity_registry; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."school_admin_identity_registry" ENABLE ROW LEVEL SECURITY;

--
-- Name: school_admin_identity_registry school_admin_identity_registry_platform_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "school_admin_identity_registry_platform_access" ON "public"."school_admin_identity_registry" USING (true) WITH CHECK (true);


--
-- Name: school_invitations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."school_invitations" ENABLE ROW LEVEL SECURITY;

--
-- Name: school_memberships; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."school_memberships" ENABLE ROW LEVEL SECURITY;

--
-- Name: school_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."school_settings" ENABLE ROW LEVEL SECURITY;

--
-- Name: school_user_sessions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."school_user_sessions" ENABLE ROW LEVEL SECURITY;

--
-- Name: school_user_sessions school_user_sessions_school_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "school_user_sessions_school_isolation" ON "public"."school_user_sessions" USING ((("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid") OR (("school_id" IS NULL) AND (EXISTS ( SELECT 1
   FROM "public"."users" "account"
  WHERE (("account"."id" = "school_user_sessions"."user_id") AND (("account"."role")::"text" = 'school_admin'::"text") AND ("account"."school_id" IS NULL))))))) WITH CHECK ((("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid") OR (("school_id" IS NULL) AND (EXISTS ( SELECT 1
   FROM "public"."users" "account"
  WHERE (("account"."id" = "school_user_sessions"."user_id") AND (("account"."role")::"text" = 'school_admin'::"text") AND ("account"."school_id" IS NULL)))))));


--
-- Name: student_answers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."student_answers" ENABLE ROW LEVEL SECURITY;

--
-- Name: student_class_assignments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."student_class_assignments" ENABLE ROW LEVEL SECURITY;

--
-- Name: student_class_assignments student_class_assignments_school_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "student_class_assignments_school_isolation" ON "public"."student_class_assignments" USING (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid")) WITH CHECK (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid"));


--
-- Name: student_course_assignments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."student_course_assignments" ENABLE ROW LEVEL SECURITY;

--
-- Name: student_course_assignments student_course_assignments_school_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "student_course_assignments_school_isolation" ON "public"."student_course_assignments" USING (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid")) WITH CHECK (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid"));


--
-- Name: student_enrolments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."student_enrolments" ENABLE ROW LEVEL SECURITY;

--
-- Name: student_enrolments student_enrolments_school_admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "student_enrolments_school_admin_insert" ON "public"."student_enrolments" FOR INSERT TO "kidstech_app", "app_api" WITH CHECK ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.assign_students'::"text")));


--
-- Name: student_enrolments student_enrolments_school_admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "student_enrolments_school_admin_update" ON "public"."student_enrolments" FOR UPDATE TO "kidstech_app", "app_api" USING ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.assign_students'::"text"))) WITH CHECK ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.assign_students'::"text")));


--
-- Name: student_enrolments student_enrolments_scoped_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "student_enrolments_scoped_select" ON "public"."student_enrolments" FOR SELECT TO "kidstech_app", "app_api" USING (((("app"."current_role_key"() = 'student'::"text") AND ("student_id" = "app"."current_user_id"()) AND ("school_id" = "app"."current_school_id"()) AND (("status")::"text" = 'active'::"text") AND ("app"."has_current_permission"('student.courses.view'::"text") OR "app"."has_current_permission"('student.timetable.view'::"text"))) OR (("app"."current_role_key"() = 'teacher'::"text") AND ("school_id" = "app"."current_school_id"()) AND (("status")::"text" = 'active'::"text") AND "app"."has_current_permission"('teacher.class.view'::"text") AND (EXISTS ( SELECT 1
   FROM "public"."teacher_assignments" "assignment"
  WHERE (("assignment"."teacher_id" = "app"."current_user_id"()) AND ("assignment"."school_id" = "student_enrolments"."school_id") AND (("assignment"."role_type")::"text" = 'class_teacher'::"text") AND ("assignment"."class_id" = "student_enrolments"."class_id"))))) OR (("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND ("app"."has_current_permission"('students.view'::"text") OR "app"."has_current_permission"('academics.assign_students'::"text")))));


--
-- Name: student_invitations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."student_invitations" ENABLE ROW LEVEL SECURITY;

--
-- Name: student_invitations student_invitations_school_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "student_invitations_school_isolation" ON "public"."student_invitations" USING (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid")) WITH CHECK (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid"));


--
-- Name: student_password_reset_codes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."student_password_reset_codes" ENABLE ROW LEVEL SECURITY;

--
-- Name: student_password_reset_codes student_password_reset_codes_school_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "student_password_reset_codes_school_isolation" ON "public"."student_password_reset_codes" USING (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid")) WITH CHECK (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid"));


--
-- Name: teacher_assignments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."teacher_assignments" ENABLE ROW LEVEL SECURITY;

--
-- Name: teacher_assignments teacher_assignments_school_admin_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "teacher_assignments_school_admin_delete" ON "public"."teacher_assignments" FOR DELETE TO "kidstech_app", "app_api" USING ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.assign_teachers'::"text")));


--
-- Name: teacher_assignments teacher_assignments_school_admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "teacher_assignments_school_admin_insert" ON "public"."teacher_assignments" FOR INSERT TO "kidstech_app", "app_api" WITH CHECK ((("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.assign_teachers'::"text")));


--
-- Name: teacher_assignments teacher_assignments_scoped_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "teacher_assignments_scoped_select" ON "public"."teacher_assignments" FOR SELECT TO "kidstech_app", "app_api" USING (((("app"."current_role_key"() = 'teacher'::"text") AND ("teacher_id" = "app"."current_user_id"()) AND ("school_id" = "app"."current_school_id"()) AND (((("role_type")::"text" = 'class_teacher'::"text") AND "app"."has_current_permission"('teacher.class.view'::"text")) OR ((("role_type")::"text" = 'subject_teacher'::"text") AND "app"."has_current_permission"('teacher.subjects.view'::"text")))) OR (("app"."current_role_key"() = 'school_admin'::"text") AND ("school_id" = "app"."current_school_id"()) AND "app"."is_member_of"("school_id") AND "app"."has_current_permission"('academics.assign_teachers'::"text"))));


--
-- Name: teacher_subject_assignments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."teacher_subject_assignments" ENABLE ROW LEVEL SECURITY;

--
-- Name: teacher_subject_assignments teacher_subject_assignments_school_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "teacher_subject_assignments_school_isolation" ON "public"."teacher_subject_assignments" USING (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid")) WITH CHECK (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid"));


--
-- Name: timetable_entries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."timetable_entries" ENABLE ROW LEVEL SECURITY;

--
-- Name: timetable_entries timetable_entries_school_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "timetable_entries_school_isolation" ON "public"."timetable_entries" USING (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid")) WITH CHECK (("school_id" = (NULLIF("current_setting"('app.current_school_id'::"text", true), ''::"text"))::"uuid"));


--
-- Name: user_permission_overrides; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."user_permission_overrides" ENABLE ROW LEVEL SECURITY;

--
-- Name: user_profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."user_profiles" ENABLE ROW LEVEL SECURITY;

--
-- Name: users; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."users" ENABLE ROW LEVEL SECURITY;

--
-- Name: users users_unassigned_teacher_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "users_unassigned_teacher_access" ON "public"."users" USING ((("school_id" IS NULL) AND (("role")::"text" = 'teacher'::"text"))) WITH CHECK ((("school_id" IS NULL) AND (("role")::"text" = 'teacher'::"text")));


--

--
-- Name: list_platform_catalogue_subjects(); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION "app"."list_platform_catalogue_subjects"() RETURNS TABLE("id" "uuid", "course_id" "uuid", "name" "text", "subject_code" "text", "course_name" "text")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
    AS $function$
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
$function$;


ALTER FUNCTION "app"."list_platform_catalogue_subjects"() OWNER TO "app_internal";


--
-- Name: create_platform_catalogue_subject(uuid, text); Type: FUNCTION; Schema: app; Owner: app_internal
--

CREATE FUNCTION "app"."create_platform_catalogue_subject"("p_course_id" "uuid", "p_name" "text") RETURNS TABLE("id" "uuid", "course_id" "uuid", "name" "text", "subject_code" "text")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public', 'app'
    SET "row_security" TO 'off'
    AS $function$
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
$function$;


ALTER FUNCTION "app"."create_platform_catalogue_subject"("p_course_id" "uuid", "p_name" "text") OWNER TO "app_internal";


--
-- Name: FUNCTION list_platform_catalogue_subjects(); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION "app"."list_platform_catalogue_subjects"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."list_platform_catalogue_subjects"() FROM "kidstech_app";
REVOKE ALL ON FUNCTION "app"."list_platform_catalogue_subjects"() FROM "app_api";
GRANT EXECUTE ON FUNCTION "app"."list_platform_catalogue_subjects"() TO "kidstech_platform";


--
-- Name: FUNCTION create_platform_catalogue_subject(uuid, text); Type: ACL; Schema: app; Owner: app_internal
--

REVOKE ALL ON FUNCTION "app"."create_platform_catalogue_subject"("p_course_id" "uuid", "p_name" "text") FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."create_platform_catalogue_subject"("p_course_id" "uuid", "p_name" "text") FROM "kidstech_app";
REVOKE ALL ON FUNCTION "app"."create_platform_catalogue_subject"("p_course_id" "uuid", "p_name" "text") FROM "app_api";
GRANT EXECUTE ON FUNCTION "app"."create_platform_catalogue_subject"("p_course_id" "uuid", "p_name" "text") TO "kidstech_platform";


--
-- Name: TABLE subjects; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ("id", "course_id", "name", "code", "status") ON TABLE "public"."subjects" TO "app_internal";
GRANT INSERT ("course_id", "name") ON TABLE "public"."subjects" TO "app_internal";


--
-- Name: TABLE courses; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ("status") ON TABLE "public"."courses" TO "app_internal";


-- PostgreSQL database dump complete
--

\unrestrict rwBss5Knyw41WyjTGBzvHBFqUCZU3uBfrsH48yV6oVZh6jZq8dyWSc94m2NadGq

