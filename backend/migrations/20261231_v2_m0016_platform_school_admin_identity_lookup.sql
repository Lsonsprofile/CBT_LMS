-- M0016: allow the Platform Admin assignment workflow to resolve only
-- the approved application's linked account identifier.
--
-- The route already performs the assignment and canonical membership sync in
-- one platform transaction. It needs these two columns to write the matching
-- legacy permission record; it does not need broad registry access.

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = 'kidstech_platform'
      AND rolcanlogin = TRUE
      AND rolsuper = FALSE
      AND rolbypassrls = FALSE
  ) THEN
    RAISE EXCEPTION 'M0016 requires a restricted LOGIN kidstech_platform role.';
  END IF;
  IF pg_catalog.to_regclass('public.school_admin_identity_registry') IS NULL THEN
    RAISE EXCEPTION 'M0016 requires public.school_admin_identity_registry.';
  END IF;
END;
$preflight$;

GRANT SELECT (application_id, user_id)
  ON public.school_admin_identity_registry TO kidstech_platform;
