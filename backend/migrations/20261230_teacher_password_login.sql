-- Allow invited teachers who register with KidsTech credentials to authenticate
-- without exposing password hashes through the general teacher directory lookup.
CREATE OR REPLACE FUNCTION public.find_teacher_password_login_account(p_email TEXT)
RETURNS TABLE (
  id UUID,
  first_name TEXT,
  last_name TEXT,
  email TEXT,
  password_hash TEXT,
  school_id UUID,
  status TEXT
)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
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
$function$;

REVOKE ALL ON FUNCTION public.find_teacher_password_login_account(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.find_teacher_password_login_account(TEXT) TO kidstech_app;
