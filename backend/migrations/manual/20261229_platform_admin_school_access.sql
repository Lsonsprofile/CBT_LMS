-- One-time, narrowly scoped authorization for the existing Platform Admin
-- to access and manage academic assignments in KidsTech Global.
-- This does not grant access to any other school or user.

BEGIN;

DO $preflight$
BEGIN
  IF (SELECT COUNT(*) FROM public.users
       WHERE username = 'tadese'
         AND role = 'platform_admin'
         AND status = 'active') <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one active Platform Admin account named tadese.';
  END IF;

  IF (SELECT COUNT(*) FROM public.schools
       WHERE id = '11111111-1111-4111-8111-111111111111'::uuid
         AND name = 'KidsTech Global'
         AND status = 'active') <> 1 THEN
    RAISE EXCEPTION 'Expected the active KidsTech Global school record.';
  END IF;
END
$preflight$;

INSERT INTO public.permissions (key, module, action, description)
VALUES
  ('platform.school.access', 'platform.school', 'access',
   'Access an individually authorized school workspace'),
  ('platform.school.academic.manage', 'platform.school.academic', 'manage',
   'Manage academic records and assignments in an individually authorized school')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.user_permission_overrides
  (user_id, school_id, permission_id, effect, reason, created_by)
SELECT account.id,
       school.id,
       permission.id,
       'allow',
       'Authorized Platform Admin access to KidsTech Global academic workspace',
       account.id
FROM public.users AS account
CROSS JOIN public.schools AS school
JOIN public.permissions AS permission
  ON permission.key IN ('platform.school.access', 'platform.school.academic.manage')
WHERE account.username = 'tadese'
  AND account.role = 'platform_admin'
  AND account.status = 'active'
  AND school.id = '11111111-1111-4111-8111-111111111111'::uuid
  AND school.name = 'KidsTech Global'
  AND school.status = 'active'
ON CONFLICT (user_id, school_id, permission_id)
  WHERE school_id IS NOT NULL
DO UPDATE SET
  effect = 'allow',
  reason = EXCLUDED.reason,
  created_by = EXCLUDED.created_by;

COMMIT;
