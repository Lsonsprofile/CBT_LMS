ALTER TABLE public.courses
  ADD COLUMN IF NOT EXISTS course_code VARCHAR(20);

UPDATE public.courses
SET course_code = 'KT-' || UPPER(SUBSTRING(REPLACE(id::TEXT, '-', '') FROM 1 FOR 8))
WHERE course_code IS NULL OR BTRIM(course_code) = '';

ALTER TABLE public.courses
  ALTER COLUMN course_code SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS courses_school_course_code_unique
  ON public.courses (school_id, UPPER(course_code));

ALTER TABLE public.courses
  ADD CONSTRAINT courses_course_code_format_check
  CHECK (course_code ~ '^[A-Za-z0-9-]{3,20}$');
