-- Give students a usable, read-only learning workspace by default.
-- Preserve explicit Super Admin decisions for any permission already configured.
INSERT INTO public.user_access_permissions (user_id, role, permissions, granted_by)
SELECT student.id, 'student', jsonb_build_object('dashboard.view', TRUE, 'student.courses.view', TRUE, 'student.timetable.view', TRUE, 'profile.view', TRUE), admin.id
FROM public.users AS student
CROSS JOIN LATERAL (
  SELECT id FROM public.platform_admins
  ORDER BY is_super_admin DESC, created_at ASC, id ASC LIMIT 1
) AS admin
WHERE student.role = 'student'
ON CONFLICT (user_id) DO UPDATE
SET permissions =
  jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          public.user_access_permissions.permissions,
          '{dashboard.view}',
          COALESCE(public.user_access_permissions.permissions -> 'dashboard.view', 'true'::jsonb), TRUE
        ),
        '{student.courses.view}',
        COALESCE(public.user_access_permissions.permissions -> 'student.courses.view', 'true'::jsonb), TRUE
      ),
      '{student.timetable.view}',
      COALESCE(public.user_access_permissions.permissions -> 'student.timetable.view', 'true'::jsonb), TRUE
    ),
    '{profile.view}',
    COALESCE(public.user_access_permissions.permissions -> 'profile.view', 'true'::jsonb), TRUE
  ),
  updated_at = NOW()
WHERE public.user_access_permissions.role = 'student';
