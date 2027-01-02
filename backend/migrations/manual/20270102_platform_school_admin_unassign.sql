-- Safely unassign an approved School Admin without deleting the account.
-- Run only against kidstech_global_1 on port 5432.
CREATE OR REPLACE FUNCTION public.platform_unassign_school_admin(p_application_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
DECLARE
  v_user_id UUID;
BEGIN
  SELECT identity.user_id
    INTO v_user_id
  FROM public.school_admin_applications AS application
  JOIN public.school_admin_identity_registry AS identity
    ON identity.application_id = application.id
  WHERE application.id = p_application_id
    AND application.status = 'approved'
    AND application.assigned_school_id IS NOT NULL
    AND identity.user_id IS NOT NULL
  FOR UPDATE OF application;

  IF v_user_id IS NULL THEN
    RETURN FALSE;
  END IF;

  UPDATE public.users
  SET school_id = NULL, updated_at = NOW()
  WHERE id = v_user_id AND role = 'school_admin';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Approved School Admin account could not be unassigned.';
  END IF;

  PERFORM app.sync_school_admin_membership(v_user_id, NULL);

  DELETE FROM public.user_access_permissions
  WHERE user_id = v_user_id AND role = 'school_admin';

  UPDATE public.school_user_sessions
  SET revoked_at = NOW()
  WHERE user_id = v_user_id AND revoked_at IS NULL;

  UPDATE public.school_admin_applications
  SET assigned_school_id = NULL, permissions = NULL, reviewed_at = NOW()
  WHERE id = p_application_id AND status = 'approved';

  RETURN TRUE;
END;
$function$;

REVOKE ALL ON FUNCTION public.platform_unassign_school_admin(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.platform_unassign_school_admin(UUID) TO kidstech_platform;
