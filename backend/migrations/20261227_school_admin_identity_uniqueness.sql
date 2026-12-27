
-- Canonical School Admin identity across Google and Keystech authentication.
ALTER TABLE public.schools
  ADD COLUMN IF NOT EXISTS country VARCHAR(80),
  ADD COLUMN IF NOT EXISTS state VARCHAR(80),
  ADD COLUMN IF NOT EXISTS city VARCHAR(80),
  ADD COLUMN IF NOT EXISTS address VARCHAR(200);

ALTER TABLE public.school_admin_applications
  ADD COLUMN IF NOT EXISTS school_name VARCHAR(160),
  ADD COLUMN IF NOT EXISTS contact_email VARCHAR(254);

UPDATE public.school_admin_applications application
SET school_name = school.name
FROM public.schools school
WHERE application.assigned_school_id = school.id
  AND application.school_name IS NULL;

UPDATE public.school_admin_applications
SET contact_email = google_email
WHERE contact_email IS NULL AND google_email IS NOT NULL;

-- Recover known school locations from the latest approved administrator application.
UPDATE public.schools school
SET country = COALESCE(NULLIF(school.country, ''), application.country),
    state = COALESCE(NULLIF(school.state, ''), application.state),
    city = COALESCE(NULLIF(school.city, ''), application.city),
    address = COALESCE(NULLIF(school.address, ''), NULLIF(application.address, '')),
    updated_at = NOW()
FROM (
  SELECT DISTINCT ON (assigned_school_id)
         assigned_school_id, country, state, city, address
  FROM public.school_admin_applications
  WHERE assigned_school_id IS NOT NULL AND status = 'approved'
  ORDER BY assigned_school_id, submitted_at DESC
) application
WHERE school.id = application.assigned_school_id;

CREATE OR REPLACE FUNCTION public.normalize_school_admin_identity(value TEXT)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
PARALLEL SAFE
AS $function$
  SELECT LOWER(REGEXP_REPLACE(NORMALIZE(COALESCE(value, ''), NFKD), '[^[:alnum:]]', '', 'g'));
$function$;

CREATE TABLE IF NOT EXISTS public.school_admin_identity_registry (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id UUID UNIQUE REFERENCES public.school_admin_applications(id) ON DELETE CASCADE,
  user_id UUID UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  auth_method VARCHAR(16) CHECK (auth_method IN ('google', 'kids_tech') OR auth_method IS NULL),
  normalized_email TEXT,
  normalized_username TEXT,
  normalized_school_key TEXT,
  google_sub VARCHAR(255),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Backfill pending and approved applications. Rejected applications do not reserve an identity.
INSERT INTO public.school_admin_identity_registry
  (application_id, auth_method, normalized_email,
   normalized_username, normalized_school_key, google_sub)
SELECT
  application.id,
  application.auth_method,
  NULLIF(public.normalize_school_admin_identity(COALESCE(application.google_email, application.contact_email)), ''),
  NULLIF(public.normalize_school_admin_identity(application.username), ''),
  CASE WHEN NULLIF(application.school_name, '') IS NULL THEN NULL ELSE
    public.normalize_school_admin_identity(application.school_name) || '|' ||
    public.normalize_school_admin_identity(application.country) || '|' ||
    public.normalize_school_admin_identity(application.state) || '|' ||
    public.normalize_school_admin_identity(application.city) || '|' ||
    public.normalize_school_admin_identity(application.address)
  END,
  application.google_sub
FROM public.school_admin_applications application
WHERE application.status IN ('pending_approval', 'approved');

-- Attach already-approved user accounts to their application identity.
UPDATE public.school_admin_identity_registry registry
SET user_id = account.id
FROM public.school_admin_applications application
JOIN public.users account
  ON account.role = 'school_admin'
 AND (
   (application.auth_method = 'google' AND account.google_sub = application.google_sub)
   OR (application.auth_method = 'kids_tech' AND LOWER(account.username) = LOWER(application.username))
 )
WHERE registry.application_id = application.id
  AND registry.user_id IS NULL;

-- Preserve legacy School Admin accounts that predate the application registry.
INSERT INTO public.school_admin_identity_registry
  (user_id, auth_method, normalized_email, normalized_username, google_sub)
SELECT
  account.id,
  account.auth_method,
  NULLIF(public.normalize_school_admin_identity(account.email), ''),
  NULLIF(public.normalize_school_admin_identity(account.username), ''),
  account.google_sub
FROM public.users account
WHERE account.role = 'school_admin'
  AND NOT EXISTS (
    SELECT 1 FROM public.school_admin_identity_registry registry
    WHERE registry.user_id = account.id
  );

-- Register existing school locations where a location is already recorded.
INSERT INTO public.school_admin_identity_registry
  (auth_method, normalized_school_key)
SELECT
  NULL,
  public.normalize_school_admin_identity(school.name) || '|' ||
  public.normalize_school_admin_identity(school.country) || '|' ||
  public.normalize_school_admin_identity(school.state) || '|' ||
  public.normalize_school_admin_identity(school.city) || '|' ||
  public.normalize_school_admin_identity(school.address)
FROM public.schools school
WHERE COALESCE(school.country, school.state, school.city, school.address) IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.school_admin_identity_registry registry
    WHERE registry.normalized_school_key =
      public.normalize_school_admin_identity(school.name) || '|' ||
      public.normalize_school_admin_identity(school.country) || '|' ||
      public.normalize_school_admin_identity(school.state) || '|' ||
      public.normalize_school_admin_identity(school.city) || '|' ||
      public.normalize_school_admin_identity(school.address)
  );

