-- Restore the school application's legacy-session compatibility path
-- without granting it EXECUTE on the broader legacy compatibility resolver.
--
-- Requires Stage 10 (app_internal helper ownership and column grants).
-- This function accepts only an opaque token hash and returns identity data
-- only for an active, unexpired, unrevoked school session with an active
-- matching canonical school membership.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_roles
     WHERE rolname = 'app_internal'
       AND rolcanlogin = FALSE
       AND rolsuper = FALSE
       AND rolbypassrls = TRUE
  ) THEN
    RAISE EXCEPTION
      'Required role app_internal is missing or unsafe.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_roles
     WHERE rolname = 'kidstech_app'
       AND rolcanlogin = TRUE
       AND rolsuper = FALSE
       AND rolbypassrls = FALSE
  ) THEN
    RAISE EXCEPTION
      'kidstech_app must be a LOGIN, NOSUPERUSER, NOBYPASSRLS application role.';
  END IF;
END;
$$;

-- Grant only the session columns referenced by this resolver.
-- M0010 already grants school_id, user_id and revoked_at; listing all six
-- here makes this migration's complete privilege requirement explicit.
GRANT SELECT (id, school_id, user_id, token_hash, expires_at, revoked_at)
  ON public.school_user_sessions TO app_internal;

CREATE OR REPLACE FUNCTION app.resolve_legacy_school_user_session(
  p_token_hash TEXT
)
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
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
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
   AND account.school_id = session.school_id
  JOIN public.schools AS school
    ON school.id = session.school_id
  WHERE session.token_hash = p_token_hash
    AND session.revoked_at IS NULL
    AND session.expires_at > NOW()
    AND account.status = 'active'
    AND school.status = 'active'
    AND EXISTS (
      SELECT 1
        FROM public.school_memberships AS membership
        JOIN public.roles AS role
          ON role.id = membership.role_id
         AND role.key = account.role
         AND role.school_id IS NULL
       WHERE membership.user_id = account.id
         AND membership.school_id = session.school_id
         AND membership.status = 'active'
    )
  LIMIT 1
$function$;

-- app_internal cannot create objects in app at runtime. Grant CREATE only
-- for the ownership transfer, then immediately restore the schema boundary.
GRANT CREATE ON SCHEMA app TO app_internal;
ALTER FUNCTION app.resolve_legacy_school_user_session(TEXT) OWNER TO app_internal;
REVOKE CREATE ON SCHEMA app FROM app_internal;

REVOKE ALL
  ON FUNCTION app.resolve_legacy_school_user_session(TEXT)
  FROM PUBLIC, app_api, kidstech_platform;
GRANT EXECUTE
  ON FUNCTION app.resolve_legacy_school_user_session(TEXT)
  TO kidstech_app;

COMMENT ON FUNCTION app.resolve_legacy_school_user_session(TEXT) IS
  'Resolves only active legacy school-user sessions by opaque token hash for the school application role.';
