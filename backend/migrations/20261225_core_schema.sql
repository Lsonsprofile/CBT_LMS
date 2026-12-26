-- Core school-tenant schema required by student registration and authentication.
-- This migration is intentionally ordered before 20261226_student_profile_data.sql.

CREATE TABLE IF NOT EXISTS public.schools (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(160) NOT NULL,
  slug VARCHAR(80) NOT NULL UNIQUE,
  registration_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(20) NOT NULL DEFAULT 'suspended'
    CHECK (status IN ('active', 'suspended', 'deactivated')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Preserve the school identifier already used by the local registration-code
-- configuration in backend/data/schools.json.
INSERT INTO public.schools (id, name, slug, registration_enabled, status)
VALUES (
  '11111111-1111-4111-8111-111111111111',
  'KidsTech Global',
  'kidstech-global',
  TRUE,
  'active'
)
ON CONFLICT (id) DO UPDATE
SET name = EXCLUDED.name,
    slug = EXCLUDED.slug,
    registration_enabled = EXCLUDED.registration_enabled,
    status = EXCLUDED.status;

CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE RESTRICT,
  first_name VARCHAR(80) NOT NULL,
  middle_name VARCHAR(80),
  last_name VARCHAR(80) NOT NULL,
  username VARCHAR(64) NOT NULL,
  email VARCHAR(254),
  phone_number VARCHAR(32),
  password_hash TEXT,
  google_sub VARCHAR(255),
  role VARCHAR(20) NOT NULL
    CHECK (role IN ('student', 'teacher', 'school_admin')),
  status VARCHAR(24) NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'pending_approval', 'rejected', 'suspended')),
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  password_changed_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  approved_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  rejection_reason VARCHAR(500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT users_school_username_unique UNIQUE (school_id, username)
);

CREATE UNIQUE INDEX IF NOT EXISTS users_school_email_unique
  ON public.users (school_id, LOWER(email))
  WHERE email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub_unique
  ON public.users (google_sub)
  WHERE google_sub IS NOT NULL;

CREATE INDEX IF NOT EXISTS users_school_role_status_idx
  ON public.users (school_id, role, status);

CREATE TABLE IF NOT EXISTS public.school_user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS school_user_sessions_user_idx
  ON public.school_user_sessions (school_id, user_id)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.student_password_reset_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  code_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS student_password_reset_codes_lookup_idx
  ON public.student_password_reset_codes (school_id, user_id, expires_at)
  WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS public.student_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  code_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses > 0),
  uses INTEGER NOT NULL DEFAULT 0 CHECK (uses >= 0 AND uses <= max_uses),
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT student_invitations_school_code_unique UNIQUE (school_id, code_hash)
);

-- Tenant isolation for application-owned tables. The application sets
-- app.current_school_id transaction-locally in withSchoolTransaction().
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.school_user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_password_reset_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_invitations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS users_school_isolation ON public.users;
CREATE POLICY users_school_isolation ON public.users
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS school_user_sessions_school_isolation ON public.school_user_sessions;
CREATE POLICY school_user_sessions_school_isolation ON public.school_user_sessions
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS student_password_reset_codes_school_isolation ON public.student_password_reset_codes;
CREATE POLICY student_password_reset_codes_school_isolation ON public.student_password_reset_codes
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS student_invitations_school_isolation ON public.student_invitations;
CREATE POLICY student_invitations_school_isolation ON public.student_invitations
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

-- Resolve an opaque session token without exposing session rows to callers
-- that do not yet know the tenant ID. Only the token hash is accepted.
CREATE OR REPLACE FUNCTION public.find_school_user_session(p_token_hash TEXT)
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
SECURITY DEFINER
SET search_path = pg_catalog, public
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
  LIMIT 1
$function$;

REVOKE ALL ON FUNCTION public.find_school_user_session(TEXT) FROM PUBLIC;

-- The app role is a non-superuser. RLS remains the tenant boundary for
-- tenant-owned rows; schools is intentionally readable for school selection.
GRANT USAGE ON SCHEMA public TO kidstech_app;
GRANT SELECT ON public.schools TO kidstech_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.users,
     public.school_user_sessions,
     public.student_password_reset_codes,
     public.student_invitations
  TO kidstech_app;
GRANT EXECUTE ON FUNCTION public.find_school_user_session(TEXT) TO kidstech_app;

-- Ensure later migrations creating tables/sequences under this migration
-- owner also grant the application role access by default.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO kidstech_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO kidstech_app;