CREATE TABLE IF NOT EXISTS public.school_admin_identity_phone_keys (
  normalized_phone TEXT NOT NULL,
  identity_id UUID NOT NULL REFERENCES public.school_admin_identity_registry(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.school_admin_identity_phone_keys (identity_id, normalized_phone)
SELECT registry.id, phone.normalized_phone
FROM public.school_admin_identity_registry registry
JOIN LATERAL (
  SELECT NULLIF(REGEXP_REPLACE(application.mobile_number, '[^0-9]', '', 'g'), '') AS normalized_phone
  FROM public.school_admin_applications application
  WHERE application.id = registry.application_id
  UNION
  SELECT NULLIF(REGEXP_REPLACE(COALESCE(application.alternate_mobile_number, ''), '[^0-9]', '', 'g'), '')
  FROM public.school_admin_applications application
  WHERE application.id = registry.application_id
  UNION
  SELECT NULLIF(REGEXP_REPLACE(COALESCE(account.phone_number, ''), '[^0-9]', '', 'g'), '')
  FROM public.users account
  WHERE account.id = registry.user_id
) phone ON phone.normalized_phone IS NOT NULL;

-- Stop safely if legacy records already collide; never discard or merge accounts automatically.
DO $migration$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.school_admin_identity_registry
    WHERE normalized_email IS NOT NULL
    GROUP BY normalized_email HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Legacy School Admin records contain duplicate normalized email addresses. Resolve the conflicting accounts before applying this migration.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.school_admin_identity_phone_keys
    GROUP BY normalized_phone HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Legacy School Admin records contain duplicate normalized phone numbers. Resolve the conflicting accounts before applying this migration.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.school_admin_identity_registry
    WHERE normalized_username IS NOT NULL
    GROUP BY normalized_username HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Legacy School Admin records contain duplicate normalized usernames. Resolve the conflicting accounts before applying this migration.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.school_admin_identity_registry
    WHERE normalized_school_key IS NOT NULL
    GROUP BY normalized_school_key HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Legacy School Admin records contain duplicate normalized school names and locations. Resolve the conflicting records before applying this migration.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.school_admin_identity_registry
    WHERE google_sub IS NOT NULL
    GROUP BY google_sub HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Legacy School Admin records contain duplicate Google identities. Resolve the conflicting accounts before applying this migration.';
  END IF;
END;
$migration$;

CREATE UNIQUE INDEX IF NOT EXISTS school_admin_identity_phone_key_unique
  ON public.school_admin_identity_phone_keys (normalized_phone);

-- Unique indexes make the cross-method checks race-safe.
CREATE UNIQUE INDEX IF NOT EXISTS school_admin_identity_email_unique
  ON public.school_admin_identity_registry (normalized_email)
  WHERE normalized_email IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS school_admin_identity_username_unique
  ON public.school_admin_identity_registry (normalized_username)
  WHERE normalized_username IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS school_admin_identity_school_unique
  ON public.school_admin_identity_registry (normalized_school_key)
  WHERE normalized_school_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS school_admin_identity_google_sub_unique
  ON public.school_admin_identity_registry (google_sub)
  WHERE google_sub IS NOT NULL;

ALTER TABLE public.school_admin_identity_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.school_admin_identity_phone_keys ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS school_admin_identity_registry_platform_access
  ON public.school_admin_identity_registry;
CREATE POLICY school_admin_identity_registry_platform_access
  ON public.school_admin_identity_registry
  USING (TRUE)
  WITH CHECK (TRUE);
DROP POLICY IF EXISTS school_admin_identity_phone_keys_platform_access
  ON public.school_admin_identity_phone_keys;
CREATE POLICY school_admin_identity_phone_keys_platform_access
  ON public.school_admin_identity_phone_keys
  USING (TRUE)
  WITH CHECK (TRUE);

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.school_admin_identity_registry TO kidstech_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.school_admin_identity_phone_keys TO kidstech_app;
GRANT EXECUTE ON FUNCTION public.normalize_school_admin_identity(TEXT) TO kidstech_app;
