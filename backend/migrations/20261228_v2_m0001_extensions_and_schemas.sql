-- KidsTech Global Production Model v2
-- Stage 1/10: extensions and application schema.
-- Additive bootstrap only. Does not modify existing application tables or sessions.
-- Run with a migration role that can install these extensions and CREATE ROLE.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE SCHEMA IF NOT EXISTS app;

DO $$
DECLARE
  app_api_role RECORD;
BEGIN
  SELECT rolcanlogin, rolsuper, rolbypassrls
    INTO app_api_role
    FROM pg_roles
   WHERE rolname = 'app_api';

  IF NOT FOUND THEN
    IF NOT (SELECT rolsuper OR rolcreaterole FROM pg_roles WHERE rolname = current_user) THEN
      RAISE EXCEPTION
        'Cannot create app_api: migration role % lacks CREATEROLE. Run this migration with an authorized database administrator.',
        current_user;
    END IF;

    CREATE ROLE app_api NOLOGIN NOSUPERUSER NOBYPASSRLS;
  ELSE
    IF app_api_role.rolcanlogin OR app_api_role.rolsuper OR app_api_role.rolbypassrls THEN
      RAISE EXCEPTION
        'Existing app_api role has unsafe attributes; expected NOLOGIN, NOSUPERUSER, NOBYPASSRLS. No role attributes were changed.';
    END IF;
  END IF;
END
$$;

COMMENT ON SCHEMA app IS
  'KidsTech v2 security-definer helpers and session-context functions.';
