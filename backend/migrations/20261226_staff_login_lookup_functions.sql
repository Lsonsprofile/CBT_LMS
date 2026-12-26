-- Restricted cross-school staff account lookup for the authentication routes.
-- These functions return identifiers only; account details are fetched later
-- inside the selected school's RLS transaction.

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
  SELECT
    account.id,
    account.school_id,
    account.role::TEXT
  FROM public.users AS account
  JOIN public.schools AS school
    ON school.id = account.school_id
  WHERE LOWER(BTRIM(account.email)) = LOWER(BTRIM(p_email))
    AND account.role IN ('teacher', 'school_admin')
    AND account.role = p_role
    AND school.status = 'active'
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
  SELECT
    account.id,
    account.school_id,
    account.role::TEXT
  FROM public.users AS account
  JOIN public.schools AS school
    ON school.id = account.school_id
  WHERE account.role = 'school_admin'
    AND (
      LOWER(BTRIM(account.username)) = LOWER(BTRIM(p_identity))
      OR LOWER(BTRIM(account.email)) = LOWER(BTRIM(p_identity))
    )
    AND school.status = 'active'
$function$;

REVOKE ALL ON FUNCTION public.find_staff_login_account(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.find_school_admin_login_account(TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.find_staff_login_account(TEXT, TEXT) TO kidstech_app;
GRANT EXECUTE ON FUNCTION public.find_school_admin_login_account(TEXT) TO kidstech_app;

COMMENT ON FUNCTION public.find_staff_login_account(TEXT, TEXT) IS
  'Returns matching active-school staff account identifiers for email-based Google sign-in; account details remain protected by school RLS.';

COMMENT ON FUNCTION public.find_school_admin_login_account(TEXT) IS
  'Returns matching active-school administrator account identifiers for username/password sign-in; account details remain protected by school RLS.';
