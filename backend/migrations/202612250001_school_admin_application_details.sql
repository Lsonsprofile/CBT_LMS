CREATE TABLE IF NOT EXISTS school_admin_application_details (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  school_id UUID NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  school_name VARCHAR(160) NOT NULL,
  school_type VARCHAR(80) NOT NULL,
  country VARCHAR(80) NOT NULL,
  state VARCHAR(80) NOT NULL,
  city VARCHAR(80) NOT NULL,
  address VARCHAR(200) NOT NULL,
  postal_code VARCHAR(10) NOT NULL,
  school_phone VARCHAR(32) NOT NULL,
  school_email VARCHAR(254) NOT NULL,
  website VARCHAR(255),
  gender VARCHAR(32) NOT NULL CHECK (gender IN ('Male', 'Female', 'Other', 'Prefer not to say')),
  job_title VARCHAR(100) NOT NULL,
  alternate_mobile_number VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS school_admin_application_details_school_id_idx
  ON school_admin_application_details (school_id);
