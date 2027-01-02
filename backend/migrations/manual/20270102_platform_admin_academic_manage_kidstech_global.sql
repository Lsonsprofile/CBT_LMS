-- Narrowly grant academic-management access to the existing Platform Admin
-- for KidsTech Global only. No other school or account is changed.
-- Safe to rerun; refuses to overwrite an explicit deny.

BEGIN;

DO $preflight$
DECLARE
  target_user_id uuid;
  target_school_id uuid;
  academic_permission_id uuid;
BEGIN
  SELECT id INTO target_user_id
  FROM public.users
  WHERE username = 'tadese'
    AND email = 'admin@kidstechglobal.com'
    AND role = 'platform_admin'
    AND status = 'active';

  IF target_user_id IS NULL THEN
    RAISE EXCEPTION 'Expected the active Platform Admin tadese (admin@kidstechglobal.com). No changes made.';
  END IF;

  IF (SELECT COUNT(*) FROM public.users
      WHERE username = 'tadese'
        AND email = 'admin@kidstechglobal.com'
        AND role = 'platform_admin'
        AND status = 'active') <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one matching active Platform Admin. No changes made.';
  END IF;

  SELECT id INTO target_school_id
  FROM public.schools
  WHERE id = '11111111-1111-4111-8111-111111111111'::uuid
    AND name = 'KidsTech Global'
    AND status = 'active';

  IF target_school_id IS NULL THEN
    RAISE EXCEPTION 'Expected the active KidsTech Global school. No changes made.';
  END IF;

  SELECT id INTO academic_permission_id
  FROM public.permissions
  WHERE key = 'platform.school.academic.manage';

  IF academic_permission_id IS NULL THEN
    RAISE EXCEPTION 'Permission platform.school.academic.manage is missing from public.permissions. No changes made.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.user_permission_overrides
    WHERE user_id = target_user_id
      AND school_id = target_school_id
      AND permission_id = academic_permission_id
      AND effect = 'deny'
  ) THEN
    RAISE EXCEPTION 'An explicit deny exists for this permission. Review it manually; no changes made.';
  END IF;
END
$preflight$;

INSERT INTO public.user_permission_overrides
  (user_id, school_id, permission_id, effect, reason, created_by)
SELECT account.id,
       school.id,
       permission.id,
       'allow',
       'Explicit academic-management access for KidsTech Global',
       account.id
FROM public.users AS account
JOIN public.schools AS school
  ON school.id = '11111111-1111-4111-8111-111111111111'::uuid
 AND school.name = 'KidsTech Global'
 AND school.status = 'active'
JOIN public.permissions AS permission
  ON permission.key = 'platform.school.academic.manage'
WHERE account.username = 'tadese'
  AND account.email = 'admin@kidstechglobal.com'
  AND account.role = 'platform_admin'
  AND account.status = 'active'
ON CONFLICT (user_id, school_id, permission_id)
  WHERE school_id IS NOT NULL
DO NOTHING;

COMMIT;
