-- M0023: allow School Admins to publish learning materials within their school.
BEGIN;

INSERT INTO public.permissions (key, module, action, description)
VALUES (
  'academics.materials.manage',
  'academics.materials',
  'manage',
  'Publish and manage learning materials for classes in the school'
)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT role.id, permission.id
  FROM public.roles AS role
  JOIN public.permissions AS permission
    ON permission.key = 'academics.materials.manage'
 WHERE role.key = 'school_admin'
   AND role.school_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
