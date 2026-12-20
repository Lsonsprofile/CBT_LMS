-- Enforce global uniqueness for Kids Tech username/password administrator accounts.
-- Student usernames remain school-scoped and are intentionally excluded.

ALTER TABLE platform_admins
  ADD COLUMN username VARCHAR(64);

ALTER TABLE platform_admins
  ADD CONSTRAINT platform_admins_username_format
  CHECK (
    username IS NULL OR (
      username = LOWER(username)
      AND username ~ '^[a-z0-9._-]{3,64}$'
    )
  );

CREATE TABLE admin_login_usernames (
  username VARCHAR(64) PRIMARY KEY,
  account_type VARCHAR(20) NOT NULL
    CHECK (account_type IN ('school_admin', 'platform_admin')),
  school_admin_user_id UUID UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  platform_admin_id UUID UNIQUE REFERENCES platform_admins(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT admin_login_usernames_format
    CHECK (
      username = LOWER(username)
      AND username ~ '^[a-z0-9._-]{3,64}$'
    ),
  CONSTRAINT admin_login_usernames_owner_check
    CHECK (
      (account_type = 'school_admin'
        AND school_admin_user_id IS NOT NULL
        AND platform_admin_id IS NULL)
      OR
      (account_type = 'platform_admin'
        AND platform_admin_id IS NOT NULL
        AND school_admin_user_id IS NULL)
    )
);

CREATE INDEX admin_login_usernames_school_admin_idx
  ON admin_login_usernames (school_admin_user_id)
  WHERE school_admin_user_id IS NOT NULL;

CREATE INDEX admin_login_usernames_platform_admin_idx
  ON admin_login_usernames (platform_admin_id)
  WHERE platform_admin_id IS NOT NULL;

GRANT SELECT, INSERT ON admin_login_usernames TO kidstech_app;
GRANT SELECT, INSERT ON admin_login_usernames TO kidstech_platform;
GRANT SELECT, UPDATE ON platform_admins TO kidstech_platform;
