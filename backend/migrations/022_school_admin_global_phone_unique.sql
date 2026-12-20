-- Normalize Nigerian local and international phone formats for School Admin identity checks.
-- Examples: 08012345678 and +2348012345678 both normalize to 2348012345678.
-- Other international numbers retain their digits, with an optional 00 international
-- dialing prefix removed.

CREATE OR REPLACE FUNCTION normalize_school_admin_phone(p_phone TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN digits ~ '^0[0-9]{10}$' THEN '234' || SUBSTRING(digits FROM 2)
    WHEN digits ~ '^234[0-9]{10}$' THEN digits
    WHEN digits ~ '^00[0-9]+$' THEN SUBSTRING(digits FROM 3)
    ELSE digits
  END
  FROM (
    SELECT REGEXP_REPLACE(COALESCE(p_phone, ''), '[^0-9]', '', 'g') AS digits
  ) AS normalized;
$$;

-- Stop rather than silently changing existing account data if historical
-- School Admin records already share a normalized phone number.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM users
    WHERE role = 'school_admin'
      AND phone_number IS NOT NULL
      AND BTRIM(phone_number) <> ''
    GROUP BY normalize_school_admin_phone(phone_number)
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce global School Admin phone uniqueness: existing School Admin accounts contain duplicate normalized phone numbers. Review and resolve those accounts, then rerun migrations.';
  END IF;
END;
$$;

CREATE UNIQUE INDEX users_school_admin_global_phone_unique
  ON users (normalize_school_admin_phone(phone_number))
  WHERE role = 'school_admin'
    AND phone_number IS NOT NULL
    AND BTRIM(phone_number) <> '';

COMMENT ON INDEX users_school_admin_global_phone_unique IS
  'Enforces one School Admin account per normalized phone number across all schools and registration methods.';
