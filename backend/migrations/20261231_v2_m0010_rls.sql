-- KidsTech Global Production Model v2
-- Stage 10/10: canonical tenant RLS and database-derived identity helpers.
-- Deliberately timestamped after legacy data-copy migrations so FORCE RLS
-- is enabled only after all existing migration-time inserts are complete.
-- Requires the DBA bootstrap to have created app_internal as NOLOGIN,
-- NOSUPERUSER, BYPASSRLS. The application role must never BYPASSRLS.
--
-- Platform Admins do not receive implicit access to every school's data.
-- They can access global rows with NULL school_id; school data access requires
-- an explicitly granted school membership. Platform-wide oversight should use
-- separately permission-checked, audited backend operations.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname = 'app_internal'
       AND rolcanlogin = FALSE
       AND rolsuper = FALSE
       AND rolbypassrls = TRUE
  ) THEN
    RAISE EXCEPTION
      'Required role app_internal is missing or unsafe. Run the DBA role bootstrap before Stage 10.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname = 'kidstech_app'
       AND rolcanlogin = TRUE
       AND rolsuper = FALSE
       AND rolbypassrls = FALSE
  ) THEN
    RAISE EXCEPTION
      'kidstech_app must be a LOGIN, NOSUPERUSER, NOBYPASSRLS application role.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_roles AS executor
     WHERE executor.rolname = current_user
       AND executor.rolsuper
  ) THEN
    RAISE EXCEPTION
      'Stage 10 must run as a PostgreSQL superuser: it transfers helper ownership and forces RLS across the tenant schema.';
  END IF;
END
$$;

-- Catch accounts created by legacy registration flows after Stage 2 but
-- before Stage 10 completed. The unique membership indexes make this safe to
-- rerun without duplicating a user's school context.
INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
SELECT account.id,
       account.school_id,
       role.id,
       CASE WHEN account.status = 'active' THEN 'active' ELSE 'suspended' END
  FROM public.users AS account
  JOIN public.roles AS role
    ON role.key = account.role
   AND role.school_id IS NULL
 WHERE account.role IN ('student', 'teacher', 'school_admin')
   AND NOT EXISTS (
     SELECT 1
       FROM public.school_memberships AS existing
      WHERE existing.user_id = account.id
        AND existing.school_id IS NOT DISTINCT FROM account.school_id
   )
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION app.current_user_id()
RETURNS UUID
LANGUAGE SQL STABLE
SET search_path = pg_catalog
AS $function$
  SELECT NULLIF(current_setting('app.current_user_id', TRUE), '')::UUID
$function$;

CREATE OR REPLACE FUNCTION app.current_school_id()
RETURNS UUID
LANGUAGE SQL STABLE
SET search_path = pg_catalog
AS $function$
  SELECT NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID
$function$;

