-- Super Admin-only, tenant-independent access-control account lookup and updates.
-- SECURITY DEFINER with row_security=off is the established platform boundary:
-- the runtime role receives execute permission, not a general RLS bypass.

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
    SELECT 1 FROM public.platform_admins
    WHERE id = p_admin_id AND is_super_admin = TRUE AND status = 'active'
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

CREATE OR REPLACE FUNCTION public.platform_set_access_control_permissions(
  p_user_id UUID,
  p_role TEXT,
  p_permissions JSONB,
  p_admin_id UUID
)
RETURNS TABLE (school_id UUID)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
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
$function$;

REVOKE ALL ON FUNCTION public.platform_list_access_control_users(TEXT, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.platform_set_access_control_permissions(UUID, TEXT, JSONB, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.platform_list_access_control_users(TEXT, UUID) TO kidstech_app;
GRANT EXECUTE ON FUNCTION public.platform_set_access_control_permissions(UUID, TEXT, JSONB, UUID) TO kidstech_app;
