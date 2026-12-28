-- KidsTech v2 DBA-only prerequisite.
-- Run once as the database administrator before the v2 migration chain.
-- This file is under migrations/manual and is NOT picked up by migrate.ts.
--
-- app_api is a restricted group role inherited by kidstech_app.
-- app_internal is a non-login, narrowly privileged SECURITY DEFINER owner.
-- NEVER grant app_internal membership to kidstech_app or any application user.

DO $$
DECLARE
  role_state RECORD;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname = current_user
       AND (rolsuper OR rolcreaterole)
  ) THEN
    RAISE EXCEPTION 'Run this bootstrap as a PostgreSQL administrator with CREATEROLE.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kidstech_app') THEN
    RAISE EXCEPTION 'Expected existing application role kidstech_app was not found.';
  END IF;

  SELECT rolcanlogin, rolsuper, rolbypassrls
    INTO role_state
    FROM pg_roles
   WHERE rolname = 'kidstech_app';

  IF NOT role_state.rolcanlogin
     OR role_state.rolsuper
     OR role_state.rolbypassrls THEN
    RAISE EXCEPTION
      'kidstech_app must remain LOGIN, NOSUPERUSER and NOBYPASSRLS.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_api') THEN
    CREATE ROLE app_api NOLOGIN NOSUPERUSER NOBYPASSRLS;
  ELSE
    SELECT rolcanlogin, rolsuper, rolbypassrls
      INTO role_state
      FROM pg_roles
     WHERE rolname = 'app_api';

    IF role_state.rolcanlogin OR role_state.rolsuper OR role_state.rolbypassrls THEN
      RAISE EXCEPTION 'Existing app_api role has unsafe attributes; no changes made.';
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_internal') THEN
    CREATE ROLE app_internal NOLOGIN NOSUPERUSER BYPASSRLS;
  ELSE
    SELECT rolcanlogin, rolsuper, rolbypassrls
      INTO role_state
      FROM pg_roles
     WHERE rolname = 'app_internal';

    IF role_state.rolcanlogin OR role_state.rolsuper OR NOT role_state.rolbypassrls THEN
      RAISE EXCEPTION 'Existing app_internal role has unsafe attributes; no changes made.';
    END IF;
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS app;
GRANT USAGE, CREATE ON SCHEMA app TO app_internal;
GRANT USAGE ON SCHEMA public TO app_internal;

-- The application role inherits only the restricted API group role.
GRANT app_api TO kidstech_app;

-- Deliberately do not grant app_internal to kidstech_app.
