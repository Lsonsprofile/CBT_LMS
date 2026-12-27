
-- Persist the authentication method selected by School Admin applicants.
ALTER TABLE public.school_admin_applications
  ALTER COLUMN google_email DROP NOT NULL,
  ALTER COLUMN google_sub DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS auth_method VARCHAR(16) NOT NULL DEFAULT 'google',
  ADD COLUMN IF NOT EXISTS username VARCHAR(64),
  ADD COLUMN IF NOT EXISTS password_hash TEXT;

ALTER TABLE public.school_admin_applications
  DROP CONSTRAINT IF EXISTS school_admin_application_auth_method_check;
ALTER TABLE public.school_admin_applications
  ADD CONSTRAINT school_admin_application_auth_method_check CHECK (
    (auth_method = 'google' AND google_email IS NOT NULL AND google_sub IS NOT NULL
      AND username IS NULL AND password_hash IS NULL)
    OR
    (auth_method = 'kids_tech' AND google_email IS NULL AND google_sub IS NULL
      AND username IS NOT NULL AND password_hash IS NOT NULL)
  );

CREATE UNIQUE INDEX IF NOT EXISTS school_admin_applications_active_username_unique
  ON public.school_admin_applications (LOWER(username))
  WHERE auth_method = 'kids_tech'
    AND username IS NOT NULL
    AND status IN ('pending_approval', 'approved');

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS auth_method VARCHAR(16) NOT NULL DEFAULT 'google';

ALTER TABLE public.users
  DROP CONSTRAINT IF EXISTS users_school_admin_auth_method_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_school_admin_auth_method_check CHECK (
    role <> 'school_admin'
    OR auth_method = 'google'
    OR (auth_method = 'kids_tech' AND password_hash IS NOT NULL)
  );

DROP INDEX IF EXISTS public.users_school_admin_kids_tech_username_unique;
CREATE UNIQUE INDEX IF NOT EXISTS users_school_admin_username_unique
  ON public.users (LOWER(username))
  WHERE role = 'school_admin';

CREATE OR REPLACE FUNCTION public.platform_assign_school_admin(
  p_application_id UUID,
  p_school_id UUID,
  p_permissions JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
DECLARE
  v_user_id UUID;
  v_auth_method TEXT;
  v_username TEXT;
  v_google_sub TEXT;
BEGIN
  IF p_permissions ->> 'viewDashboard' IS DISTINCT FROM 'true' THEN
    RETURN FALSE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.schools
    WHERE id = p_school_id AND status = 'active'
  ) THEN
    RETURN FALSE;
  END IF;

  SELECT auth_method, username, google_sub
    INTO v_auth_method, v_username, v_google_sub
  FROM public.school_admin_applications
  WHERE id = p_application_id
    AND status = 'approved'
    AND assigned_school_id IS NULL;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  SELECT id INTO v_user_id
  FROM public.users
  WHERE role = 'school_admin'
    AND school_id IS NULL
    AND (
      (v_auth_method = 'google' AND google_sub = v_google_sub)
      OR (v_auth_method = 'kids_tech' AND LOWER(username) = LOWER(v_username))
    )
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RETURN FALSE;
  END IF;

  UPDATE public.users
  SET school_id = p_school_id, updated_at = NOW()
  WHERE id = v_user_id AND role = 'school_admin';

  UPDATE public.school_admin_applications
  SET assigned_school_id = p_school_id,
      permissions = p_permissions,
      reviewed_at = NOW()
  WHERE id = p_application_id AND status = 'approved';

  UPDATE public.school_user_sessions
  SET revoked_at = NOW()
  WHERE user_id = v_user_id AND revoked_at IS NULL;

  RETURN TRUE;
END;
$function$;

REVOKE ALL ON FUNCTION public.platform_assign_school_admin(UUID, UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.platform_assign_school_admin(UUID, UUID, JSONB) TO kidstech_app;
