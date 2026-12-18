-- Approval-based onboarding for teachers and school administrators.
-- Existing accounts and schools remain active; only new registrations require approval.

ALTER TABLE schools
  ADD COLUMN approval_status VARCHAR(24) NOT NULL DEFAULT 'active',
  ADD COLUMN approved_at TIMESTAMPTZ,
  ADD COLUMN approved_by UUID REFERENCES platform_admins(id),
  ADD COLUMN rejection_reason VARCHAR(500);

ALTER TABLE schools
  ADD CONSTRAINT schools_approval_status_check
  CHECK (approval_status IN ('pending_approval', 'active', 'rejected'));

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_status_check;
ALTER TABLE users
  ADD CONSTRAINT users_status_check
  CHECK (status IN ('pending_activation', 'pending_approval', 'active', 'locked', 'deactivated', 'rejected'));

ALTER TABLE users
  ADD COLUMN approved_at TIMESTAMPTZ,
  ADD COLUMN approved_by UUID,
  ADD COLUMN rejection_reason VARCHAR(500);

CREATE INDEX schools_pending_approval_idx
  ON schools (created_at DESC) WHERE approval_status = 'pending_approval';

CREATE INDEX users_pending_teacher_approval_idx
  ON users (school_id, created_at DESC)
  WHERE role = 'teacher' AND status = 'pending_approval';

-- School and first administrator are created atomically, but remain inaccessible
-- until a platform administrator approves the application.
CREATE OR REPLACE FUNCTION submit_school_application(
  p_school_name VARCHAR(160),
  p_school_slug VARCHAR(80),
  p_first_name VARCHAR(80),
  p_middle_name VARCHAR(80),
  p_last_name VARCHAR(80),
  p_email VARCHAR(254),
  p_phone_number VARCHAR(32),
  p_password_hash TEXT
)
RETURNS TABLE (school_id UUID, admin_user_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_school_id UUID;
  v_admin_user_id UUID;
BEGIN
  INSERT INTO schools (name, slug, registration_enabled, approval_status)
  VALUES (p_school_name, p_school_slug, FALSE, 'pending_approval')
  RETURNING id INTO v_school_id;

  INSERT INTO users (
    school_id, first_name, middle_name, last_name, username, email,
    phone_number, password_hash, role, status, password_changed_at
  )
  VALUES (
    v_school_id, p_first_name, p_middle_name, p_last_name, LOWER(p_email),
    LOWER(p_email), p_phone_number, p_password_hash, 'school_admin',
    'pending_approval', NOW()
  )
  RETURNING id INTO v_admin_user_id;

  RETURN QUERY SELECT v_school_id, v_admin_user_id;
END;
$$;

ALTER FUNCTION submit_school_application(
  VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(254), VARCHAR(32), TEXT
) OWNER TO CURRENT_USER;

REVOKE ALL ON FUNCTION submit_school_application(
  VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(254), VARCHAR(32), TEXT
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION submit_school_application(
  VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(254), VARCHAR(32), TEXT
) TO kidstech_platform;

-- Platform approval changes the school and its first administrator together.
CREATE OR REPLACE FUNCTION review_school_application(
  p_school_id UUID,
  p_platform_admin_id UUID,
  p_approve BOOLEAN,
  p_rejection_reason VARCHAR(500) DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin_user_id UUID;
BEGIN
  SELECT id INTO v_admin_user_id
  FROM users
  WHERE school_id = p_school_id
    AND role = 'school_admin'
  ORDER BY created_at
  LIMIT 1
  FOR UPDATE;

  IF v_admin_user_id IS NULL THEN
    RETURN FALSE;
  END IF;

  UPDATE schools
  SET approval_status = CASE WHEN p_approve THEN 'active' ELSE 'rejected' END,
      approved_at = CASE WHEN p_approve THEN NOW() ELSE NULL END,
      approved_by = CASE WHEN p_approve THEN p_platform_admin_id ELSE NULL END,
      rejection_reason = CASE WHEN p_approve THEN NULL ELSE p_rejection_reason END
  WHERE id = p_school_id AND approval_status = 'pending_approval';

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  UPDATE users
  SET status = CASE WHEN p_approve THEN 'active' ELSE 'rejected' END,
      approved_at = CASE WHEN p_approve THEN NOW() ELSE NULL END,
      approved_by = CASE WHEN p_approve THEN p_platform_admin_id ELSE NULL END,
      rejection_reason = CASE WHEN p_approve THEN NULL ELSE p_rejection_reason END
  WHERE id = v_admin_user_id;

  RETURN TRUE;
END;
$$;

ALTER FUNCTION review_school_application(UUID, UUID, BOOLEAN, VARCHAR(500)) OWNER TO CURRENT_USER;
REVOKE ALL ON FUNCTION review_school_application(UUID, UUID, BOOLEAN, VARCHAR(500)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION review_school_application(UUID, UUID, BOOLEAN, VARCHAR(500)) TO kidstech_platform;
