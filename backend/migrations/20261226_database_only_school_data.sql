-- Move school registration codes and School Admin applications into PostgreSQL.
ALTER TABLE public.schools
  ADD COLUMN IF NOT EXISTS school_code VARCHAR(6);

-- Preserve the existing KidsTech Global registration code from schools.json.
UPDATE public.schools
SET school_code = '482716'
WHERE id = '11111111-1111-4111-8111-111111111111'
  AND (school_code IS NULL OR school_code = '482716');

DO $migration$
DECLARE
  school_row RECORD;
  generated_code VARCHAR(6);
BEGIN
  FOR school_row IN SELECT id FROM public.schools WHERE school_code IS NULL LOOP
    LOOP
      generated_code := LPAD((FLOOR(RANDOM() * 900000)::INTEGER + 100000)::TEXT, 6, '0');
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM public.schools WHERE school_code = generated_code
      );
    END LOOP;
    UPDATE public.schools SET school_code = generated_code WHERE id = school_row.id;
  END LOOP;
END $migration$;

CREATE UNIQUE INDEX IF NOT EXISTS schools_school_code_unique
  ON public.schools (school_code);

ALTER TABLE public.schools
  ALTER COLUMN school_code SET NOT NULL;

CREATE TABLE IF NOT EXISTS public.school_admin_applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country VARCHAR(80) NOT NULL,
  state VARCHAR(80) NOT NULL,
  city VARCHAR(80) NOT NULL,
  address VARCHAR(200) NOT NULL DEFAULT '',
  postal_code VARCHAR(10) NOT NULL DEFAULT '',
  website VARCHAR(255),
  first_name VARCHAR(80) NOT NULL,
  middle_name VARCHAR(80) NOT NULL DEFAULT '',
  last_name VARCHAR(80) NOT NULL,
  gender VARCHAR(32) NOT NULL CHECK (gender IN ('Male', 'Female', 'Other')),
  job_title VARCHAR(100) NOT NULL,
  mobile_number VARCHAR(32) NOT NULL,
  alternate_mobile_number VARCHAR(32) NOT NULL DEFAULT '',
  google_email VARCHAR(254) NOT NULL,
  google_sub VARCHAR(255) NOT NULL,
  school_phone VARCHAR(32),
  school_email VARCHAR(254),
  status VARCHAR(24) NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN ('pending_approval', 'approved', 'rejected')),
  assigned_school_id UUID REFERENCES public.schools(id) ON DELETE RESTRICT,
  permissions JSONB,
  rejection_reason VARCHAR(500),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  CONSTRAINT school_admin_application_assignment_check CHECK (
    (status = 'approved' AND assigned_school_id IS NOT NULL AND permissions IS NOT NULL)
    OR (status <> 'approved' AND assigned_school_id IS NULL AND permissions IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS school_admin_applications_active_google_sub_unique
  ON public.school_admin_applications (google_sub)
  WHERE status IN ('pending_approval', 'approved');

CREATE INDEX IF NOT EXISTS school_admin_applications_status_submitted_idx
  ON public.school_admin_applications (status, submitted_at DESC);

ALTER TABLE public.school_admin_applications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS school_admin_applications_platform_access
  ON public.school_admin_applications;
CREATE POLICY school_admin_applications_platform_access
  ON public.school_admin_applications
  USING (TRUE)
  WITH CHECK (TRUE);

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.school_admin_applications TO kidstech_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.schools TO kidstech_app;
