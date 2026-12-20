-- Retire the former school-application workflow. It created a school and
-- its first administrator together, which is no longer an allowed operation.
DROP FUNCTION IF EXISTS submit_school_application(
  VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(254), VARCHAR(32), TEXT, VARCHAR(255)
);
DROP FUNCTION IF EXISTS review_school_application(UUID, UUID, BOOLEAN, VARCHAR(500));
DROP FUNCTION IF EXISTS list_pending_school_applications();
DROP FUNCTION IF EXISTS create_school_with_admin(
  CHAR(64), VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(80), VARCHAR(254), VARCHAR(32), TEXT
);

-- Preserve the three-account ceiling for existing approved School Admins,
-- including accounts approved before approved_at was introduced.
UPDATE users
SET approved_at = COALESCE(approved_at, created_at)
WHERE role = 'school_admin'
  AND status IN ('active', 'locked', 'deactivated')
  AND approved_at IS NULL;

-- Platform Admin review workflow for independently registered School Admin accounts.
-- School lifecycle remains controlled separately by Kids Tech.

CREATE OR REPLACE FUNCTION list_pending_school_admin_applications()
RETURNS TABLE (
  user_id UUID,
  school_id UUID,
  school_name VARCHAR(160),
  first_name VARCHAR(80),
  middle_name VARCHAR(80),
  last_name VARCHAR(80),
  email VARCHAR(254),
  phone_number VARCHAR(32),
  submitted_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.school_id, s.name, u.first_name, u.middle_name,
         u.last_name, u.email, u.phone_number, u.created_at
  FROM users AS u
  JOIN schools AS s ON s.id = u.school_id
  WHERE u.role = 'school_admin'
    AND u.status = 'pending_approval'
  ORDER BY u.created_at ASC, u.id ASC;
$$;

ALTER FUNCTION list_pending_school_admin_applications() OWNER TO postgres;
REVOKE ALL ON FUNCTION list_pending_school_admin_applications() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_pending_school_admin_applications() TO kidstech_platform;

CREATE OR REPLACE FUNCTION review_school_admin_application(
  p_user_id UUID,
  p_platform_admin_id UUID,
  p_approve BOOLEAN,
  p_rejection_reason VARCHAR(500) DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_school_id UUID;
  v_school_status VARCHAR(24);
  v_approved_count INTEGER;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM platform_admins
    WHERE id = p_platform_admin_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'An active Platform Admin is required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.school_id
  INTO v_school_id
  FROM users AS u
  WHERE u.id = p_user_id
    AND u.role = 'school_admin'
    AND u.status = 'pending_approval'
  FOR UPDATE;

  IF v_school_id IS NULL THEN
    RETURN 'not_found';
  END IF;

  -- Serializes approvals for this school, preventing concurrent approvals
  -- from exceeding the three-approved-admin limit.
  SELECT s.status
  INTO v_school_status
  FROM schools AS s
  WHERE s.id = v_school_id
  FOR UPDATE;

  IF v_school_status IS NULL THEN
    RETURN 'not_found';
  END IF;

  IF p_approve AND v_school_status <> 'active' THEN
    RETURN 'school_inactive';
  END IF;

  IF p_approve THEN
    SELECT COUNT(*)::INTEGER
    INTO v_approved_count
    FROM users
    WHERE school_id = v_school_id
      AND role = 'school_admin'
      AND approved_at IS NOT NULL;

    IF v_approved_count >= 3 THEN
      RETURN 'limit_reached';
    END IF;
  END IF;

  UPDATE users
  SET status = CASE WHEN p_approve THEN 'active' ELSE 'rejected' END,
      approved_at = CASE WHEN p_approve THEN NOW() ELSE NULL END,
      approved_by = CASE WHEN p_approve THEN p_platform_admin_id ELSE NULL END,
      rejection_reason = CASE
        WHEN p_approve THEN NULL
        ELSE NULLIF(BTRIM(p_rejection_reason), '')
      END,
      updated_at = NOW()
  WHERE id = p_user_id
    AND school_id = v_school_id
    AND role = 'school_admin'
    AND status = 'pending_approval';

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  RETURN CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END;
END;
$$;

ALTER FUNCTION review_school_admin_application(UUID, UUID, BOOLEAN, VARCHAR(500))
  OWNER TO postgres;
REVOKE ALL ON FUNCTION review_school_admin_application(UUID, UUID, BOOLEAN, VARCHAR(500))
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION review_school_admin_application(UUID, UUID, BOOLEAN, VARCHAR(500))
  TO kidstech_platform;

-- Migration 017 renamed approval_status to status. Refresh the staff lookup
-- so pending School Admins can receive the correct awaiting-approval response.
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
  SELECT u.id, u.school_id, u.role
  FROM users AS u
  JOIN schools AS s ON s.id = u.school_id
  WHERE LOWER(u.email) = LOWER(BTRIM(p_email))
    AND u.role = p_role
    AND u.role IN ('teacher', 'school_admin')
    AND (
      s.status = 'active'
      OR (u.role = 'school_admin' AND u.status = 'pending_approval')
    )
  ORDER BY u.id
  LIMIT 2;
$$;

ALTER FUNCTION find_staff_login_account(VARCHAR(254), VARCHAR(32)) OWNER TO postgres;
REVOKE ALL ON FUNCTION find_staff_login_account(VARCHAR(254), VARCHAR(32)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_staff_login_account(VARCHAR(254), VARCHAR(32)) TO kidstech_platform;
