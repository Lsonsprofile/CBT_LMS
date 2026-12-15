-- Separate platform administration from school-scoped application access.
-- Migration 001 and 002 remain unchanged.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'kidstech_platform'
  ) THEN
    CREATE ROLE kidstech_platform
      NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

-- The platform role must be able to connect to the database, but it remains
-- NOLOGIN until an administrator explicitly enables login and sets a password.
DO $$
BEGIN
  EXECUTE format(
    'GRANT CONNECT ON DATABASE %I TO kidstech_platform',
    current_database()
  );
END
$$;

-- The school application must not read or modify platform administrator
-- accounts or school creation authorisation codes.
REVOKE ALL PRIVILEGES
  ON TABLE platform_admins, school_creation_codes
  FROM kidstech_app;

-- School registration needs to list enabled schools, but school-scoped
-- application requests must not create, rename, or delete schools.
REVOKE INSERT, UPDATE, DELETE ON TABLE schools FROM kidstech_app;
GRANT SELECT ON TABLE schools TO kidstech_app;

-- Platform operations use a separate login and connection pool.
GRANT USAGE ON SCHEMA public TO kidstech_platform;
GRANT SELECT, INSERT, UPDATE
  ON TABLE platform_admins, school_creation_codes
  TO kidstech_platform;
GRANT SELECT, INSERT, UPDATE
  ON TABLE schools
  TO kidstech_platform;

-- No DELETE privileges are granted for platform records or schools.
-- Revocation and deactivation are represented by status/timestamp fields.
