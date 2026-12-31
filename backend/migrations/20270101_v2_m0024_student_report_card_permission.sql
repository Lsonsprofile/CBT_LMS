-- Students can view only their own published report cards through the student API.
-- Tenant membership and row-level security remain mandatory independently.
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT role_row.id, permission.id
  FROM public.roles AS role_row
  JOIN public.permissions AS permission
    ON permission.key = 'student.results.view'
 WHERE role_row.key = 'student'
   AND role_row.school_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;
