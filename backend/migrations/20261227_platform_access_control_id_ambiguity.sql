-- Qualify platform_admins.id to avoid collision with the RETURNS TABLE output column id.
CREATE OR REPLACE FUNCTION public.platform_list_access_control_users(
  p_role TEXT,
  p_admin_id UUID
)
RETURNS TABLE (
  id UUID,
  "firstName" TEXT,
  "lastName" TEXT,
  username TEXT,
  email TEXT,
  role TEXT,
  permissions JSONB
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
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
$function$;
