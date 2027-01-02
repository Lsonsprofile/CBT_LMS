-- Platform Admins inherit school-workspace permissions across every active school.
-- Explicit per-school denies remain authoritative; explicit allows remain supported.
-- Tenant RLS and school membership boundaries for non-platform users are unchanged.

BEGIN;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.roles
    WHERE key = 'platform_admin' AND school_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Global platform_admin role is missing; no changes made.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.permissions WHERE key = 'platform.school.access') THEN
    RAISE EXCEPTION 'Permission platform.school.access is missing; no changes made.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.permissions WHERE key = 'platform.school.academic.manage') THEN
    RAISE EXCEPTION 'Permission platform.school.academic.manage is missing; no changes made.';
  END IF;

  IF pg_catalog.to_regprocedure('app.current_user_id()') IS NULL THEN
    RAISE EXCEPTION 'app.current_user_id() is missing; no changes made.';
  END IF;
END
$preflight$;

-- These are role capabilities, not per-user/per-school grants.
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT role_record.id, permission.id
FROM public.roles AS role_record
CROSS JOIN public.permissions AS permission
WHERE role_record.key = 'platform_admin'
  AND role_record.school_id IS NULL
  AND permission.key IN (
    'platform.school.access',
    'platform.school.academic.manage'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;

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
    JOIN public.schools AS school
      ON school.id = p_school_id
     AND school.status = 'active'
    LEFT JOIN public.role_permissions AS role_permission
      ON role_permission.role_id = membership.role_id
     AND role_permission.permission_id = permission.id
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
$function$;

COMMIT;
