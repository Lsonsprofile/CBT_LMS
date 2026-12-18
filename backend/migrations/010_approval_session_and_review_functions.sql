-- Enforce school approval for every existing and future school-user session.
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
  JOIN schools AS school ON school.id = session.school_id
  WHERE session.token_hash = p_token_hash
    AND session.revoked_at IS NULL
    AND session.expires_at > NOW()
    AND account.status = 'active'
    AND school.approval_status = 'active'
  LIMIT 1;
$$;

ALTER FUNCTION find_school_user_session(CHAR(64)) OWNER TO CURRENT_USER;
REVOKE ALL ON FUNCTION find_school_user_session(CHAR(64)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_school_user_session(CHAR(64)) TO kidstech_app;

-- Expose only pending school applications to authenticated platform administrators.
CREATE OR REPLACE FUNCTION list_pending_school_applications()
RETURNS TABLE (
  school_id UUID,
  school_name VARCHAR(160),
  created_at TIMESTAMPTZ,
  admin_user_id UUID,
  first_name VARCHAR(80),
  middle_name VARCHAR(80),
  last_name VARCHAR(80),
  email VARCHAR(254),
  phone_number VARCHAR(32)
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT school.id, school.name, school.created_at, admin.id,
         admin.first_name, admin.middle_name, admin.last_name,
         admin.email, admin.phone_number
  FROM schools AS school
  JOIN LATERAL (
    SELECT account.*
    FROM users AS account
    WHERE account.school_id = school.id AND account.role = 'school_admin'
    ORDER BY account.created_at
    LIMIT 1
  ) AS admin ON TRUE
  WHERE school.approval_status = 'pending_approval'
  ORDER BY school.created_at ASC
  LIMIT 200;
$$;

ALTER FUNCTION list_pending_school_applications() OWNER TO CURRENT_USER;
REVOKE ALL ON FUNCTION list_pending_school_applications() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_pending_school_applications() TO kidstech_platform;
