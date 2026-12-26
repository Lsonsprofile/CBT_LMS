ALTER TABLE users
  ADD COLUMN IF NOT EXISTS profile_data JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN users.profile_data IS
  'Additional student profile attributes stored with the authoritative school user account.';
