-- Allow staff login lookup without exposing account credentials
-- or bypassing school-level RLS for application roles.

CREATE OR REPLACE FUNCTION find_staff_login_account(
  p_email VARCHAR(254),
  p_role VARCHAR(32)
)
RETURNS TABLE (
  user_id UUID,
  school_id UUID,
  account_role VARCHAR(32)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    u.id,
    u.school_id,
    u.role
  FROM users AS u
  INNER JOIN schools AS s
    ON s.id = u.school_id
  WHERE LOWER(u.email) = LOWER(BTRIM(p_email))
    AND u.role = p_role
    AND u.role IN ('teacher', 'school_admin')
    AND s.approval_status = 'active'
  ORDER BY u.id
  LIMIT 2;
$$;

ALTER FUNCTION find_staff_login_account(
  VARCHAR(254),
  VARCHAR(32)
) OWNER TO postgres;

REVOKE ALL ON FUNCTION find_staff_login_account(
  VARCHAR(254),
  VARCHAR(32)
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION find_staff_login_account(
  VARCHAR(254),
  VARCHAR(32)
) TO kidstech_platform;