-- Resolve role from the active database membership, never from a JWT or
-- browser-supplied role value.
CREATE OR REPLACE FUNCTION app.current_role_key()
RETURNS TEXT
LANGUAGE SQL STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION app.has_current_permission(p_permission_key TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION app.is_registration_membership_valid(
  p_user_id UUID,
  p_school_id UUID,
  p_role_id UUID,
  p_membership_status TEXT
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
      FROM public.users AS account
      JOIN public.roles AS account_role
        ON account_role.id = p_role_id
       AND account_role.key = account.role
       AND account_role.school_id IS NULL
     WHERE account.id = p_user_id
       AND account.school_id = p_school_id
       AND account.role IN ('student', 'teacher')
       AND (
         (account.status = 'active' AND p_membership_status = 'active')
         OR (account.status = 'pending_approval' AND p_membership_status = 'suspended')
       )
  )
$function$;

CREATE OR REPLACE FUNCTION app.current_email()
RETURNS TEXT
LANGUAGE SQL STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
  SELECT account.email::TEXT
    FROM public.users AS account
   WHERE account.id = app.current_user_id()
   LIMIT 1
$function$;

CREATE OR REPLACE FUNCTION app.is_member_of(p_school_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION app.is_enrolled(p_class_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.student_enrolments AS enrolment
     WHERE enrolment.student_id = app.current_user_id()
       AND enrolment.class_id = p_class_id
       AND enrolment.school_id = app.current_school_id()
       AND enrolment.status = 'active'
  )
$function$;

-- Resolve a canonical session by token hash without granting the runtime role
-- unrestricted SELECT access to auth_sessions before identity is established.
CREATE OR REPLACE FUNCTION app.resolve_auth_session(p_token_hash CHAR(64))
RETURNS TABLE (
  session_id UUID,
  user_id UUID,
  membership_id UUID,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
$function$;

-- Atomically claim a valid student reset code, update the password and
-- revoke both legacy and canonical sessions without a tenant-wide app context.
CREATE OR REPLACE FUNCTION app.reset_student_password(
  p_school_id UUID,
  p_username TEXT,
  p_code_hash CHAR(64),
  p_password_hash TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

-- Narrow unauthenticated student login lookup. The caller can retrieve
-- credentials only for one exact school + username pair in an active school.
CREATE OR REPLACE FUNCTION app.find_student_login_account(
  p_school_id UUID,
  p_username TEXT
)
RETURNS TABLE (
  id UUID,
  first_name TEXT,
  middle_name TEXT,
  last_name TEXT,
  username TEXT,
  email TEXT,
  password_hash TEXT,
  google_sub TEXT,
  auth_method TEXT,
  role TEXT,
  status TEXT
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
$function$;

-- Re-run the legacy permission backfill at the end of the staged rollout
-- to capture accounts or permission rows created after Stage 4 was applied.
INSERT INTO public.permissions (key, module, action, description)
SELECT DISTINCT entry.key,
       split_part(entry.key, '.', 1),
       reverse(split_part(reverse(entry.key), '.', 1)),
       'Preserved legacy access-control permission'
  FROM public.user_access_permissions AS access
  CROSS JOIN LATERAL jsonb_each(access.permissions) AS entry(key, value)
 WHERE jsonb_typeof(entry.value) = 'boolean'
   AND entry.key ~ '^[a-z][a-z0-9_.-]*-- overrides until its UI is migrated. This trigger preserves explicit denies.
CREATE OR REPLACE FUNCTION app.sync_legacy_user_permissions()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

DROP TRIGGER IF EXISTS user_access_permissions_sync_v2
  ON public.user_access_permissions;
CREATE TRIGGER user_access_permissions_sync_v2
AFTER INSERT OR UPDATE OF permissions, role
ON public.user_access_permissions
FOR EACH ROW
EXECUTE FUNCTION app.sync_legacy_user_permissions();

-- Retrieve credentials only for the exact staff account selected by the
-- restricted email/username lookup. No school-wide account scan is exposed.
CREATE OR REPLACE FUNCTION app.get_staff_login_account(
  p_user_id UUID,
  p_school_id UUID,
  p_role TEXT
)
RETURNS TABLE (
  id UUID,
  first_name TEXT,
  middle_name TEXT,
  last_name TEXT,
  username TEXT,
  email TEXT,
  password_hash TEXT,
  google_sub TEXT,
  auth_method TEXT,
  role TEXT,
  status TEXT
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
$function$;

-- Provision only an invited, active, unassigned teacher's global membership.
-- The Platform Admin invitation transaction calls this after creating the account.
CREATE OR REPLACE FUNCTION app.create_unassigned_teacher_membership(
  p_user_id UUID,
  p_invitation_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

-- Atomically accept a teacher invitation without granting the shared
-- Platform Admin connection direct INSERT access to the users identity table.
CREATE OR REPLACE FUNCTION app.accept_teacher_invitation(
  p_invitation_id UUID,
  p_username TEXT,
  p_password_hash TEXT,
  p_google_sub TEXT
)
RETURNS TABLE (
  id UUID,
  first_name TEXT,
  last_name TEXT,
  email TEXT,
  username TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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

  UPDATE public.teacher_invitations
     SET accepted_at = NOW()
   WHERE id = p_invitation_id
     AND accepted_at IS NULL
     AND revoked_at IS NULL;

  RETURN QUERY
  SELECT created_teacher.id, created_teacher.first_name,
         created_teacher.last_name, created_teacher.email, created_teacher.username;
END
$function$;

-- Assign teachers through canonical school memberships and v2 assignment rows.
-- School-specific Platform Admin permissions are explicit per-user grants.
-- Platform Admin role membership alone does not grant access to school data.
INSERT INTO public.permissions (key, module, action, description)
VALUES
  ('platform.school.access', 'platform.school', 'access', 'Access an individually authorized school workspace'),
  ('platform.school.academic.manage', 'platform.school.academic', 'manage', 'Manage academic assignments in an individually authorized school')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.permissions (key, module, action, description)
VALUES
  ('platform.catalogue.view', 'platform.catalogue', 'view', 'View the global course and subject catalogues'),
  ('platform.catalogue.manage', 'platform.catalogue', 'manage', 'Create and maintain the global course and subject catalogues'),
  ('platform.audit.view', 'platform.audit', 'view', 'View platform-wide audit events')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION app.has_platform_permission(p_permission_key TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION app.has_platform_school_permission(
  p_school_id UUID,
  p_permission_key TEXT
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
$function$;

CREATE OR REPLACE FUNCTION app.get_platform_school_courses(p_school_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

CREATE OR REPLACE FUNCTION app.get_platform_school_classes(p_school_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

CREATE OR REPLACE FUNCTION app.create_platform_school_class(
  p_school_id UUID,
  p_name TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

CREATE OR REPLACE FUNCTION app.get_platform_school_assignments(p_school_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

CREATE OR REPLACE FUNCTION app.set_platform_school_course_assignment(
  p_school_id UUID,
  p_course_id UUID,
  p_class_id UUID,
  p_assigned BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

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

  -- Unassignment must never guess which school to modify. The current API
  -- supports one class-teacher assignment per teacher; halt if legacy or
  -- manually-created data contains multiple school assignments.
  SELECT COUNT(*)::INT
    INTO assignment_count
    FROM public.teacher_assignments AS assignment
   WHERE assignment.teacher_id = p_teacher_id
     AND assignment.role_type = 'class_teacher';

  IF p_school_id IS NULL AND assignment_count > 1 THEN
    RAISE EXCEPTION 'This teacher has assignments in multiple schools. Select the school to unassign explicitly.'
      USING ERRCODE = '22023';
  END IF;

  SELECT assignment.school_id, assignment.class_id
    INTO previous_school_id, previous_class_id
    FROM public.teacher_assignments AS assignment
   WHERE assignment.teacher_id = p_teacher_id
     AND assignment.role_type = 'class_teacher'
   ORDER BY assignment.assigned_at DESC NULLS LAST
   LIMIT 1;

  -- Saving an already-unassigned teacher is a harmless no-op.
  IF p_school_id IS NULL AND previous_school_id IS NULL THEN
    RETURN;
  END IF;

  IF NOT app.has_platform_school_permission(COALESCE(p_school_id, previous_school_id), 'platform.school.academic.manage') THEN
    RAISE EXCEPTION 'This Platform Admin is not authorized to manage academic assignments in the selected school.'
      USING ERRCODE = '42501';
  END IF;

  IF p_school_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.schools
     WHERE id = p_school_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Select an active school.'
      USING ERRCODE = '23514';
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
      (school_id, teacher_id, role_type, class_id, assigned_by, is_class_teacher, assigned_at, updated_at)
    VALUES (p_school_id, p_teacher_id, 'class_teacher', p_class_id, acting_admin_id, TRUE, NOW(), NOW());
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
      'school_id', previous_school_id,
      'class_id', previous_class_id
    ),
    jsonb_build_object(
      'school_id', p_school_id,
      'class_id', CASE WHEN p_is_class_teacher THEN p_class_id ELSE NULL END
    )
  );
END
$function$;

-- Bridge Platform Admin accounts created after the one-time v2 migration.
CREATE OR REPLACE FUNCTION app.sync_platform_admin_identity(p_admin_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
DECLARE
  admin_record RECORD;
  platform_role_id UUID;
  existing_role TEXT;
BEGIN
  SELECT id, username, email, password_hash, google_sub, status, created_at, updated_at
    INTO admin_record
    FROM public.platform_admins
   WHERE id = p_admin_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Platform Admin account % does not exist.', p_admin_id;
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
END
$function$;

-- Keep the approved School Admin's canonical membership aligned with
-- the platform-managed school assignment.
CREATE OR REPLACE FUNCTION app.sync_school_admin_membership(
  p_user_id UUID,
  p_school_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
DECLARE
  admin_role_id UUID;
  membership_id UUID;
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
    RETURNING id INTO membership_id;
  ELSE
    INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
    VALUES (p_user_id, p_school_id, admin_role_id, 'active')
    ON CONFLICT (school_id, user_id)
    DO UPDATE SET role_id = EXCLUDED.role_id, status = 'active'
    RETURNING id INTO membership_id;
  END IF;

  RETURN membership_id;
END
$function$;

-- Distinguish unknown legacy tokens from canonical tokens that are expired,
-- revoked, or attached to a disabled membership. A known canonical token must
-- never fall back to a still-present legacy copy.
CREATE OR REPLACE FUNCTION app.auth_session_exists(p_token_hash CHAR(64))
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.auth_sessions AS session
    WHERE session.refresh_token_hash = p_token_hash
  )
$function$;

-- The BYPASSRLS role owns only these narrowly scoped helper functions. It is
-- not granted to the application role and receives narrowly scoped column/table privileges.
ALTER FUNCTION app.current_user_id() OWNER TO app_internal;
ALTER FUNCTION app.current_school_id() OWNER TO app_internal;
ALTER FUNCTION app.current_role_key() OWNER TO app_internal;
ALTER FUNCTION app.has_current_permission(TEXT) OWNER TO app_internal;
ALTER FUNCTION app.is_registration_membership_valid(UUID, UUID, UUID, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.current_email() OWNER TO app_internal;
ALTER FUNCTION app.is_member_of(UUID) OWNER TO app_internal;
ALTER FUNCTION app.is_enrolled(UUID) OWNER TO app_internal;
ALTER FUNCTION app.resolve_auth_session(CHAR) OWNER TO app_internal;
ALTER FUNCTION app.find_student_login_account(UUID, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.get_staff_login_account(UUID, UUID, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.reset_student_password(UUID, TEXT, CHAR, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.sync_legacy_user_permissions() OWNER TO app_internal;
ALTER FUNCTION app.auth_session_exists(CHAR) OWNER TO app_internal;
ALTER FUNCTION app.create_unassigned_teacher_membership(UUID, UUID) OWNER TO app_internal;
ALTER FUNCTION app.accept_teacher_invitation(UUID, TEXT, TEXT, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.sync_school_admin_membership(UUID, UUID) OWNER TO app_internal;
ALTER FUNCTION app.sync_platform_admin_identity(UUID) OWNER TO app_internal;
ALTER FUNCTION app.has_platform_permission(TEXT) OWNER TO app_internal;
ALTER FUNCTION app.has_platform_school_permission(UUID, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.get_platform_school_courses(UUID) OWNER TO app_internal;
ALTER FUNCTION app.get_platform_school_classes(UUID) OWNER TO app_internal;
ALTER FUNCTION app.create_platform_school_class(UUID, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.get_platform_school_assignments(UUID) OWNER TO app_internal;
ALTER FUNCTION app.set_platform_school_course_assignment(UUID, UUID, UUID, BOOLEAN) OWNER TO app_internal;
ALTER FUNCTION app.assign_teacher(UUID, UUID, UUID, BOOLEAN) OWNER TO app_internal;

GRANT USAGE ON SCHEMA public, app TO app_internal;
GRANT SELECT (id, status, email, role, school_id, first_name, middle_name, last_name, username, password_hash, google_sub, auth_method)
  ON public.users TO app_internal;
GRANT INSERT ON public.users TO app_internal;
GRANT SELECT (id, first_name, last_name, email, accepted_at, revoked_at, expires_at)
  ON public.teacher_invitations TO app_internal;
GRANT UPDATE (accepted_at) ON public.teacher_invitations TO app_internal;
GRANT UPDATE (password_hash, must_change_password, password_changed_at, updated_at)
  ON public.users TO app_internal;
GRANT SELECT (school_id, user_id, code_hash, expires_at, used_at)
  ON public.student_password_reset_codes TO app_internal;
GRANT UPDATE (used_at) ON public.student_password_reset_codes TO app_internal;
GRANT SELECT (school_id, user_id, revoked_at)
  ON public.school_user_sessions TO app_internal;
GRANT UPDATE (revoked_at) ON public.school_user_sessions TO app_internal;
GRANT SELECT (id, username, email, password_hash, google_sub, status, is_super_admin, created_at, updated_at)
  ON public.platform_admins TO app_internal;
GRANT SELECT (id, first_name, middle_name, last_name, username, email, role, school_id, status)
  ON public.users TO kidstech_app;
GRANT INSERT ON public.users TO kidstech_app, app_api;
GRANT SELECT (id, user_id, school_id, role_id, status)
  ON public.school_memberships TO app_internal;
GRANT SELECT (id, email, accepted_at, revoked_at, expires_at)
  ON public.teacher_invitations TO app_internal;
GRANT INSERT (user_id, school_id, role_id, status)
  ON public.school_memberships TO app_internal;
GRANT INSERT (id, school_id, first_name, middle_name, last_name, username, email, password_hash, google_sub, role, status, created_at, updated_at, full_name, is_active)
  ON public.users TO app_internal;
GRANT UPDATE (role_id, status)
  ON public.school_memberships TO app_internal;
GRANT SELECT (id, key, school_id)
  ON public.roles TO app_internal;
GRANT SELECT (id, status)
  ON public.schools TO app_internal;
GRANT SELECT (id, key)
  ON public.permissions TO app_internal;
GRANT SELECT ON public.role_permissions TO app_internal;
GRANT SELECT (user_id, school_id, permission_id, effect)
  ON public.user_permission_overrides TO app_internal;
GRANT INSERT (user_id, school_id, permission_id, effect, reason, created_by), DELETE
  ON public.user_permission_overrides TO app_internal;
GRANT SELECT (user_id, role, permissions, granted_by)
  ON public.user_access_permissions TO app_internal;
GRANT SELECT (id, school_id, name)
  ON public.classes TO app_internal;
GRANT INSERT (school_id, name) ON public.classes TO app_internal;
GRANT SELECT (school_id, class_id, course_id, status, assigned_at),
      INSERT (school_id, class_id, course_id),
      UPDATE (status, assigned_at),
      DELETE
  ON public.class_courses TO app_internal;
GRANT SELECT (id, name, code, description, status)
  ON public.courses TO app_internal;
GRANT UPDATE (school_id, updated_at)
  ON public.users TO app_internal;
GRANT SELECT (teacher_id, role_type, class_id, assigned_at)
  ON public.teacher_assignments TO app_internal;
GRANT INSERT (school_id, teacher_id, role_type, class_id, assigned_by, is_class_teacher, assigned_at, updated_at)
  ON public.teacher_assignments TO app_internal;
GRANT DELETE ON public.teacher_assignments TO app_internal;
GRANT INSERT (school_id, actor_user_id, actor_type, action, resource_type, resource_id, before_data, after_data)
  ON public.audit_logs TO app_internal;
GRANT SELECT (student_id, class_id, school_id, status)
  ON public.student_enrolments TO app_internal;
GRANT SELECT (id, user_id, membership_id, refresh_token_hash, expires_at, revoked_at)
  ON public.auth_sessions TO app_internal;
GRANT UPDATE (revoked_at) ON public.auth_sessions TO app_internal;
REVOKE CREATE ON SCHEMA app FROM app_internal;

REVOKE ALL ON FUNCTION app.current_user_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.current_school_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.current_role_key() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.has_current_permission(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.is_registration_membership_valid(UUID, UUID, UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.current_email() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.is_member_of(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.is_enrolled(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.resolve_auth_session(CHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.auth_session_exists(CHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.create_unassigned_teacher_membership(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.accept_teacher_invitation(UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.sync_school_admin_membership(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.sync_platform_admin_identity(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.has_platform_permission(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.has_platform_school_permission(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.get_platform_school_courses(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.get_platform_school_classes(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.create_platform_school_class(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.get_platform_school_assignments(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.set_platform_school_course_assignment(UUID, UUID, UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.assign_teacher(UUID, UUID, UUID, BOOLEAN) FROM PUBLIC;

GRANT USAGE ON SCHEMA app TO kidstech_app, app_api, kidstech_platform;
GRANT EXECUTE ON FUNCTION app.current_user_id() TO kidstech_app, app_api, kidstech_platform;
GRANT EXECUTE ON FUNCTION app.current_school_id() TO kidstech_app, app_api, kidstech_platform;
GRANT EXECUTE ON FUNCTION app.current_role_key() TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.has_current_permission(TEXT) TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.is_registration_membership_valid(UUID, UUID, UUID, TEXT) TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.current_email() TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.is_member_of(UUID) TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.is_enrolled(UUID) TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.resolve_auth_session(CHAR) TO kidstech_app, app_api;
REVOKE ALL ON FUNCTION app.find_student_login_account(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.sync_legacy_user_permissions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.sync_legacy_user_permissions() TO kidstech_app, kidstech_platform;
GRANT EXECUTE ON FUNCTION app.find_student_login_account(UUID, TEXT) TO kidstech_app, app_api;
REVOKE ALL ON FUNCTION app.get_staff_login_account(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.get_staff_login_account(UUID, UUID, TEXT) TO kidstech_app, app_api;
REVOKE ALL ON FUNCTION app.reset_student_password(UUID, TEXT, CHAR, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reset_student_password(UUID, TEXT, CHAR, TEXT) TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.auth_session_exists(CHAR) TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.create_unassigned_teacher_membership(UUID, UUID) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.accept_teacher_invitation(UUID, TEXT, TEXT, TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.sync_school_admin_membership(UUID, UUID) TO kidstech_platform;
-- sync_platform_admin_identity is migration/maintenance-only; no runtime route uses it.
GRANT EXECUTE ON FUNCTION app.has_platform_permission(TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.has_platform_school_permission(UUID, TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.get_platform_school_courses(UUID) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.get_platform_school_classes(UUID) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.create_platform_school_class(UUID, TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.get_platform_school_assignments(UUID) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.set_platform_school_course_assignment(UUID, UUID, UUID, BOOLEAN) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.assign_teacher(UUID, UUID, UUID, BOOLEAN) TO kidstech_platform;

-- The separate Platform Admin connection may resolve only its own
-- canonical global membership. It receives no general school-row visibility.
GRANT SELECT (id, role, status) ON public.users TO kidstech_platform;
GRANT SELECT (id, user_id, school_id, role_id, status)
  ON public.school_memberships TO kidstech_platform;
GRANT SELECT (id, key, school_id) ON public.roles TO kidstech_platform;

DROP POLICY IF EXISTS p_platform_membership_self ON public.school_memberships;
CREATE POLICY p_platform_membership_self ON public.school_memberships
  FOR SELECT TO kidstech_platform
  USING (user_id = app.current_user_id());

DROP POLICY IF EXISTS p_platform_global_roles ON public.roles;
CREATE POLICY p_platform_global_roles ON public.roles
  FOR SELECT TO kidstech_platform
  USING (school_id IS NULL);

-- Explicitly authorized Platform Admins may use messaging tables only while
-- a transaction carries the selected school context and access override.
GRANT SELECT (id, school_id, first_name, last_name, username, role, status)
  ON public.users TO kidstech_platform;
GRANT SELECT, INSERT, UPDATE
  ON public.conversations, public.conversation_participants TO kidstech_platform;
GRANT SELECT, INSERT ON public.messages TO kidstech_platform;

DROP POLICY IF EXISTS p_platform_school_access ON public.conversations;
CREATE POLICY p_platform_school_access ON public.conversations
  FOR ALL TO kidstech_platform
  USING (
    school_id = app.current_school_id()
    AND app.has_platform_school_permission(school_id, 'platform.school.access')
  )
  WITH CHECK (
    school_id = app.current_school_id()
    AND app.has_platform_school_permission(school_id, 'platform.school.access')
  );

DROP POLICY IF EXISTS p_platform_school_access ON public.conversation_participants;
CREATE POLICY p_platform_school_access ON public.conversation_participants
  FOR ALL TO kidstech_platform
  USING (
    school_id = app.current_school_id()
    AND app.has_platform_school_permission(school_id, 'platform.school.access')
  )
  WITH CHECK (
    school_id = app.current_school_id()
    AND app.has_platform_school_permission(school_id, 'platform.school.access')
  );

DROP POLICY IF EXISTS p_platform_school_access ON public.messages;
CREATE POLICY p_platform_school_access ON public.messages
  FOR ALL TO kidstech_platform
  USING (
    school_id = app.current_school_id()
    AND app.has_platform_school_permission(school_id, 'platform.school.access')
  )
  WITH CHECK (
    school_id = app.current_school_id()
    AND app.has_platform_school_permission(school_id, 'platform.school.access')
  );

-- Exactly 30 tenant-keyed tables are protected. Several tables permit NULL
-- school_id for global records. NULL never grants access to school rows;
-- global role templates are intentionally readable by school members.
DO $$
DECLARE
  table_name TEXT;
  tenant_tables TEXT[] := ARRAY[
    'school_memberships',
    'school_invitations',
    'academic_years',
    'user_permission_overrides',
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
    'audit_logs',
    'file_assets',
    'school_settings',
    'roles'
  ];
BEGIN
  -- The canonical model contains 30 distinct tenant-keyed tables.
  tenant_tables := ARRAY(
    SELECT DISTINCT item.table_name
      FROM unnest(tenant_tables) AS item(table_name)
  );

  IF cardinality(tenant_tables) <> 30 THEN
    RAISE EXCEPTION
      'Stage 10 tenant table inventory mismatch: expected 30 unique entries, found %.',
      cardinality(tenant_tables);
  END IF;

  FOREACH table_name IN ARRAY tenant_tables LOOP
    IF to_regclass(format('public.%I', table_name)) IS NULL THEN
      RAISE EXCEPTION 'Stage 10 expected tenant table public.% to exist.', table_name;
    END IF;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS p_admin_all ON public.%I', table_name);
    EXECUTE format('DROP POLICY IF EXISTS p_tenant ON public.%I', table_name);
    -- Remove the legacy class-course policy created by the 20261229 bridge.
    -- PostgreSQL permissive policies are OR-combined, so leaving it would
    -- weaken the canonical membership-based policy installed below.
    IF table_name = 'class_courses' THEN
      EXECUTE 'DROP POLICY IF EXISTS class_courses_school_isolation ON public.class_courses';
    ELSIF table_name = 'conversations' THEN
      EXECUTE 'DROP POLICY IF EXISTS conversations_school_isolation ON public.conversations';
    ELSIF table_name = 'conversation_participants' THEN
      EXECUTE 'DROP POLICY IF EXISTS conversation_participants_school_isolation ON public.conversation_participants';
    ELSIF table_name = 'messages' THEN
      EXECUTE 'DROP POLICY IF EXISTS messages_school_isolation ON public.messages';
    END IF;

    EXECUTE format(
      'CREATE POLICY p_admin_all ON public.%I FOR ALL TO kidstech_app, app_api
       USING (
         (app.current_role_key() = %L AND school_id = app.current_school_id())
         OR (app.current_role_key() = %L AND school_id IS NULL)
       )
       WITH CHECK (
         (app.current_role_key() = %L AND school_id = app.current_school_id())
         OR (app.current_role_key() = %L AND school_id IS NULL)
       )',
      table_name, 'school_admin', 'platform_admin',
      'school_admin', 'platform_admin'
    );

    IF table_name = 'school_memberships' THEN
      EXECUTE format('DROP POLICY IF EXISTS p_registration ON public.%I', table_name);
      EXECUTE format(
        'CREATE POLICY p_tenant ON public.%I FOR SELECT TO kidstech_app, app_api
         USING (user_id = app.current_user_id())',
        table_name
      );
      EXECUTE format(
        'CREATE POLICY p_registration ON public.%I FOR INSERT TO kidstech_app, app_api
         WITH CHECK (
           school_memberships.school_id = app.current_school_id()
           AND app.current_user_id() IS NULL
           AND app.is_registration_membership_valid(
             school_memberships.user_id,
             school_memberships.school_id,
             school_memberships.role_id,
             school_memberships.status
           )
         )',
        table_name
      );
    ELSIF table_name = 'school_invitations' THEN
      EXECUTE format(
        'CREATE POLICY p_tenant ON public.%I FOR ALL TO kidstech_app, app_api
         USING (FALSE) WITH CHECK (FALSE)',
        table_name
      );
    ELSIF table_name = 'roles' THEN
      EXECUTE format(
        'CREATE POLICY p_tenant ON public.%I FOR SELECT TO kidstech_app, app_api
         USING (
           school_id IS NULL
           OR app.is_member_of(school_id)
           OR (app.current_user_id() IS NULL AND school_id = app.current_school_id())
         )',
        table_name
      );
    ELSIF table_name = 'user_permission_overrides' THEN
      EXECUTE format(
        'CREATE POLICY p_tenant ON public.%I FOR SELECT TO kidstech_app, app_api
         USING (
           user_id = app.current_user_id()
           AND (school_id IS NULL OR school_id = app.current_school_id())
         )',
        table_name
      );
    ELSIF table_name = 'audit_logs' THEN
      EXECUTE format(
        'CREATE POLICY p_tenant ON public.%I FOR INSERT TO kidstech_app, app_api
         WITH CHECK (
           school_id = app.current_school_id()
           AND actor_user_id = app.current_user_id()
           AND app.is_member_of(school_id)
         )',
        table_name
      );
    ELSE
      EXECUTE format(
        'CREATE POLICY p_tenant ON public.%I FOR ALL TO kidstech_app, app_api
         USING (
           app.is_member_of(school_id)
           OR (app.current_user_id() IS NULL AND school_id = app.current_school_id())
         )
         WITH CHECK (
           app.is_member_of(school_id)
           OR (app.current_user_id() IS NULL AND school_id = app.current_school_id())
         )',
        table_name
      );
    END IF;
  END LOOP;
END
$$;

-- Platform-wide audit visibility is an explicit per-admin permission.
-- School Admins remain limited to audit events from their active school.
DROP POLICY IF EXISTS p_admin_all ON public.audit_logs;
CREATE POLICY p_admin_all ON public.audit_logs
  FOR SELECT TO kidstech_app, app_api
  USING (
    (app.current_role_key() = 'school_admin'
      AND school_id = app.current_school_id())
    OR
    (app.current_role_key() = 'platform_admin'
      AND app.has_platform_permission('platform.audit.view'))
  );

-- Extend the legacy users policy to recognize a verified canonical principal.
-- School context remains the tenant boundary; global accounts are visible only
-- to their own canonical session (the legacy unassigned-admin clause is retained
-- temporarily for the existing staff-login flow).
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS users_school_isolation ON public.users;
DROP POLICY IF EXISTS p_users_self ON public.users;
DROP POLICY IF EXISTS p_users_school_admin ON public.users;
DROP POLICY IF EXISTS p_users_teacher_students ON public.users;
DROP POLICY IF EXISTS p_users_message_directory ON public.users;
DROP POLICY IF EXISTS p_users_registration ON public.users;
DROP POLICY IF EXISTS p_users_teacher_registration ON public.users;
DROP POLICY IF EXISTS p_users_platform_school ON public.users;
DROP POLICY IF EXISTS p_users_platform_admin_provisioning_insert ON public.users;

CREATE POLICY p_users_self ON public.users
  FOR ALL TO kidstech_app, app_api
  USING (id = app.current_user_id())
  WITH CHECK (id = app.current_user_id());

CREATE POLICY p_users_school_admin ON public.users
  FOR ALL TO kidstech_app, app_api
  USING (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
  )
  WITH CHECK (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
  );

CREATE POLICY p_users_teacher_students ON public.users
  FOR SELECT TO kidstech_app, app_api
  USING (
    id = app.current_user_id()
    OR (
      app.current_role_key() = 'teacher'
      AND app.has_current_permission('teacher.class.view')
      AND school_id = app.current_school_id()
      AND EXISTS (
        SELECT 1
          FROM public.teacher_assignments AS assignment
          JOIN public.student_enrolments AS enrolment
            ON enrolment.school_id = assignment.school_id
           AND enrolment.class_id = assignment.class_id
           AND enrolment.status = 'active'
         WHERE assignment.teacher_id = app.current_user_id()
           AND assignment.school_id = app.current_school_id()
           AND assignment.class_id IS NOT NULL
           AND enrolment.student_id = users.id
      )
    )
  );

CREATE POLICY p_users_message_directory ON public.users
  FOR SELECT TO kidstech_app, app_api
  USING (
    school_id = app.current_school_id()
    AND (
      app.has_current_permission('messages.view')
      OR app.has_current_permission('messages.send')
    )
  );

CREATE POLICY p_users_registration ON public.users
  FOR INSERT TO kidstech_app, app_api
  WITH CHECK (
    app.current_user_id() IS NULL
    AND school_id = app.current_school_id()
    AND role = 'student'
    AND status = 'active'
    AND EXISTS (
      SELECT 1
        FROM public.schools AS school
       WHERE school.id = users.school_id
         AND school.status = 'active'
         AND school.registration_enabled = TRUE
    )
  );

CREATE POLICY p_users_teacher_registration ON public.users
  FOR INSERT TO kidstech_app, app_api
  WITH CHECK (
    app.current_user_id() IS NULL
    AND school_id = app.current_school_id()
    AND role = 'teacher'
    AND status = 'pending_approval'
    AND google_sub IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.schools AS school
       WHERE school.id = users.school_id
         AND school.status = 'active'
    )
  );

CREATE POLICY p_users_platform_school ON public.users
  FOR SELECT TO kidstech_platform
  USING (
    id = app.current_user_id()
    OR (
      school_id = app.current_school_id()
      AND app.has_platform_school_permission(school_id, 'platform.school.access')
    )
  );

-- Super Admins may provision and resolve only School Admin identity rows in
-- the explicitly selected school (or the unassigned queue). This is not
-- permission to browse the school's other user records.
GRANT INSERT ON public.users TO kidstech_platform;
GRANT SELECT (google_sub, auth_method, created_at) ON public.users TO kidstech_platform;

DROP POLICY IF EXISTS p_users_platform_admin_provisioning ON public.users;
CREATE POLICY p_users_platform_admin_provisioning ON public.users
  FOR SELECT TO kidstech_platform
  USING (
    role = 'school_admin'
    AND school_id IS NOT DISTINCT FROM app.current_school_id()
    AND EXISTS (
      SELECT 1
        FROM public.platform_admins AS admin
       WHERE admin.id = app.current_user_id()
         AND admin.status = 'active'
         AND admin.is_super_admin = TRUE
    )
  );

CREATE POLICY p_users_platform_admin_provisioning_insert ON public.users
  FOR INSERT TO kidstech_platform
  WITH CHECK (
    role = 'school_admin'
    AND school_id IS NOT DISTINCT FROM app.current_school_id()
    AND EXISTS (
      SELECT 1
        FROM public.platform_admins AS admin
       WHERE admin.id = app.current_user_id()
         AND admin.status = 'active'
         AND admin.is_super_admin = TRUE
    )
  );

-- Identity-scoped tables are protected separately from the 30 tenant tables.
ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_profiles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_user_profile_self ON public.user_profiles;
CREATE POLICY p_user_profile_self ON public.user_profiles
  FOR ALL TO kidstech_app, app_api
  USING (user_id = app.current_user_id())
  WITH CHECK (user_id = app.current_user_id());

ALTER TABLE public.auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_auth_session_self ON public.auth_sessions;
CREATE POLICY p_auth_session_self ON public.auth_sessions
  FOR ALL TO kidstech_app, app_api
  USING (user_id = app.current_user_id())
  WITH CHECK (user_id = app.current_user_id());

-- The v2 chain is executed by a DBA so helper ownership and FORCE RLS are
-- applied safely. Explicitly grant runtime table access rather than relying
-- on default privileges belonging to the old migration owner.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.roles,
  public.user_profiles,
  public.school_memberships,
  public.auth_sessions,
  public.school_invitations,
  public.academic_years,
  public.role_permissions,
  public.user_permission_overrides,
  public.student_enrolments,
  public.class_courses,
  public.teacher_assignments,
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
  public.conversations,
  public.conversation_participants,
  public.messages,
  public.notifications,
  public.file_assets,
  public.school_settings,
  public.platform_settings
TO kidstech_app;

GRANT SELECT ON public.permissions TO kidstech_app;
GRANT SELECT, INSERT ON public.audit_logs TO kidstech_app;

-- Revalidate the acting Super Admin inside the legacy assignment function;
-- a caller-supplied school-admin/application ID is never proof of authority.
CREATE OR REPLACE FUNCTION public.platform_assign_school_admin(
  p_application_id UUID,
  p_school_id UUID,
  p_permissions JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

-- The legacy assignment function updates several legacy identity tables.
-- Keep its SECURITY DEFINER owner explicit; its body independently validates
-- the transaction-local Super Admin identity before performing any write.
ALTER FUNCTION public.platform_assign_school_admin(UUID, UUID, JSONB) OWNER TO postgres;

-- Legacy teacher SECURITY DEFINER functions are retained only for the
-- compatibility login/directory paths. They must not remain executable by
-- PUBLIC or the ordinary school application role.
REVOKE ALL ON FUNCTION public.platform_assign_teacher(UUID, UUID, UUID, BOOLEAN, UUID)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.platform_list_teachers()
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.find_teacher_login_account(TEXT)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.find_teacher_session(TEXT)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.find_teacher_password_login_account(TEXT)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.get_platform_dashboard_statistics()
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.platform_list_access_control_users(TEXT, UUID)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.platform_set_access_control_permissions(UUID, TEXT, JSONB, UUID)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.find_school_user_session(TEXT)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.find_staff_login_account(TEXT, TEXT)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.find_school_admin_login_account(TEXT)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.platform_assign_school_admin(UUID, UUID, JSONB)
  FROM PUBLIC, kidstech_app, app_api;

-- These compatibility functions are called only through the separately
-- authenticated Platform Admin/teacher connection.
GRANT EXECUTE ON FUNCTION public.platform_list_teachers() TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.find_teacher_login_account(TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.find_teacher_session(TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.find_teacher_password_login_account(TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.get_platform_dashboard_statistics() TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.platform_list_access_control_users(TEXT, UUID) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.platform_set_access_control_permissions(UUID, TEXT, JSONB, UUID) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.find_school_user_session(TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.find_staff_login_account(TEXT, TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.find_school_admin_login_account(TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.platform_assign_school_admin(UUID, UUID, JSONB) TO kidstech_platform;

COMMENT ON FUNCTION app.current_role_key() IS
  'Returns the role key from the verified active school_memberships row for this transaction.';
COMMENT ON FUNCTION app.is_member_of(UUID) IS
  'Checks active membership using canonical database identity; NULL matches a global membership.';
COMMENT ON FUNCTION app.is_enrolled(UUID) IS
  'Checks active student enrolment in the current school context.';

ON CONFLICT (key) DO NOTHING;

INSERT INTO public.user_permission_overrides (
  user_id, school_id, permission_id, effect, reason, created_by
)
SELECT access.user_id,
       account.school_id,
       permission.id,
       CASE WHEN entry.value = 'true'::JSONB THEN 'allow' ELSE 'deny' END,
       'Migrated from legacy user_access_permissions during Stage 10',
       CASE WHEN EXISTS (
         SELECT 1 FROM public.users AS creator WHERE creator.id = access.granted_by
       ) THEN access.granted_by ELSE NULL END
  FROM public.user_access_permissions AS access
  JOIN public.users AS account ON account.id = access.user_id
  CROSS JOIN LATERAL jsonb_each(access.permissions) AS entry(key, value)
  JOIN public.permissions AS permission ON permission.key = entry.key
 WHERE jsonb_typeof(entry.value) = 'boolean'
ON CONFLICT DO NOTHING;

-- Keep the existing Super Admin permission editor in sync with canonical
-- overrides until its UI is migrated. This trigger preserves explicit denies.
CREATE OR REPLACE FUNCTION app.sync_legacy_user_permissions()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
         NEW.granted_by
    FROM jsonb_each(NEW.permissions) AS entry(key, value)
    JOIN public.permissions AS permission ON permission.key = entry.key
   WHERE jsonb_typeof(entry.value) = 'boolean';

  -- Revoke canonical sessions so clients reload their updated permission set.
  UPDATE public.auth_sessions
     SET revoked_at = NOW()
   WHERE user_id = NEW.user_id
     AND revoked_at IS NULL;

  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS user_access_permissions_sync_v2
  ON public.user_access_permissions;
CREATE TRIGGER user_access_permissions_sync_v2
AFTER INSERT OR UPDATE OF permissions, role
ON public.user_access_permissions
FOR EACH ROW
EXECUTE FUNCTION app.sync_legacy_user_permissions();

-- Retrieve credentials only for the exact staff account selected by the
-- restricted email/username lookup. No school-wide account scan is exposed.
CREATE OR REPLACE FUNCTION app.get_staff_login_account(
  p_user_id UUID,
  p_school_id UUID,
  p_role TEXT
)
RETURNS TABLE (
  id UUID,
  first_name TEXT,
  middle_name TEXT,
  last_name TEXT,
  username TEXT,
  email TEXT,
  password_hash TEXT,
  google_sub TEXT,
  auth_method TEXT,
  role TEXT,
  status TEXT
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
$function$;

-- Provision only an invited, active, unassigned teacher's global membership.
-- The Platform Admin invitation transaction calls this after creating the account.
CREATE OR REPLACE FUNCTION app.create_unassigned_teacher_membership(
  p_user_id UUID,
  p_invitation_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

-- Atomically accept a teacher invitation without granting the shared
-- Platform Admin connection direct INSERT access to the users identity table.
CREATE OR REPLACE FUNCTION app.accept_teacher_invitation(
  p_invitation_id UUID,
  p_username TEXT,
  p_password_hash TEXT,
  p_google_sub TEXT
)
RETURNS TABLE (
  id UUID,
  first_name TEXT,
  last_name TEXT,
  email TEXT,
  username TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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

  UPDATE public.teacher_invitations
     SET accepted_at = NOW()
   WHERE id = p_invitation_id
     AND accepted_at IS NULL
     AND revoked_at IS NULL;

  RETURN QUERY
  SELECT created_teacher.id, created_teacher.first_name,
         created_teacher.last_name, created_teacher.email, created_teacher.username;
END
$function$;

-- Assign teachers through canonical school memberships and v2 assignment rows.
-- School-specific Platform Admin permissions are explicit per-user grants.
-- Platform Admin role membership alone does not grant access to school data.
INSERT INTO public.permissions (key, module, action, description)
VALUES
  ('platform.school.access', 'platform.school', 'access', 'Access an individually authorized school workspace'),
  ('platform.school.academic.manage', 'platform.school.academic', 'manage', 'Manage academic assignments in an individually authorized school')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.permissions (key, module, action, description)
VALUES
  ('platform.catalogue.view', 'platform.catalogue', 'view', 'View the global course and subject catalogues'),
  ('platform.catalogue.manage', 'platform.catalogue', 'manage', 'Create and maintain the global course and subject catalogues'),
  ('platform.audit.view', 'platform.audit', 'view', 'View platform-wide audit events')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION app.has_platform_permission(p_permission_key TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION app.has_platform_school_permission(
  p_school_id UUID,
  p_permission_key TEXT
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
$function$;

CREATE OR REPLACE FUNCTION app.get_platform_school_courses(p_school_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

CREATE OR REPLACE FUNCTION app.get_platform_school_classes(p_school_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

CREATE OR REPLACE FUNCTION app.create_platform_school_class(
  p_school_id UUID,
  p_name TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

CREATE OR REPLACE FUNCTION app.get_platform_school_assignments(p_school_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

CREATE OR REPLACE FUNCTION app.set_platform_school_course_assignment(
  p_school_id UUID,
  p_course_id UUID,
  p_class_id UUID,
  p_assigned BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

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

  -- Unassignment must never guess which school to modify. The current API
  -- supports one class-teacher assignment per teacher; halt if legacy or
  -- manually-created data contains multiple school assignments.
  SELECT COUNT(*)::INT
    INTO assignment_count
    FROM public.teacher_assignments AS assignment
   WHERE assignment.teacher_id = p_teacher_id
     AND assignment.role_type = 'class_teacher';

  IF p_school_id IS NULL AND assignment_count > 1 THEN
    RAISE EXCEPTION 'This teacher has assignments in multiple schools. Select the school to unassign explicitly.'
      USING ERRCODE = '22023';
  END IF;

  SELECT assignment.school_id, assignment.class_id
    INTO previous_school_id, previous_class_id
    FROM public.teacher_assignments AS assignment
   WHERE assignment.teacher_id = p_teacher_id
     AND assignment.role_type = 'class_teacher'
   ORDER BY assignment.assigned_at DESC NULLS LAST
   LIMIT 1;

  -- Saving an already-unassigned teacher is a harmless no-op.
  IF p_school_id IS NULL AND previous_school_id IS NULL THEN
    RETURN;
  END IF;

  IF NOT app.has_platform_school_permission(COALESCE(p_school_id, previous_school_id), 'platform.school.academic.manage') THEN
    RAISE EXCEPTION 'This Platform Admin is not authorized to manage academic assignments in the selected school.'
      USING ERRCODE = '42501';
  END IF;

  IF p_school_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.schools
     WHERE id = p_school_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Select an active school.'
      USING ERRCODE = '23514';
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
      (school_id, teacher_id, role_type, class_id, assigned_by, is_class_teacher, assigned_at, updated_at)
    VALUES (p_school_id, p_teacher_id, 'class_teacher', p_class_id, acting_admin_id, TRUE, NOW(), NOW());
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
      'school_id', previous_school_id,
      'class_id', previous_class_id
    ),
    jsonb_build_object(
      'school_id', p_school_id,
      'class_id', CASE WHEN p_is_class_teacher THEN p_class_id ELSE NULL END
    )
  );
END
$function$;

-- Bridge Platform Admin accounts created after the one-time v2 migration.
CREATE OR REPLACE FUNCTION app.sync_platform_admin_identity(p_admin_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
DECLARE
  admin_record RECORD;
  platform_role_id UUID;
  existing_role TEXT;
BEGIN
  SELECT id, username, email, password_hash, google_sub, status, created_at, updated_at
    INTO admin_record
    FROM public.platform_admins
   WHERE id = p_admin_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Platform Admin account % does not exist.', p_admin_id;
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
END
$function$;

-- Keep the approved School Admin's canonical membership aligned with
-- the platform-managed school assignment.
CREATE OR REPLACE FUNCTION app.sync_school_admin_membership(
  p_user_id UUID,
  p_school_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
DECLARE
  admin_role_id UUID;
  membership_id UUID;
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
    RETURNING id INTO membership_id;
  ELSE
    INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
    VALUES (p_user_id, p_school_id, admin_role_id, 'active')
    ON CONFLICT (school_id, user_id)
    DO UPDATE SET role_id = EXCLUDED.role_id, status = 'active'
    RETURNING id INTO membership_id;
  END IF;

  RETURN membership_id;
END
$function$;

-- Distinguish unknown legacy tokens from canonical tokens that are expired,
-- revoked, or attached to a disabled membership. A known canonical token must
-- never fall back to a still-present legacy copy.
CREATE OR REPLACE FUNCTION app.auth_session_exists(p_token_hash CHAR(64))
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.auth_sessions AS session
    WHERE session.refresh_token_hash = p_token_hash
  )
$function$;

-- The BYPASSRLS role owns only these narrowly scoped helper functions. It is
-- not granted to the application role and receives narrowly scoped column/table privileges.
ALTER FUNCTION app.current_user_id() OWNER TO app_internal;
ALTER FUNCTION app.current_school_id() OWNER TO app_internal;
ALTER FUNCTION app.current_role_key() OWNER TO app_internal;
ALTER FUNCTION app.has_current_permission(TEXT) OWNER TO app_internal;
ALTER FUNCTION app.is_registration_membership_valid(UUID, UUID, UUID, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.current_email() OWNER TO app_internal;
ALTER FUNCTION app.is_member_of(UUID) OWNER TO app_internal;
ALTER FUNCTION app.is_enrolled(UUID) OWNER TO app_internal;
ALTER FUNCTION app.resolve_auth_session(CHAR) OWNER TO app_internal;
ALTER FUNCTION app.find_student_login_account(UUID, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.get_staff_login_account(UUID, UUID, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.reset_student_password(UUID, TEXT, CHAR, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.sync_legacy_user_permissions() OWNER TO app_internal;
ALTER FUNCTION app.auth_session_exists(CHAR) OWNER TO app_internal;
ALTER FUNCTION app.create_unassigned_teacher_membership(UUID, UUID) OWNER TO app_internal;
ALTER FUNCTION app.accept_teacher_invitation(UUID, TEXT, TEXT, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.sync_school_admin_membership(UUID, UUID) OWNER TO app_internal;
ALTER FUNCTION app.sync_platform_admin_identity(UUID) OWNER TO app_internal;
ALTER FUNCTION app.has_platform_permission(TEXT) OWNER TO app_internal;
ALTER FUNCTION app.has_platform_school_permission(UUID, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.get_platform_school_courses(UUID) OWNER TO app_internal;
ALTER FUNCTION app.get_platform_school_classes(UUID) OWNER TO app_internal;
ALTER FUNCTION app.create_platform_school_class(UUID, TEXT) OWNER TO app_internal;
ALTER FUNCTION app.get_platform_school_assignments(UUID) OWNER TO app_internal;
ALTER FUNCTION app.set_platform_school_course_assignment(UUID, UUID, UUID, BOOLEAN) OWNER TO app_internal;
ALTER FUNCTION app.assign_teacher(UUID, UUID, UUID, BOOLEAN) OWNER TO app_internal;

GRANT USAGE ON SCHEMA public, app TO app_internal;
GRANT SELECT (id, status, email, role, school_id, first_name, middle_name, last_name, username, password_hash, google_sub, auth_method)
  ON public.users TO app_internal;
GRANT INSERT ON public.users TO app_internal;
GRANT SELECT (id, first_name, last_name, email, accepted_at, revoked_at, expires_at)
  ON public.teacher_invitations TO app_internal;
GRANT UPDATE (accepted_at) ON public.teacher_invitations TO app_internal;
GRANT UPDATE (password_hash, must_change_password, password_changed_at, updated_at)
  ON public.users TO app_internal;
GRANT SELECT (school_id, user_id, code_hash, expires_at, used_at)
  ON public.student_password_reset_codes TO app_internal;
GRANT UPDATE (used_at) ON public.student_password_reset_codes TO app_internal;
GRANT SELECT (school_id, user_id, revoked_at)
  ON public.school_user_sessions TO app_internal;
GRANT UPDATE (revoked_at) ON public.school_user_sessions TO app_internal;
GRANT SELECT (id, username, email, password_hash, google_sub, status, is_super_admin, created_at, updated_at)
  ON public.platform_admins TO app_internal;
GRANT SELECT (id, first_name, middle_name, last_name, username, email, role, school_id, status)
  ON public.users TO kidstech_app;
GRANT INSERT ON public.users TO kidstech_app, app_api;
GRANT SELECT (id, user_id, school_id, role_id, status)
  ON public.school_memberships TO app_internal;
GRANT SELECT (id, email, accepted_at, revoked_at, expires_at)
  ON public.teacher_invitations TO app_internal;
GRANT INSERT (user_id, school_id, role_id, status)
  ON public.school_memberships TO app_internal;
GRANT INSERT (id, school_id, first_name, middle_name, last_name, username, email, password_hash, google_sub, role, status, created_at, updated_at, full_name, is_active)
  ON public.users TO app_internal;
GRANT UPDATE (role_id, status)
  ON public.school_memberships TO app_internal;
GRANT SELECT (id, key, school_id)
  ON public.roles TO app_internal;
GRANT SELECT (id, status)
  ON public.schools TO app_internal;
GRANT SELECT (id, key)
  ON public.permissions TO app_internal;
GRANT SELECT ON public.role_permissions TO app_internal;
GRANT SELECT (user_id, school_id, permission_id, effect)
  ON public.user_permission_overrides TO app_internal;
GRANT INSERT (user_id, school_id, permission_id, effect, reason, created_by), DELETE
  ON public.user_permission_overrides TO app_internal;
GRANT SELECT (user_id, role, permissions, granted_by)
  ON public.user_access_permissions TO app_internal;
GRANT SELECT (id, school_id, name)
  ON public.classes TO app_internal;
GRANT INSERT (school_id, name) ON public.classes TO app_internal;
GRANT SELECT (school_id, class_id, course_id, status, assigned_at),
      INSERT (school_id, class_id, course_id),
      UPDATE (status, assigned_at),
      DELETE
  ON public.class_courses TO app_internal;
GRANT SELECT (id, name, code, description, status)
  ON public.courses TO app_internal;
GRANT UPDATE (school_id, updated_at)
  ON public.users TO app_internal;
GRANT SELECT (teacher_id, role_type, class_id, assigned_at)
  ON public.teacher_assignments TO app_internal;
GRANT INSERT (school_id, teacher_id, role_type, class_id, assigned_by, is_class_teacher, assigned_at, updated_at)
  ON public.teacher_assignments TO app_internal;
GRANT DELETE ON public.teacher_assignments TO app_internal;
GRANT INSERT (school_id, actor_user_id, actor_type, action, resource_type, resource_id, before_data, after_data)
  ON public.audit_logs TO app_internal;
GRANT SELECT (student_id, class_id, school_id, status)
  ON public.student_enrolments TO app_internal;
GRANT SELECT (id, user_id, membership_id, refresh_token_hash, expires_at, revoked_at)
  ON public.auth_sessions TO app_internal;
GRANT UPDATE (revoked_at) ON public.auth_sessions TO app_internal;
REVOKE CREATE ON SCHEMA app FROM app_internal;

REVOKE ALL ON FUNCTION app.current_user_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.current_school_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.current_role_key() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.has_current_permission(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.is_registration_membership_valid(UUID, UUID, UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.current_email() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.is_member_of(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.is_enrolled(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.resolve_auth_session(CHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.auth_session_exists(CHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.create_unassigned_teacher_membership(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.accept_teacher_invitation(UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.sync_school_admin_membership(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.sync_platform_admin_identity(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.has_platform_permission(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.has_platform_school_permission(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.get_platform_school_courses(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.get_platform_school_classes(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.create_platform_school_class(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.get_platform_school_assignments(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.set_platform_school_course_assignment(UUID, UUID, UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.assign_teacher(UUID, UUID, UUID, BOOLEAN) FROM PUBLIC;

GRANT USAGE ON SCHEMA app TO kidstech_app, app_api, kidstech_platform;
GRANT EXECUTE ON FUNCTION app.current_user_id() TO kidstech_app, app_api, kidstech_platform;
GRANT EXECUTE ON FUNCTION app.current_school_id() TO kidstech_app, app_api, kidstech_platform;
GRANT EXECUTE ON FUNCTION app.current_role_key() TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.has_current_permission(TEXT) TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.is_registration_membership_valid(UUID, UUID, UUID, TEXT) TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.current_email() TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.is_member_of(UUID) TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.is_enrolled(UUID) TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.resolve_auth_session(CHAR) TO kidstech_app, app_api;
REVOKE ALL ON FUNCTION app.find_student_login_account(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.sync_legacy_user_permissions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.find_student_login_account(UUID, TEXT) TO kidstech_app, app_api;
REVOKE ALL ON FUNCTION app.get_staff_login_account(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.get_staff_login_account(UUID, UUID, TEXT) TO kidstech_app, app_api;
REVOKE ALL ON FUNCTION app.reset_student_password(UUID, TEXT, CHAR, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reset_student_password(UUID, TEXT, CHAR, TEXT) TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.auth_session_exists(CHAR) TO kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.create_unassigned_teacher_membership(UUID, UUID) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.accept_teacher_invitation(UUID, TEXT, TEXT, TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.sync_school_admin_membership(UUID, UUID) TO kidstech_platform;
-- sync_platform_admin_identity is migration/maintenance-only; no runtime route uses it.
GRANT EXECUTE ON FUNCTION app.has_platform_permission(TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.has_platform_school_permission(UUID, TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.get_platform_school_courses(UUID) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.get_platform_school_classes(UUID) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.create_platform_school_class(UUID, TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.get_platform_school_assignments(UUID) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.set_platform_school_course_assignment(UUID, UUID, UUID, BOOLEAN) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.assign_teacher(UUID, UUID, UUID, BOOLEAN) TO kidstech_platform;

-- The separate Platform Admin connection may resolve only its own
-- canonical global membership. It receives no general school-row visibility.
GRANT SELECT (id, role, status) ON public.users TO kidstech_platform;
GRANT SELECT (id, user_id, school_id, role_id, status)
  ON public.school_memberships TO kidstech_platform;
GRANT SELECT (id, key, school_id) ON public.roles TO kidstech_platform;

DROP POLICY IF EXISTS p_platform_membership_self ON public.school_memberships;
CREATE POLICY p_platform_membership_self ON public.school_memberships
  FOR SELECT TO kidstech_platform
  USING (user_id = app.current_user_id());

DROP POLICY IF EXISTS p_platform_global_roles ON public.roles;
CREATE POLICY p_platform_global_roles ON public.roles
  FOR SELECT TO kidstech_platform
  USING (school_id IS NULL);

-- Explicitly authorized Platform Admins may use messaging tables only while
-- a transaction carries the selected school context and access override.
GRANT SELECT (id, school_id, first_name, last_name, username, role, status)
  ON public.users TO kidstech_platform;
GRANT SELECT, INSERT, UPDATE
  ON public.conversations, public.conversation_participants TO kidstech_platform;
GRANT SELECT, INSERT ON public.messages TO kidstech_platform;

DROP POLICY IF EXISTS p_platform_school_access ON public.conversations;
CREATE POLICY p_platform_school_access ON public.conversations
  FOR ALL TO kidstech_platform
  USING (
    school_id = app.current_school_id()
    AND app.has_platform_school_permission(school_id, 'platform.school.access')
  )
  WITH CHECK (
    school_id = app.current_school_id()
    AND app.has_platform_school_permission(school_id, 'platform.school.access')
  );

DROP POLICY IF EXISTS p_platform_school_access ON public.conversation_participants;
CREATE POLICY p_platform_school_access ON public.conversation_participants
  FOR ALL TO kidstech_platform
  USING (
    school_id = app.current_school_id()
    AND app.has_platform_school_permission(school_id, 'platform.school.access')
  )
  WITH CHECK (
    school_id = app.current_school_id()
    AND app.has_platform_school_permission(school_id, 'platform.school.access')
  );

DROP POLICY IF EXISTS p_platform_school_access ON public.messages;
CREATE POLICY p_platform_school_access ON public.messages
  FOR ALL TO kidstech_platform
  USING (
    school_id = app.current_school_id()
    AND app.has_platform_school_permission(school_id, 'platform.school.access')
  )
  WITH CHECK (
    school_id = app.current_school_id()
    AND app.has_platform_school_permission(school_id, 'platform.school.access')
  );

-- Exactly 30 tenant-keyed tables are protected. Several tables permit NULL
-- school_id for global records. NULL never grants access to school rows;
-- global role templates are intentionally readable by school members.
DO $$
DECLARE
  table_name TEXT;
  tenant_tables TEXT[] := ARRAY[
    'school_memberships',
    'school_invitations',
    'academic_years',
    'user_permission_overrides',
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
    'audit_logs',
    'file_assets',
    'school_settings',
    'roles'
  ];
BEGIN
  -- The canonical model contains 30 distinct tenant-keyed tables.
  tenant_tables := ARRAY(
    SELECT DISTINCT item.table_name
      FROM unnest(tenant_tables) AS item(table_name)
  );

  IF cardinality(tenant_tables) <> 30 THEN
    RAISE EXCEPTION
      'Stage 10 tenant table inventory mismatch: expected 30 unique entries, found %.',
      cardinality(tenant_tables);
  END IF;

  FOREACH table_name IN ARRAY tenant_tables LOOP
    IF to_regclass(format('public.%I', table_name)) IS NULL THEN
      RAISE EXCEPTION 'Stage 10 expected tenant table public.% to exist.', table_name;
    END IF;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS p_admin_all ON public.%I', table_name);
    EXECUTE format('DROP POLICY IF EXISTS p_tenant ON public.%I', table_name);
    -- Remove the legacy class-course policy created by the 20261229 bridge.
    -- PostgreSQL permissive policies are OR-combined, so leaving it would
    -- weaken the canonical membership-based policy installed below.
    IF table_name = 'class_courses' THEN
      EXECUTE 'DROP POLICY IF EXISTS class_courses_school_isolation ON public.class_courses';
    ELSIF table_name = 'conversations' THEN
      EXECUTE 'DROP POLICY IF EXISTS conversations_school_isolation ON public.conversations';
    ELSIF table_name = 'conversation_participants' THEN
      EXECUTE 'DROP POLICY IF EXISTS conversation_participants_school_isolation ON public.conversation_participants';
    ELSIF table_name = 'messages' THEN
      EXECUTE 'DROP POLICY IF EXISTS messages_school_isolation ON public.messages';
    END IF;

    EXECUTE format(
      'CREATE POLICY p_admin_all ON public.%I FOR ALL TO kidstech_app, app_api
       USING (
         (app.current_role_key() = %L AND school_id = app.current_school_id())
         OR (app.current_role_key() = %L AND school_id IS NULL)
       )
       WITH CHECK (
         (app.current_role_key() = %L AND school_id = app.current_school_id())
         OR (app.current_role_key() = %L AND school_id IS NULL)
       )',
      table_name, 'school_admin', 'platform_admin',
      'school_admin', 'platform_admin'
    );

    IF table_name = 'school_memberships' THEN
      EXECUTE format('DROP POLICY IF EXISTS p_registration ON public.%I', table_name);
      EXECUTE format(
        'CREATE POLICY p_tenant ON public.%I FOR SELECT TO kidstech_app, app_api
         USING (user_id = app.current_user_id())',
        table_name
      );
      EXECUTE format(
        'CREATE POLICY p_registration ON public.%I FOR INSERT TO kidstech_app, app_api
         WITH CHECK (
           school_memberships.school_id = app.current_school_id()
           AND app.current_user_id() IS NULL
           AND app.is_registration_membership_valid(
             school_memberships.user_id,
             school_memberships.school_id,
             school_memberships.role_id,
             school_memberships.status
           )
         )',
        table_name
      );
    ELSIF table_name = 'school_invitations' THEN
      EXECUTE format(
        'CREATE POLICY p_tenant ON public.%I FOR ALL TO kidstech_app, app_api
         USING (FALSE) WITH CHECK (FALSE)',
        table_name
      );
    ELSIF table_name = 'roles' THEN
      EXECUTE format(
        'CREATE POLICY p_tenant ON public.%I FOR SELECT TO kidstech_app, app_api
         USING (
           school_id IS NULL
           OR app.is_member_of(school_id)
           OR (app.current_user_id() IS NULL AND school_id = app.current_school_id())
         )',
        table_name
      );
    ELSIF table_name = 'user_permission_overrides' THEN
      EXECUTE format(
        'CREATE POLICY p_tenant ON public.%I FOR SELECT TO kidstech_app, app_api
         USING (
           user_id = app.current_user_id()
           AND (school_id IS NULL OR school_id = app.current_school_id())
         )',
        table_name
      );
    ELSIF table_name = 'audit_logs' THEN
      EXECUTE format(
        'CREATE POLICY p_tenant ON public.%I FOR INSERT TO kidstech_app, app_api
         WITH CHECK (
           school_id = app.current_school_id()
           AND actor_user_id = app.current_user_id()
           AND app.is_member_of(school_id)
         )',
        table_name
      );
    ELSE
      EXECUTE format(
        'CREATE POLICY p_tenant ON public.%I FOR ALL TO kidstech_app, app_api
         USING (
           app.is_member_of(school_id)
           OR (app.current_user_id() IS NULL AND school_id = app.current_school_id())
         )
         WITH CHECK (
           app.is_member_of(school_id)
           OR (app.current_user_id() IS NULL AND school_id = app.current_school_id())
         )',
        table_name
      );
    END IF;
  END LOOP;
END
$$;

-- Platform-wide audit visibility is an explicit per-admin permission.
-- School Admins remain limited to audit events from their active school.
DROP POLICY IF EXISTS p_admin_all ON public.audit_logs;
CREATE POLICY p_admin_all ON public.audit_logs
  FOR SELECT TO kidstech_app, app_api
  USING (
    (app.current_role_key() = 'school_admin'
      AND school_id = app.current_school_id())
    OR
    (app.current_role_key() = 'platform_admin'
      AND app.has_platform_permission('platform.audit.view'))
  );

-- Extend the legacy users policy to recognize a verified canonical principal.
-- School context remains the tenant boundary; global accounts are visible only
-- to their own canonical session (the legacy unassigned-admin clause is retained
-- temporarily for the existing staff-login flow).
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS users_school_isolation ON public.users;
DROP POLICY IF EXISTS p_users_self ON public.users;
DROP POLICY IF EXISTS p_users_school_admin ON public.users;
DROP POLICY IF EXISTS p_users_teacher_students ON public.users;
DROP POLICY IF EXISTS p_users_message_directory ON public.users;
DROP POLICY IF EXISTS p_users_registration ON public.users;
DROP POLICY IF EXISTS p_users_teacher_registration ON public.users;
DROP POLICY IF EXISTS p_users_platform_school ON public.users;
DROP POLICY IF EXISTS p_users_platform_admin_provisioning_insert ON public.users;

CREATE POLICY p_users_self ON public.users
  FOR ALL TO kidstech_app, app_api
  USING (id = app.current_user_id())
  WITH CHECK (id = app.current_user_id());

CREATE POLICY p_users_school_admin ON public.users
  FOR ALL TO kidstech_app, app_api
  USING (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
  )
  WITH CHECK (
    app.current_role_key() = 'school_admin'
    AND school_id = app.current_school_id()
  );

CREATE POLICY p_users_teacher_students ON public.users
  FOR SELECT TO kidstech_app, app_api
  USING (
    id = app.current_user_id()
    OR (
      app.current_role_key() = 'teacher'
      AND app.has_current_permission('teacher.class.view')
      AND school_id = app.current_school_id()
      AND EXISTS (
        SELECT 1
          FROM public.teacher_assignments AS assignment
          JOIN public.student_enrolments AS enrolment
            ON enrolment.school_id = assignment.school_id
           AND enrolment.class_id = assignment.class_id
           AND enrolment.status = 'active'
         WHERE assignment.teacher_id = app.current_user_id()
           AND assignment.school_id = app.current_school_id()
           AND assignment.class_id IS NOT NULL
           AND enrolment.student_id = users.id
      )
    )
  );

CREATE POLICY p_users_message_directory ON public.users
  FOR SELECT TO kidstech_app, app_api
  USING (
    school_id = app.current_school_id()
    AND (
      app.has_current_permission('messages.view')
      OR app.has_current_permission('messages.send')
    )
  );

CREATE POLICY p_users_registration ON public.users
  FOR INSERT TO kidstech_app, app_api
  WITH CHECK (
    app.current_user_id() IS NULL
    AND school_id = app.current_school_id()
    AND role = 'student'
    AND status = 'active'
    AND EXISTS (
      SELECT 1
        FROM public.schools AS school
       WHERE school.id = users.school_id
         AND school.status = 'active'
         AND school.registration_enabled = TRUE
    )
  );

CREATE POLICY p_users_teacher_registration ON public.users
  FOR INSERT TO kidstech_app, app_api
  WITH CHECK (
    app.current_user_id() IS NULL
    AND school_id = app.current_school_id()
    AND role = 'teacher'
    AND status = 'pending_approval'
    AND google_sub IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.schools AS school
       WHERE school.id = users.school_id
         AND school.status = 'active'
    )
  );

CREATE POLICY p_users_platform_school ON public.users
  FOR SELECT TO kidstech_platform
  USING (
    id = app.current_user_id()
    OR (
      school_id = app.current_school_id()
      AND app.has_platform_school_permission(school_id, 'platform.school.access')
    )
  );

-- Super Admins may provision and resolve only School Admin identity rows in
-- the explicitly selected school (or the unassigned queue). This is not
-- permission to browse the school's other user records.
GRANT INSERT ON public.users TO kidstech_platform;
GRANT SELECT (google_sub, auth_method, created_at) ON public.users TO kidstech_platform;

DROP POLICY IF EXISTS p_users_platform_admin_provisioning ON public.users;
CREATE POLICY p_users_platform_admin_provisioning ON public.users
  FOR SELECT TO kidstech_platform
  USING (
    role = 'school_admin'
    AND school_id IS NOT DISTINCT FROM app.current_school_id()
    AND EXISTS (
      SELECT 1
        FROM public.platform_admins AS admin
       WHERE admin.id = app.current_user_id()
         AND admin.status = 'active'
         AND admin.is_super_admin = TRUE
    )
  );

CREATE POLICY p_users_platform_admin_provisioning_insert ON public.users
  FOR INSERT TO kidstech_platform
  WITH CHECK (
    role = 'school_admin'
    AND school_id IS NOT DISTINCT FROM app.current_school_id()
    AND EXISTS (
      SELECT 1
        FROM public.platform_admins AS admin
       WHERE admin.id = app.current_user_id()
         AND admin.status = 'active'
         AND admin.is_super_admin = TRUE
    )
  );

-- Identity-scoped tables are protected separately from the 30 tenant tables.
ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_profiles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_user_profile_self ON public.user_profiles;
CREATE POLICY p_user_profile_self ON public.user_profiles
  FOR ALL TO kidstech_app, app_api
  USING (user_id = app.current_user_id())
  WITH CHECK (user_id = app.current_user_id());

ALTER TABLE public.auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_auth_session_self ON public.auth_sessions;
CREATE POLICY p_auth_session_self ON public.auth_sessions
  FOR ALL TO kidstech_app, app_api
  USING (user_id = app.current_user_id())
  WITH CHECK (user_id = app.current_user_id());

-- The v2 chain is executed by a DBA so helper ownership and FORCE RLS are
-- applied safely. Explicitly grant runtime table access rather than relying
-- on default privileges belonging to the old migration owner.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.roles,
  public.user_profiles,
  public.school_memberships,
  public.auth_sessions,
  public.school_invitations,
  public.academic_years,
  public.role_permissions,
  public.user_permission_overrides,
  public.student_enrolments,
  public.class_courses,
  public.teacher_assignments,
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
  public.conversations,
  public.conversation_participants,
  public.messages,
  public.notifications,
  public.file_assets,
  public.school_settings,
  public.platform_settings
TO kidstech_app;

GRANT SELECT ON public.permissions TO kidstech_app;
GRANT SELECT, INSERT ON public.audit_logs TO kidstech_app;

-- Revalidate the acting Super Admin inside the legacy assignment function;
-- a caller-supplied school-admin/application ID is never proof of authority.
CREATE OR REPLACE FUNCTION public.platform_assign_school_admin(
  p_application_id UUID,
  p_school_id UUID,
  p_permissions JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
END
$function$;

-- The legacy assignment function updates several legacy identity tables.
-- Keep its SECURITY DEFINER owner explicit; its body independently validates
-- the transaction-local Super Admin identity before performing any write.
ALTER FUNCTION public.platform_assign_school_admin(UUID, UUID, JSONB) OWNER TO postgres;

-- Legacy teacher SECURITY DEFINER functions are retained only for the
-- compatibility login/directory paths. They must not remain executable by
-- PUBLIC or the ordinary school application role.
REVOKE ALL ON FUNCTION public.platform_assign_teacher(UUID, UUID, UUID, BOOLEAN, UUID)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.platform_list_teachers()
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.find_teacher_login_account(TEXT)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.find_teacher_session(TEXT)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.find_teacher_password_login_account(TEXT)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.get_platform_dashboard_statistics()
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.platform_list_access_control_users(TEXT, UUID)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.platform_set_access_control_permissions(UUID, TEXT, JSONB, UUID)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.find_school_user_session(TEXT)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.find_staff_login_account(TEXT, TEXT)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.find_school_admin_login_account(TEXT)
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.platform_assign_school_admin(UUID, UUID, JSONB)
  FROM PUBLIC, kidstech_app, app_api;

-- These compatibility functions are called only through the separately
-- authenticated Platform Admin/teacher connection.
GRANT EXECUTE ON FUNCTION public.platform_list_teachers() TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.find_teacher_login_account(TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.find_teacher_session(TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.find_teacher_password_login_account(TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.get_platform_dashboard_statistics() TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.platform_list_access_control_users(TEXT, UUID) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.platform_set_access_control_permissions(UUID, TEXT, JSONB, UUID) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.find_school_user_session(TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.find_staff_login_account(TEXT, TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.find_school_admin_login_account(TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.platform_assign_school_admin(UUID, UUID, JSONB) TO kidstech_platform;

COMMENT ON FUNCTION app.current_role_key() IS
  'Returns the role key from the verified active school_memberships row for this transaction.';
COMMENT ON FUNCTION app.is_member_of(UUID) IS
  'Checks active membership using canonical database identity; NULL matches a global membership.';
COMMENT ON FUNCTION app.is_enrolled(UUID) IS
  'Checks active student enrolment in the current school context.';
