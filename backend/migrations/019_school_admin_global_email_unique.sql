-- Enforce one School Admin account per normalized email
-- across the entire Kids Tech Global platform.
--
-- Student, Teacher, and Platform Admin email rules remain unchanged.

CREATE UNIQUE INDEX users_school_admin_global_email_unique
ON users (LOWER(BTRIM(email)))
WHERE role = 'school_admin'
  AND email IS NOT NULL;
