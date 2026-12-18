-- Remove obsolete registration-code generation and claiming mechanisms.
-- Keep legacy code rows temporarily for audit/history, but remove all runtime access.

DROP FUNCTION IF EXISTS claim_teacher_registration_code(UUID, CHAR(64));

DROP FUNCTION IF EXISTS create_school_with_admin(
  CHAR(64),
  VARCHAR(160),
  VARCHAR(80),
  VARCHAR(80),
  VARCHAR(80),
  VARCHAR(80),
  VARCHAR(254),
  VARCHAR(32),
  TEXT
);

REVOKE ALL PRIVILEGES ON TABLE teacher_registration_codes FROM kidstech_app;
REVOKE ALL PRIVILEGES ON TABLE school_creation_codes FROM kidstech_platform;
