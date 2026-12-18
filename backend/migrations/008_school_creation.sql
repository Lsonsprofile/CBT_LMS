-- Secure, atomic school creation and first school administrator registration.
-- The platform application role can execute the function but cannot directly
-- write to school-scoped user records or consume creation codes itself.

CREATE OR REPLACE FUNCTION create_school_with_admin(
  p_code_hash CHAR(64),
  p_school_name VARCHAR(160),
  p_school_slug VARCHAR(80),
  p_first_name VARCHAR(80),
  p_middle_name VARCHAR(80),
  p_last_name VARCHAR(80),
  p_email VARCHAR(254),
  p_phone_number VARCHAR(32),
  p_password_hash TEXT
)
RETURNS TABLE (
  school_id UUID,
  school_slug VARCHAR(80),
  admin_user_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code_id UUID;
  v_school_id UUID;
  v_admin_user_id UUID;
BEGIN
  UPDATE school_creation_codes
  SET used_at = NOW()
  WHERE code_hash = p_code_hash
    AND used_at IS NULL
    AND revoked_at IS NULL
    AND (expires_at IS NULL OR expires_at > NOW())
  RETURNING id INTO v_code_id;

  IF v_code_id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO schools (name, slug, registration_enabled)
  VALUES (p_school_name, p_school_slug, FALSE)
  RETURNING id INTO v_school_id;

  INSERT INTO users (
    school_id,
    first_name,
    middle_name,
    last_name,
    username,
    email,
    phone_number,
    password_hash,
    role,
    status,
    password_changed_at
  )
  VALUES (
    v_school_id,
    p_first_name,
    p_middle_name,
    p_last_name,
    LOWER(p_email),
    LOWER(p_email),
    p_phone_number,
    p_password_hash,
    'school_admin',
    'active',
    NOW()
  )
  RETURNING id INTO v_admin_user_id;

  RETURN QUERY SELECT v_school_id, p_school_slug, v_admin_user_id;
END;
$$;

ALTER FUNCTION create_school_with_admin(
  CHAR(64), VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(80), VARCHAR(254), VARCHAR(32), TEXT
) OWNER TO CURRENT_USER;

REVOKE ALL ON FUNCTION create_school_with_admin(
  CHAR(64), VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(80), VARCHAR(254), VARCHAR(32), TEXT
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION create_school_with_admin(
  CHAR(64), VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(80), VARCHAR(254), VARCHAR(32), TEXT
) TO kidstech_platform;
