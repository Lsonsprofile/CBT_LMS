-- M0022: give student memberships read-only access to their class learning materials.
-- Explicit user-level denials remain authoritative in effective permission evaluation.
BEGIN;

INSERT INTO public.permissions (key, module, action, description)
VALUES (
  'student.materials.view',
  'student.materials',
  'view',
  'View learning materials assigned to the student current class'
)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT role.id, permission.id
  FROM public.roles AS role
  JOIN public.permissions AS permission
    ON permission.key = 'student.materials.view'
 WHERE role.key = 'student'
   AND role.school_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
