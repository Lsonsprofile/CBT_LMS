-- Unassigned School Admins are global accounts, not members of a placeholder school.
ALTER TABLE public.users ALTER COLUMN school_id DROP NOT NULL;
ALTER TABLE public.school_user_sessions ALTER COLUMN school_id DROP NOT NULL;

DROP POLICY IF EXISTS users_school_isolation ON public.users;
CREATE POLICY users_school_isolation ON public.users
  USING (
    school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID
    OR (school_id IS NULL AND role = 'school_admin')
  )
  WITH CHECK (
    school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID
    OR (school_id IS NULL AND role = 'school_admin')
  );

DROP POLICY IF EXISTS school_user_sessions_school_isolation ON public.school_user_sessions;
CREATE POLICY school_user_sessions_school_isolation ON public.school_user_sessions
  USING (
    school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID
    OR (school_id IS NULL AND EXISTS (
      SELECT 1 FROM public.users AS account
      WHERE account.id = user_id AND account.role = 'school_admin' AND account.school_id IS NULL
    ))
  )
  WITH CHECK (
    school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID
    OR (school_id IS NULL AND EXISTS (
      SELECT 1 FROM public.users AS account
      WHERE account.id = user_id AND account.role = 'school_admin' AND account.school_id IS NULL
    ))
  );

CREATE OR REPLACE FUNCTION public.find_school_user_session(p_token_hash TEXT)
RETURNS TABLE (
  session_id UUID,
  school_id UUID,
  user_id UUID,
  first_name TEXT,
  middle_name TEXT,
  last_name TEXT,
  role TEXT,
  username TEXT,
  email TEXT
)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
  SELECT
    session.id,
    session.school_id,
    account.id,
    account.first_name::TEXT,
    account.middle_name::TEXT,
    account.last_name::TEXT,
    account.role::TEXT,
    account.username::TEXT,
    account.email::TEXT
  FROM public.school_user_sessions AS session
  JOIN public.users AS account
    ON account.id = session.user_id
   AND account.school_id IS NOT DISTINCT FROM session.school_id
  LEFT JOIN public.schools AS school
    ON school.id = session.school_id
  WHERE session.token_hash = p_token_hash
    AND session.revoked_at IS NULL
    AND session.expires_at > NOW()
    AND account.status = 'active'
    AND (session.school_id IS NULL OR school.status = 'active')
  LIMIT 1
$function$;

REVOKE ALL ON FUNCTION public.find_school_user_session(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.find_school_user_session(TEXT) TO kidstech_app;

-- Allow an approved School Admin to have an active platform account before school assignment.
ALTER TABLE public.school_admin_applications
  DROP CONSTRAINT IF EXISTS school_admin_application_assignment_check;

ALTER TABLE public.school_admin_applications
  ADD CONSTRAINT school_admin_application_assignment_check CHECK (
    (status = 'approved' AND (
      (assigned_school_id IS NULL AND permissions IS NULL)
      OR (assigned_school_id IS NOT NULL AND permissions IS NOT NULL)
    ))
    OR (status <> 'approved' AND assigned_school_id IS NULL AND permissions IS NULL)
  );

CREATE INDEX IF NOT EXISTS school_admin_applications_unassigned_idx
  ON public.school_admin_applications (status, reviewed_at DESC)
  WHERE status = 'approved' AND assigned_school_id IS NULL;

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

  SELECT id INTO v_user_id
  FROM public.users
  WHERE role = 'school_admin'
    AND school_id IS NULL
    AND google_sub = (
      SELECT google_sub FROM public.school_admin_applications
      WHERE id = p_application_id AND status = 'approved' AND assigned_school_id IS NULL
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

CREATE OR REPLACE FUNCTION public.find_staff_login_account(
  p_email TEXT,
  p_role TEXT
)
RETURNS TABLE (user_id UUID, school_id UUID, account_role TEXT)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
  SELECT account.id, account.school_id, account.role::TEXT
  FROM public.users AS account
  LEFT JOIN public.schools AS school ON school.id = account.school_id
  WHERE LOWER(BTRIM(account.email)) = LOWER(BTRIM(p_email))
    AND account.role IN ('teacher', 'school_admin')
    AND account.role = p_role
    AND (account.school_id IS NULL OR school.status = 'active')
$function$;

CREATE OR REPLACE FUNCTION public.find_school_admin_login_account(p_identity TEXT)
RETURNS TABLE (user_id UUID, school_id UUID, account_role TEXT)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
  SELECT account.id, account.school_id, account.role::TEXT
  FROM public.users AS account
  LEFT JOIN public.schools AS school ON school.id = account.school_id
  WHERE account.role = 'school_admin'
    AND (
      LOWER(BTRIM(account.username)) = LOWER(BTRIM(p_identity))
      OR LOWER(BTRIM(account.email)) = LOWER(BTRIM(p_identity))
    )
    AND (account.school_id IS NULL OR school.status = 'active')
$function$;

REVOKE ALL ON FUNCTION public.find_staff_login_account(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.find_school_admin_login_account(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.find_staff_login_account(TEXT, TEXT) TO kidstech_app;
GRANT EXECUTE ON FUNCTION public.find_school_admin_login_account(TEXT) TO kidstech_app;
