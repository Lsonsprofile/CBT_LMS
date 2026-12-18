-- Retire legacy code-based registration paths without deleting historical records.
REVOKE ALL ON FUNCTION claim_teacher_registration_code(UUID, CHAR(64)) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION claim_teacher_registration_code(UUID, CHAR(64)) FROM kidstech_app;

REVOKE ALL ON FUNCTION create_school_with_admin(
  CHAR(64), VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(254), VARCHAR(32), TEXT
) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION create_school_with_admin(
  CHAR(64), VARCHAR(160), VARCHAR(80), VARCHAR(80), VARCHAR(80),
  VARCHAR(254), VARCHAR(32), TEXT
) FROM kidstech_platform;

REVOKE INSERT, UPDATE ON TABLE teacher_registration_codes FROM kidstech_app;
REVOKE INSERT, UPDATE ON TABLE school_creation_codes FROM kidstech_platform;
