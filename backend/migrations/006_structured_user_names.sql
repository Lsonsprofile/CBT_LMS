-- Add structured personal names for school-scoped accounts.
-- Keep the legacy full_name column temporarily so existing records are not lost.
ALTER TABLE users
  ADD COLUMN first_name VARCHAR(80),
  ADD COLUMN middle_name VARCHAR(80),
  ADD COLUMN last_name VARCHAR(80);

-- NOT VALID preserves existing legacy rows while enforcing the rule for
-- every new or updated account. Existing rows can be backfilled separately.
ALTER TABLE users
  ADD CONSTRAINT users_structured_name_required_check
  CHECK (
    first_name IS NOT NULL
    AND LENGTH(BTRIM(first_name)) > 0
    AND last_name IS NOT NULL
    AND LENGTH(BTRIM(last_name)) > 0
  ) NOT VALID;

ALTER TABLE users
  ADD CONSTRAINT users_structured_name_format_check
  CHECK (
    (first_name IS NULL OR first_name = BTRIM(first_name))
    AND (middle_name IS NULL OR middle_name = BTRIM(middle_name))
    AND (last_name IS NULL OR last_name = BTRIM(last_name))
  ) NOT VALID;
