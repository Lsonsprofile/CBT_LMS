-- KidsTech Global: narrow runtime privileges for global control tables.
-- Apply manually to kidstech_global_1 as the database migration administrator.
-- This preserves all rows and leaves the deliberate global-table RLS design unchanged.
-- The application role may read schools and create registration permission rows,
-- but cannot manage schools or read/change platform administrator identities.
-- The platform role receives only the writes used by current platform routes.

BEGIN;

DO $preflight$
BEGIN
  IF current_database() <> 'kidstech_global_1' THEN
    RAISE EXCEPTION 'Wrong database. Expected kidstech_global_1; no privileges changed.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kidstech_app')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kidstech_platform') THEN
    RAISE EXCEPTION 'Required runtime roles are missing; no privileges changed.';
  END IF;

  IF to_regclass('public.platform_admins') IS NULL
     OR to_regclass('public.schools') IS NULL
     OR to_regclass('public.user_access_permissions') IS NULL THEN
    RAISE EXCEPTION 'A required control table is missing; no privileges changed.';
  END IF;
END
$preflight$;

-- Platform identities are accessed only through PLATFORM_DATABASE_URL.
REVOKE ALL PRIVILEGES ON TABLE public.platform_admins FROM kidstech_app;

-- The application only reads the public school directory and registration state.
-- Platform routes perform school creation and updates through kidstech_platform.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.schools FROM kidstech_app;

-- Registration creates the initial permission row; it does not read or modify
-- existing permission rows directly. Platform routes need controlled upserts.
REVOKE ALL PRIVILEGES ON TABLE public.user_access_permissions
  FROM kidstech_app, kidstech_platform;

GRANT INSERT (user_id, role, permissions, granted_by)
  ON TABLE public.user_access_permissions TO kidstech_app;

GRANT INSERT (user_id, role, permissions, granted_by, updated_at),
      UPDATE (role, permissions, granted_by, updated_at)
  ON TABLE public.user_access_permissions TO kidstech_platform;

-- Platform school management routes insert these fields and update only
-- lifecycle/location metadata. SELECT remains the existing narrow platform grant.
GRANT INSERT (name, slug, school_code, registration_enabled, status)
  ON TABLE public.schools TO kidstech_platform;

GRANT UPDATE (status, country, state, city, address, updated_at)
  ON TABLE public.schools TO kidstech_platform;

COMMIT;

-- Read-only verification. Expected: no app access to platform_admins;
-- app SELECT on schools but no write; app INSERT-only on permissions;
-- platform INSERT/column-UPDATE on schools and permissions.
SELECT
  table_name,
  grantee,
  privilege_type,
  is_grantable
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN ('platform_admins', 'schools', 'user_access_permissions')
  AND grantee IN ('kidstech_app', 'kidstech_platform')
ORDER BY table_name, grantee, privilege_type;

SELECT
  table_name,
  grantee,
  column_name,
  privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name IN ('schools', 'user_access_permissions')
  AND grantee IN ('kidstech_app', 'kidstech_platform')
ORDER BY table_name, grantee, column_name, privilege_type;
