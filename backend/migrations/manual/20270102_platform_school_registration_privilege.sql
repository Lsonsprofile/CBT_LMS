-- Allow the platform runtime role to change only the student-registration flag.
-- Apply manually to kidstech_global_1 as the database migration administrator.
-- This is additive, preserves all rows, and does not change RLS or other grants.

BEGIN;

DO $preflight$
BEGIN
  IF current_database() <> 'kidstech_global_1' THEN
    RAISE EXCEPTION 'Wrong database. Expected kidstech_global_1; no privileges changed.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kidstech_platform') THEN
    RAISE EXCEPTION 'Required runtime role kidstech_platform is missing; no privileges changed.';
  END IF;

  IF to_regclass('public.schools') IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'schools'
         AND column_name = 'registration_enabled'
         AND data_type = 'boolean'
     ) THEN
    RAISE EXCEPTION 'Expected public.schools.registration_enabled boolean column is missing; no privileges changed.';
  END IF;
END
$preflight$;

GRANT UPDATE (registration_enabled)
  ON TABLE public.schools TO kidstech_platform;

COMMIT;

-- Verify the narrow column-level grant.
SELECT
  table_name,
  grantee,
  column_name,
  privilege_type,
  is_grantable
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name = 'schools'
  AND grantee = 'kidstech_platform'
  AND column_name = 'registration_enabled'
  AND privilege_type = 'UPDATE';
