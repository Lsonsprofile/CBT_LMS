-- Restore the canonical permission evaluation model for Platform Admins.
-- Global permissions inherit role grants; explicit user overrides take precedence.
-- School workspace permissions remain explicit per-user, per-school grants.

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
$function$;
