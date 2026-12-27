-- Give existing students the minimum permission required to enter their dashboard.
-- Preserve any permission records already configured by a Platform Admin.
INSERT INTO public.user_access_permissions (user_id, role, permissions, granted_by)
SELECT student.id, 'student', jsonb_build_object('dashboard.view', TRUE), admin.id
FROM public.users AS student
CROSS JOIN LATERAL (
  SELECT id
  FROM public.platform_admins
  ORDER BY is_super_admin DESC, created_at ASC, id ASC
  LIMIT 1
) AS admin
WHERE student.role = 'student'
ON CONFLICT (user_id) DO NOTHING;
