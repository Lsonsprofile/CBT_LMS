-- M0020: restore canonical global Platform Admin permission evaluation.
-- M0010 temporarily replaced this function with an explicit-allow-only check,
-- which made the role_permissions grants seeded by M0004 ineffective.
-- Global role grants now apply unless a per-user override explicitly denies
-- or allows the capability. School-scoped permissions remain explicit grants
-- and continue to be evaluated by app.has_platform_school_permission().

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('public.permissions') IS NULL
     OR pg_catalog.to_regclass('public.role_permissions') IS NULL
     OR pg_catalog.to_regclass('public.user_permission_overrides') IS NULL
     OR pg_catalog.to_regclass('public.school_memberships') IS NULL
     OR pg_catalog.to_regclass('public.users') IS NULL
     OR pg_catalog.to_regprocedure('app.current_user_id()') IS NULL THEN
    RAISE EXCEPTION 'M0020 prerequisites are missing.';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION app.has_platform_permission(p_permission_key TEXT)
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
$function$;

-- CREATE OR REPLACE preserves the existing owner and EXECUTE grants.
