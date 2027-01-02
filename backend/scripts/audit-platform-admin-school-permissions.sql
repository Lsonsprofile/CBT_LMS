-- READ-ONLY audit: effective Platform Admin school-workspace permissions.
-- Run against kidstech_global_1 on port 5432. This script changes no data.
-- Platform Admin role grants apply to every active school unless explicitly denied.

WITH platform_admins AS (
  SELECT
    u.id AS user_id,
    u.username,
    u.email,
    u.status AS user_status,
    m.status AS global_membership_status,
    r.key AS global_role,
    m.role_id
  FROM public.users u
  LEFT JOIN public.school_memberships m
    ON m.user_id = u.id
   AND m.school_id IS NULL
   AND m.status = 'active'
  LEFT JOIN public.roles r
    ON r.id = m.role_id
  WHERE u.role = 'platform_admin'
),
required_permissions(permission_key) AS (
  VALUES
    ('platform.school.access'::text),
    ('platform.school.academic.manage'::text)
)
SELECT
  a.user_id,
  a.username,
  a.email,
  a.user_status,
  a.global_membership_status,
  a.global_role,
  s.id AS school_id,
  s.name AS school_name,
  rp.permission_key,
  p.id IS NOT NULL AS permission_is_registered,
  COALESCE(o.effect, 'NOT SET') AS school_override,
  (role_permission.permission_id IS NOT NULL) AS platform_admin_role_grant,
  CASE
    WHEN a.user_status <> 'active' THEN 'FAIL: platform admin account inactive'
    WHEN a.global_membership_status IS DISTINCT FROM 'active' THEN 'FAIL: active global platform membership missing'
    WHEN a.global_role IS DISTINCT FROM 'platform_admin' THEN 'FAIL: global platform_admin role missing'
    WHEN p.id IS NULL THEN 'FAIL: permission catalog entry missing'
    WHEN o.effect = 'deny' THEN 'FAIL: explicit school deny'
    WHEN o.effect = 'allow' THEN 'PASS: explicit school allow'
    WHEN role_permission.permission_id IS NOT NULL THEN 'PASS: inherited platform_admin role grant'
    ELSE 'MISSING: platform_admin role grant required'
  END AS audit_result
FROM platform_admins a
CROSS JOIN public.schools s
CROSS JOIN required_permissions rp
LEFT JOIN public.permissions p
  ON p.key = rp.permission_key
LEFT JOIN public.user_permission_overrides o
  ON o.user_id = a.user_id
 AND o.school_id = s.id
 AND o.permission_id = p.id
LEFT JOIN public.role_permissions role_permission
  ON role_permission.role_id = a.role_id
 AND role_permission.permission_id = p.id
WHERE s.status = 'active'
ORDER BY a.email, s.name, rp.permission_key;
