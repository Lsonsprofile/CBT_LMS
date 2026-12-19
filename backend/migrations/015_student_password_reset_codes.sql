-- Single-use student password reset codes, scoped to one school and student.
CREATE TABLE student_password_reset_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL,
  user_id UUID NOT NULL,
  code_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT student_password_reset_codes_user_fk
    FOREIGN KEY (school_id, user_id)
    REFERENCES users(school_id, id) ON DELETE CASCADE,
  CONSTRAINT student_password_reset_codes_creator_fk
    FOREIGN KEY (school_id, created_by)
    REFERENCES users(school_id, id),
  CONSTRAINT student_password_reset_codes_used_check
    CHECK (used_at IS NULL OR used_at >= created_at)
);

CREATE UNIQUE INDEX student_password_reset_codes_one_unused_per_student_idx
  ON student_password_reset_codes (school_id, user_id)
  WHERE used_at IS NULL;

CREATE INDEX student_password_reset_codes_lookup_idx
  ON student_password_reset_codes (school_id, user_id, expires_at)
  WHERE used_at IS NULL;

ALTER TABLE student_password_reset_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_password_reset_codes FORCE ROW LEVEL SECURITY;

CREATE POLICY student_password_reset_codes_school_isolation
  ON student_password_reset_codes
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

GRANT SELECT, INSERT, UPDATE ON student_password_reset_codes TO kidstech_app;
