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
  IF NOT EXISTS (
    SELECT 1 FROM public.schools
    WHERE id = p_school_id AND status = 'active'
  ) THEN
    RETURN FALSE;
  END IF;

  SELECT id INTO v_user_id
  FROM public.users
  WHERE role = 'school_admin'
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
