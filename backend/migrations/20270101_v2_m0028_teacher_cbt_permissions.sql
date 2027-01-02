-- Enable teacher CBT and report workflows. Every route still enforces
-- assigned subject/class scope in addition to these role-level capabilities.
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT role_row.id, permission.id
  FROM public.roles role_row
  JOIN public.permissions permission
    ON permission.key IN ('exams.view','exams.manage','results.view','results.manage')
 WHERE role_row.key='teacher'
   AND role_row.school_id IS NULL
ON CONFLICT (role_id,permission_id) DO NOTHING;
