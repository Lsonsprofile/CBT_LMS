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

-- Resolve a Kids Tech School Admin username without exposing the school-scoped
-- users table to the platform database role.
CREATE OR REPLACE FUNCTION find_school_admin_login_account(
  p_username VARCHAR(64)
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
  SELECT
    u.id,
    u.school_id,
    u.role
  FROM admin_login_usernames AS registry
  INNER JOIN users AS u
    ON u.id = registry.school_admin_user_id
  INNER JOIN schools AS s
    ON s.id = u.school_id
  WHERE registry.username = LOWER(BTRIM(p_username))
    AND registry.account_type = 'school_admin'
    AND u.role = 'school_admin'
    AND (
      s.approval_status = 'active'
      OR s.approval_status = 'pending_approval'
    )
  LIMIT 2;
$$;

ALTER FUNCTION find_school_admin_login_account(VARCHAR(64)) OWNER TO postgres;
REVOKE ALL ON FUNCTION find_school_admin_login_account(VARCHAR(64)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_school_admin_login_account(VARCHAR(64)) TO kidstech_platform;


-- The single Platform Admin may use username/password without an email address.
ALTER TABLE platform_admins
  ALTER COLUMN email DROP NOT NULL;

-- Enforce exactly one Platform Admin row at the database level.
CREATE UNIQUE INDEX platform_admins_single_account_idx
  ON platform_admins ((TRUE));

-- Reserve the Platform Admin username in the same global namespace used by
-- School Admin Kids Tech accounts whenever one has been assigned.
INSERT INTO admin_login_usernames (username, account_type, platform_admin_id)
SELECT username, 'platform_admin', id
FROM platform_admins
WHERE username IS NOT NULL;
