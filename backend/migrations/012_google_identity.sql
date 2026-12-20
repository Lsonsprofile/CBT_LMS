-- Bind verified Google identities to staff accounts using Google's immutable subject.
-- Student username/password registration and authentication remain unchanged.

ALTER TABLE users
  ADD COLUMN google_sub VARCHAR(255);

ALTER TABLE platform_admins
  ADD COLUMN google_sub VARCHAR(255);

CREATE UNIQUE INDEX users_google_sub_unique_idx
  ON users (google_sub)
  WHERE google_sub IS NOT NULL;

CREATE UNIQUE INDEX platform_admins_google_sub_unique_idx
  ON platform_admins (google_sub)
  WHERE google_sub IS NOT NULL;

-- Recreate the school application function with a required verified Google subject.
DROP FUNCTION submit_school_application(
  VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(254), VARCHAR(32), TEXT
);

CREATE FUNCTION submit_school_application(
  p_school_name VARCHAR(160),
  p_school_slug VARCHAR(80),
  p_first_name VARCHAR(80),
  p_middle_name VARCHAR(80),
  p_last_name VARCHAR(80),
  p_email VARCHAR(254),
  p_phone_number VARCHAR(32),
  p_password_hash TEXT,
  p_google_sub VARCHAR(255)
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
  IF p_google_sub IS NULL OR LENGTH(BTRIM(p_google_sub)) = 0 THEN
    RAISE EXCEPTION 'A verified Google identity is required.';
  END IF;

  INSERT INTO schools (name, slug, registration_enabled, approval_status)
  VALUES (p_school_name, p_school_slug, FALSE, 'pending_approval')
  RETURNING id INTO v_school_id;

  INSERT INTO users (
    school_id, first_name, middle_name, last_name, username, email,
    phone_number, password_hash, role, status, password_changed_at, google_sub
  )
  VALUES (
    v_school_id, p_first_name, p_middle_name, p_last_name, LOWER(p_email),
    LOWER(p_email), p_phone_number, p_password_hash, 'school_admin',
    'pending_approval', NOW(), p_google_sub
  )
  RETURNING id INTO v_admin_user_id;

  RETURN QUERY SELECT v_school_id, v_admin_user_id;
END;
$$;

ALTER FUNCTION submit_school_application(
  VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(254), VARCHAR(32), TEXT, VARCHAR(255)
) OWNER TO CURRENT_USER;

REVOKE ALL ON FUNCTION submit_school_application(
  VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(254), VARCHAR(32), TEXT, VARCHAR(255)
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION submit_school_application(
  VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(254), VARCHAR(32), TEXT, VARCHAR(255)
) TO kidstech_platform;
