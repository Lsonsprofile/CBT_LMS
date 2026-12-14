CREATE TABLE schools (
  id TEXT PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  registration_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE student_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  code_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses > 0),
  uses INTEGER NOT NULL DEFAULT 0 CHECK (uses >= 0 AND uses <= max_uses),
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id TEXT NOT NULL REFERENCES schools(id),
  full_name VARCHAR(120) NOT NULL,
  username VARCHAR(254) NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(32) NOT NULL CHECK (role = 'student'),
  grade_level VARCHAR(40) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'pending_activation',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT users_school_username_unique UNIQUE (school_id, username)
);

CREATE UNIQUE INDEX users_username_case_insensitive
  ON users (LOWER(username));

INSERT INTO schools (id, name)
VALUES ('kidstech-global', 'Kids Tech Global')
ON CONFLICT (id) DO NOTHING;