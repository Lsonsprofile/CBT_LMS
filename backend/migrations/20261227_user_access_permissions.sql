CREATE TABLE IF NOT EXISTS public.user_access_permissions (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('school_admin', 'teacher', 'student')),
  permissions JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(permissions) = 'object'),
  granted_by UUID NOT NULL REFERENCES public.platform_admins(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT user_access_permissions_role_matches_user
    CHECK (role IN ('school_admin', 'teacher', 'student'))
);

CREATE INDEX IF NOT EXISTS user_access_permissions_role_idx
  ON public.user_access_permissions (role, updated_at DESC);

-- Carry forward existing School Admin grants without widening access.
INSERT INTO public.user_access_permissions (user_id, role, permissions, granted_by)
SELECT account.id, 'school_admin', application.permissions, admin.id
FROM public.school_admin_applications AS application
JOIN public.users AS account
  ON account.id = application.id
 AND account.role = 'school_admin'
CROSS JOIN LATERAL (
  SELECT id FROM public.platform_admins ORDER BY created_at ASC LIMIT 1
) AS admin
WHERE application.status = 'approved'
  AND application.assigned_school_id IS NOT NULL
  AND application.permissions IS NOT NULL
ON CONFLICT (user_id) DO NOTHING;
