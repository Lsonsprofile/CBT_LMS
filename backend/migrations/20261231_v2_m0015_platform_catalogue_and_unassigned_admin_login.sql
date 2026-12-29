-- M0015: keep global catalogue writes behind a narrow definer function and
-- allow approved, unassigned School Admin identities to reach credential checks.

DO $preflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'app_internal') THEN
    RAISE EXCEPTION 'M0015 requires app_internal.';
  END IF;
  IF pg_catalog.to_regclass('public.courses') IS NULL
     OR pg_catalog.to_regclass('public.users') IS NULL
     OR pg_catalog.to_regclass('public.school_memberships') IS NULL
     OR pg_catalog.to_regclass('public.roles') IS NULL
     OR pg_catalog.to_regclass('public.schools') IS NULL THEN
    RAISE EXCEPTION 'M0015 prerequisite tables are missing.';
  END IF;
  IF pg_catalog.to_regprocedure('app.has_platform_permission(text)') IS NULL
     OR pg_catalog.to_regprocedure('app.get_unassigned_school_admin_login_account(uuid)') IS NULL
     OR pg_catalog.to_regprocedure('public.find_staff_login_account(text,text)') IS NULL
     OR pg_catalog.to_regprocedure('public.find_school_admin_login_account(text)') IS NULL THEN
    RAISE EXCEPTION 'M0015 prerequisite permission or login functions are missing.';
  END IF;
END;
$preflight$;

-- The platform connection cannot write directly to the global catalogue.
-- app_internal receives only the columns required by this SECURITY DEFINER
-- operation.
GRANT SELECT (id, name, code, description) ON public.courses TO app_internal;
GRANT INSERT (name, description) ON public.courses TO app_internal;

CREATE OR REPLACE FUNCTION app.create_platform_catalogue_course(
  p_name TEXT,
  p_description TEXT
)
RETURNS TABLE (
  id UUID,
  name TEXT,
  course_code TEXT,
  description TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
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
$function$;

ALTER FUNCTION app.create_platform_catalogue_course(TEXT, TEXT) OWNER TO app_internal;
REVOKE ALL ON FUNCTION app.create_platform_catalogue_course(TEXT, TEXT)
  FROM PUBLIC, kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION app.create_platform_catalogue_course(TEXT, TEXT)
  TO kidstech_platform;

-- Login lookup returns identifiers only. An unassigned School Admin is eligible
-- only when an active global school_admin membership exists; no school context
-- is fabricated and credential retrieval remains in the restricted app helper.
CREATE OR REPLACE FUNCTION public.find_staff_login_account(
  p_email TEXT,
  p_role TEXT
)
RETURNS TABLE (
  user_id UUID,
  school_id UUID,
  account_role TEXT
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.find_school_admin_login_account(
  p_identity TEXT
)
RETURNS TABLE (
  user_id UUID,
  school_id UUID,
  account_role TEXT
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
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
$function$;

-- Own the compatibility lookups with the constrained internal role rather
-- than leaving them owned by the migration superuser.
GRANT SELECT (id, email, username, role, school_id, status) ON public.users TO app_internal;
GRANT SELECT (id, user_id, school_id, role_id, status)
  ON public.school_memberships TO app_internal;
GRANT SELECT (id, key, school_id) ON public.roles TO app_internal;
GRANT SELECT (id, status) ON public.schools TO app_internal;

ALTER FUNCTION public.find_staff_login_account(TEXT, TEXT) OWNER TO app_internal;
ALTER FUNCTION public.find_school_admin_login_account(TEXT) OWNER TO app_internal;

REVOKE ALL ON FUNCTION public.find_staff_login_account(TEXT, TEXT) FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION public.find_school_admin_login_account(TEXT) FROM PUBLIC, kidstech_app, app_api;
GRANT EXECUTE ON FUNCTION public.find_staff_login_account(TEXT, TEXT) TO kidstech_platform;
GRANT EXECUTE ON FUNCTION public.find_school_admin_login_account(TEXT) TO kidstech_platform;
