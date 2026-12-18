-- School-scoped sessions for student, teacher and school administrator accounts.
CREATE TABLE school_user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL,
  user_id UUID NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT school_user_sessions_user_fk
    FOREIGN KEY (school_id, user_id)
    REFERENCES users(school_id, id)
    ON DELETE CASCADE
);

CREATE INDEX school_user_sessions_user_expiry_idx
  ON school_user_sessions (school_id, user_id, expires_at);

ALTER TABLE school_user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_user_sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY school_user_sessions_school_isolation
  ON school_user_sessions
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

GRANT SELECT, INSERT, UPDATE ON school_user_sessions TO kidstech_app;

-- Authentication starts with a token hash, before the application knows the
-- school. This narrowly scoped function resolves only a live active session.
CREATE OR REPLACE FUNCTION find_school_user_session(p_token_hash CHAR(64))
RETURNS TABLE (
  session_id UUID,
  school_id UUID,
  user_id UUID,
  first_name VARCHAR(80),
  middle_name VARCHAR(80),
  last_name VARCHAR(80),
  role VARCHAR(32),
  username VARCHAR(254),
  email VARCHAR(254)
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    session.id,
    session.school_id,
    account.id,
    account.first_name,
    account.middle_name,
    account.last_name,
    account.role,
    account.username,
    account.email
  FROM school_user_sessions AS session
  JOIN users AS account
    ON account.school_id = session.school_id
   AND account.id = session.user_id
  WHERE session.token_hash = p_token_hash
    AND session.revoked_at IS NULL
    AND session.expires_at > NOW()
    AND account.status = 'active'
  LIMIT 1;
$$;

ALTER FUNCTION find_school_user_session(CHAR(64)) OWNER TO CURRENT_USER;
REVOKE ALL ON FUNCTION find_school_user_session(CHAR(64)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_school_user_session(CHAR(64)) TO kidstech_app;
