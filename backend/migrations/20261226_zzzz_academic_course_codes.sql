ALTER TABLE public.courses
  ADD COLUMN IF NOT EXISTS course_code VARCHAR(24);

UPDATE public.courses
SET course_code = 'KT-' || UPPER(SUBSTRING(MD5(id::text || clock_timestamp()::text || random()::text) FROM 1 FOR 10))
WHERE course_code IS NULL;

ALTER TABLE public.courses
  ALTER COLUMN course_code SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS courses_school_course_code_unique
  ON public.courses (school_id, course_code);

COMMENT ON COLUMN public.courses.course_code IS
  'School-scoped course reference; informational only and never used for student registration or self-enrolment.';

ALTER TABLE public.courses
  ALTER COLUMN course_code SET DEFAULT ('KT-' || UPPER(SUBSTRING(MD5(random()::text || clock_timestamp()::text) FROM 1 FOR 10)));
