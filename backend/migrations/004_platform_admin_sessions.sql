-- Persistent, revocable sessions for platform administrator authentication.
-- Session tokens are never stored in plaintext.

CREATE TABLE platform_admin_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_admin_id UUID NOT NULL
    REFERENCES platform_admins(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX platform_admin_sessions_admin_expiry_idx
  ON platform_admin_sessions (platform_admin_id, expires_at);

GRANT SELECT, INSERT, UPDATE
  ON TABLE platform_admin_sessions
  TO kidstech_platform;
