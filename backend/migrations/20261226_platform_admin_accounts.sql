-- Private Platform Admin accounts and server-managed sessions.
-- The first account is created only by the one-time backend bootstrap script.

CREATE TABLE IF NOT EXISTS public.platform_admins (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(64) NOT NULL,
  email VARCHAR(254),
  password_hash TEXT NOT NULL,
  google_sub VARCHAR(255),
  status VARCHAR(20) NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended', 'deactivated')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS platform_admins_username_unique
  ON public.platform_admins (LOWER(username));

CREATE UNIQUE INDEX IF NOT EXISTS platform_admins_email_unique
  ON public.platform_admins (LOWER(email))
  WHERE email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS platform_admins_google_sub_unique
  ON public.platform_admins (google_sub)
  WHERE google_sub IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.admin_login_usernames (
  username VARCHAR(64) PRIMARY KEY,
  account_type VARCHAR(32) NOT NULL,
  platform_admin_id UUID UNIQUE
    REFERENCES public.platform_admins(id) ON DELETE CASCADE,
  CONSTRAINT admin_login_usernames_platform_admin_consistency
    CHECK (
      (account_type = 'platform_admin' AND platform_admin_id IS NOT NULL)
      OR (account_type <> 'platform_admin' AND platform_admin_id IS NULL)
    )
);

CREATE TABLE IF NOT EXISTS public.platform_admin_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_admin_id UUID NOT NULL
    REFERENCES public.platform_admins(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS platform_admin_sessions_admin_idx
  ON public.platform_admin_sessions (platform_admin_id)
  WHERE revoked_at IS NULL;

REVOKE ALL ON public.platform_admins,
  public.admin_login_usernames,
  public.platform_admin_sessions FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.platform_admins,
     public.admin_login_usernames,
     public.platform_admin_sessions
  TO kidstech_app;
