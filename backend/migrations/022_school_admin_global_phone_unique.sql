-- Enforce one School Admin account per phone number across all schools
-- and registration methods. Formatting characters are ignored for comparison.
-- Student and Teacher phone-number rules remain unchanged.

CREATE UNIQUE INDEX users_school_admin_global_phone_unique
ON users (
  REGEXP_REPLACE(BTRIM(phone_number), '[^0-9]', '', 'g')
)
WHERE role = 'school_admin'
  AND phone_number IS NOT NULL
  AND BTRIM(phone_number) <> '';
