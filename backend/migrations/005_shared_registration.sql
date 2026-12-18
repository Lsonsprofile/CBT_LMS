-- Shared student and teacher registration foundations.
-- Existing applied migrations remain immutable.

ALTER TABLE users
  ALTER COLUMN full_name DROP NOT NULL;

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_grade_level_student_check;

ALTER TABLE users
  ADD COLUMN phone_number VARCHAR(32);

ALTER TABLE users
  ADD CONSTRAINT users_staff_contact_required_check
  CHECK (
    role = 'student'
    OR (
      email IS NOT NULL
      AND LENGTH(BTRIM(email)) > 0
      AND phone_number IS NOT NULL
      AND LENGTH(BTRIM(phone_number)) > 0
    )
  );

ALTER TABLE users
  ADD CONSTRAINT users_student_profile_check
  CHECK (
    role <> 'student'
    OR (full_name IS NULL AND grade_level IS NULL AND email IS NULL AND phone_number IS NULL)
  );

CREATE TABLE teacher_registration_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  code_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses > 0),
  uses INTEGER NOT NULL DEFAULT 0 CHECK (uses >= 0 AND uses <= max_uses),
  revoked_at TIMESTAMPTZ,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT teacher_codes_creator_same_school_fk
    FOREIGN KEY (school_id, created_by) REFERENCES users(school_id, id)
);

CREATE INDEX teacher_registration_codes_school_expiry_idx
  ON teacher_registration_codes (school_id, expires_at);

ALTER TABLE teacher_registration_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_registration_codes FORCE ROW LEVEL SECURITY;

CREATE POLICY teacher_codes_school_isolation
  ON teacher_registration_codes
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

GRANT SELECT, INSERT, UPDATE ON teacher_registration_codes TO kidstech_app;

CREATE OR REPLACE FUNCTION claim_teacher_registration_code(
  p_school_id UUID,
  p_code_hash CHAR(64)
)
RETURNS TABLE(code_id UUID, school_id UUID)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE teacher_registration_codes AS code
  SET uses = uses + 1
  WHERE code.school_id = p_school_id
    AND code.code_hash = p_code_hash
    AND code.revoked_at IS NULL
    AND code.expires_at > NOW()
    AND code.uses < code.max_uses
  RETURNING code.id, code.school_id;
$$;

ALTER FUNCTION claim_teacher_registration_code(UUID, CHAR(64)) OWNER TO CURRENT_USER;
REVOKE ALL ON FUNCTION claim_teacher_registration_code(UUID, CHAR(64)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_teacher_registration_code(UUID, CHAR(64)) TO kidstech_app;
