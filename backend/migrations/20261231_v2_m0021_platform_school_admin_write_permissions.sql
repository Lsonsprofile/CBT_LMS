-- M0021: restore only the column-level writes used by Platform Admin routes.
-- This migration deliberately does not grant broad table-level DML privileges.
-- The routes remain protected by requirePlatformAdmin / requireSuperAdmin.

DO $preflight$
DECLARE
  missing_roles TEXT[];
  missing_columns TEXT[];
BEGIN
  SELECT array_agg(required.role_name ORDER BY required.role_name)
    INTO missing_roles
    FROM unnest(ARRAY['kidstech_platform']::TEXT[]) AS required(role_name)
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_catalog.pg_roles AS existing
      WHERE existing.rolname = required.role_name
   );

  IF missing_roles IS NOT NULL THEN
    RAISE EXCEPTION 'M0021 prerequisite roles are missing: %',
      array_to_string(missing_roles, ', ');
  END IF;

  SELECT array_agg(format('public.%I.%I', required.table_name, required.column_name)
                   ORDER BY required.table_name, required.column_name)
    INTO missing_columns
    FROM (VALUES
      ('schools', 'name'),
      ('schools', 'slug'),
      ('schools', 'school_code'),
      ('schools', 'registration_enabled'),
      ('schools', 'status'),
      ('schools', 'updated_at'),
      ('schools', 'country'),
      ('schools', 'state'),
      ('schools', 'city'),
      ('schools', 'address'),
      ('school_admin_applications', 'status'),
      ('school_admin_applications', 'assigned_school_id'),
      ('school_admin_applications', 'permissions'),
      ('school_admin_applications', 'rejection_reason'),
      ('school_admin_applications', 'reviewed_at'),
      ('school_admin_identity_registry', 'user_id'),
      ('user_access_permissions', 'user_id'),
      ('user_access_permissions', 'role'),
      ('user_access_permissions', 'permissions'),
      ('user_access_permissions', 'granted_by'),
      ('user_access_permissions', 'updated_at')
    ) AS required(table_name, column_name)
    LEFT JOIN information_schema.columns AS existing
      ON existing.table_schema = 'public'
     AND existing.table_name = required.table_name
     AND existing.column_name = required.column_name
   WHERE existing.column_name IS NULL;

  IF missing_columns IS NOT NULL THEN
    RAISE EXCEPTION 'M0021 required columns are missing: %',
      array_to_string(missing_columns, ', ');
  END IF;
END;
$preflight$;

-- Remove any table-wide write grants for these workflows, then grant only
-- the exact columns referenced by the current route INSERT/UPDATE statements.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.schools
  FROM kidstech_platform;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.school_admin_applications
  FROM kidstech_platform;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.school_admin_identity_registry
  FROM kidstech_platform;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.user_access_permissions
  FROM kidstech_platform;

-- Platform school creation and status / profile updates.
GRANT INSERT (name, slug, school_code, registration_enabled, status)
  ON TABLE public.schools TO kidstech_platform;
GRANT UPDATE (status, country, state, city, address, updated_at)
  ON TABLE public.schools TO kidstech_platform;

-- School Admin application rejection and approval state transitions.
GRANT UPDATE (
  status, assigned_school_id, permissions, rejection_reason, reviewed_at
) ON TABLE public.school_admin_applications TO kidstech_platform;

-- Link the approved application identity to the newly created account.
GRANT UPDATE (user_id)
  ON TABLE public.school_admin_identity_registry TO kidstech_platform;

-- The School Admin approval / assignment route uses INSERT ... ON CONFLICT.
-- SELECT(user_id) is limited to the conflict key required by that statement.
GRANT SELECT (user_id)
  ON TABLE public.user_access_permissions TO kidstech_platform;
GRANT INSERT (user_id, role, permissions, granted_by, updated_at)
  ON TABLE public.user_access_permissions TO kidstech_platform;
GRANT UPDATE (role, permissions, granted_by, updated_at)
  ON TABLE public.user_access_permissions TO kidstech_platform;

COMMENT ON TABLE public.schools IS
  'School records; Platform Admin runtime writes are restricted to explicitly granted columns.';
COMMENT ON TABLE public.school_admin_applications IS
  'School Admin applications; Platform Admin runtime updates are restricted to review and assignment columns.';
COMMENT ON TABLE public.school_admin_identity_registry IS
  'Canonical School Admin identity links; Platform Admin runtime may update only user_id.';
COMMENT ON TABLE public.user_access_permissions IS
  'User permission overrides; Platform Admin runtime writes are restricted to the permission grant columns.';
