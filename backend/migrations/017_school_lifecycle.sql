-- Replace school application approval with a Kids Tech-controlled lifecycle.
UPDATE schools
SET approval_status = CASE
  WHEN approval_status = 'pending_approval' THEN 'suspended'
  WHEN approval_status = 'rejected' THEN 'deactivated'
  ELSE approval_status
END;

ALTER TABLE schools DROP CONSTRAINT IF EXISTS schools_approval_status_check;
ALTER TABLE schools RENAME COLUMN approval_status TO status;
ALTER TABLE schools ALTER COLUMN status SET DEFAULT 'suspended';
ALTER TABLE schools
  ADD CONSTRAINT schools_status_check
  CHECK (status IN ('suspended', 'active', 'deactivated'));

DROP INDEX IF EXISTS schools_pending_approval_idx;
CREATE INDEX schools_suspended_idx ON schools (created_at DESC)
  WHERE status = 'suspended';

DROP FUNCTION IF EXISTS submit_school_application(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, TEXT);
DROP FUNCTION IF EXISTS review_school_application(UUID, UUID, BOOLEAN, VARCHAR);
DROP FUNCTION IF EXISTS list_pending_school_applications();
DROP FUNCTION IF EXISTS create_school_with_admin(CHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, TEXT);

CREATE OR REPLACE FUNCTION find_school_user_session(p_token_hash CHAR(64))
RETURNS TABLE (
  session_id UUID, school_id UUID, user_id UUID,
  first_name VARCHAR(80), middle_name VARCHAR(80), last_name VARCHAR(80),
  role VARCHAR(32), username VARCHAR(254), email VARCHAR(254)
)
LANGUAGE sql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT session.id, session.school_id, account.id,
         account.first_name, account.middle_name, account.last_name,
         account.role, account.username, account.email
  FROM school_user_sessions AS session
  JOIN users AS account
    ON account.school_id = session.school_id AND account.id = session.user_id
  JOIN schools AS school ON school.id = session.school_id
  WHERE session.token_hash = p_token_hash
    AND session.revoked_at IS NULL
    AND session.expires_at > NOW()
    AND account.status = 'active'
    AND school.status = 'active'
  LIMIT 1;
$$;

ALTER FUNCTION find_school_user_session(CHAR(64)) OWNER TO CURRENT_USER;
REVOKE ALL ON FUNCTION find_school_user_session(CHAR(64)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_school_user_session(CHAR(64)) TO kidstech_app;
