-- KidsTech Global Production Model v2
-- Stage 5/10: normalize the course and subject catalogues.
-- Compatibility phase: preserve the legacy school_id columns and all existing
-- school-scoped relationships. Stage 6/9 moves associations to the global
-- catalogue model and removes legacy tenant ownership only after references
-- have been migrated and verified.

ALTER TABLE public.courses
  ADD COLUMN IF NOT EXISTS code VARCHAR(40),
  ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active';

ALTER TABLE public.subjects
  ADD COLUMN IF NOT EXISTS code VARCHAR(40),
  ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active';

-- Existing course codes are school-scoped. Keep them unchanged in course_code;
-- assign a deterministic global catalogue code without relying on names or
-- school-local identifiers. UUID-derived values remain stable on reruns.
UPDATE public.courses
   SET code = 'COURSE-' || UPPER(REPLACE(id::text, '-', ''))
 WHERE code IS NULL;

UPDATE public.subjects
   SET code = 'SUBJECT-' || UPPER(REPLACE(id::text, '-', ''))
 WHERE code IS NULL;

ALTER TABLE public.courses
  ALTER COLUMN code SET NOT NULL;

ALTER TABLE public.subjects
  ALTER COLUMN code SET NOT NULL;

ALTER TABLE public.courses
  ALTER COLUMN code SET DEFAULT ('COURSE-' || UPPER(REPLACE(gen_random_uuid()::text, '-', '')));

ALTER TABLE public.subjects
  ALTER COLUMN code SET DEFAULT ('SUBJECT-' || UPPER(REPLACE(gen_random_uuid()::text, '-', '')));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.courses'::regclass
       AND conname = 'courses_status_check'
  ) THEN
    ALTER TABLE public.courses
      ADD CONSTRAINT courses_status_check
      CHECK (status IN ('active', 'inactive', 'archived'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.subjects'::regclass
       AND conname = 'subjects_status_check'
  ) THEN
    ALTER TABLE public.subjects
      ADD CONSTRAINT subjects_status_check
      CHECK (status IN ('active', 'inactive', 'archived'));
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS courses_global_code_unique
  ON public.courses (code);

CREATE UNIQUE INDEX IF NOT EXISTS subjects_course_code_unique
  ON public.subjects (course_id, code);

CREATE INDEX IF NOT EXISTS courses_status_idx
  ON public.courses (status);

CREATE INDEX IF NOT EXISTS subjects_status_idx
  ON public.subjects (status);

COMMENT ON COLUMN public.courses.code IS
  'Stable global catalogue identifier. Legacy school-scoped course_code remains during transition.';
COMMENT ON COLUMN public.subjects.code IS
  'Stable subject identifier within its course. Generated from the immutable UUID for legacy rows.';
COMMENT ON COLUMN public.courses.school_id IS
  'Legacy tenant ownership retained temporarily; removed only after class-course and teacher-assignment references are migrated.';
COMMENT ON COLUMN public.subjects.school_id IS
  'Legacy tenant ownership retained temporarily; removed only after academic references are migrated.';
