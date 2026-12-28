-- KidsTech Global Production Model v2
-- Stage 6/10: academic delivery model.
-- Adds the canonical enrolment and unified teacher-assignment structures.
-- Legacy assignment tables remain intact; their rows are copied idempotently.

-- Academic year is nullable during the compatibility window because existing
-- classes have no reliable year dates. New class creation should supply it.
-- Composite unique targets required by tenant-preserving foreign keys.
-- UUID primary keys remain canonical; these indexes allow PostgreSQL to
-- enforce that referenced records belong to the same school.
CREATE UNIQUE INDEX IF NOT EXISTS users_id_school_unique
  ON public.users (id, school_id);
CREATE UNIQUE INDEX IF NOT EXISTS courses_id_school_unique
  ON public.courses (id, school_id);
CREATE UNIQUE INDEX IF NOT EXISTS subjects_id_school_unique
  ON public.subjects (id, school_id);

ALTER TABLE public.classes
  ADD COLUMN IF NOT EXISTS academic_year_id UUID;

CREATE UNIQUE INDEX IF NOT EXISTS classes_id_school_unique
  ON public.classes (id, school_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.classes'::regclass
       AND conname = 'classes_academic_year_school_fk'
  ) THEN
    ALTER TABLE public.classes
      ADD CONSTRAINT classes_academic_year_school_fk
      FOREIGN KEY (academic_year_id, school_id)
      REFERENCES public.academic_years (id, school_id)
      ON DELETE RESTRICT;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.student_enrolments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  class_id UUID NOT NULL,
  student_id UUID NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'completed', 'withdrawn', 'suspended')),
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT student_enrolments_school_class_student_unique
    UNIQUE (school_id, class_id, student_id),
  CONSTRAINT student_enrolments_class_school_fk
    FOREIGN KEY (class_id, school_id)
    REFERENCES public.classes (id, school_id) ON DELETE CASCADE,
  CONSTRAINT student_enrolments_student_school_fk
    FOREIGN KEY (student_id, school_id)
    REFERENCES public.users (id, school_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS student_enrolments_school_student_idx
  ON public.student_enrolments (school_id, student_id, status);

CREATE INDEX IF NOT EXISTS student_enrolments_school_class_idx
  ON public.student_enrolments (school_id, class_id, status);

-- The legacy teacher_assignments table used teacher_id as its primary
-- key (one row per teacher), which is incompatible with multiple class/subject
-- assignments. The latest verified inventory showed this table is empty.
DO $
BEGIN
  IF EXISTS (SELECT 1 FROM public.teacher_assignments) THEN
    RAISE EXCEPTION
      'Legacy teacher_assignments contains rows. Reconcile these rows before converting its primary key to the v2 assignment identity.';
  END IF;
END
$;

-- Ensure the merged assignment table has the v2 columns while preserving
-- any legacy columns already present in this table.
CREATE TABLE IF NOT EXISTS public.teacher_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  teacher_id UUID NOT NULL,
  role_type VARCHAR(24) NOT NULL,
  class_id UUID,
  subject_id UUID,
  course_id UUID,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.teacher_assignments
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS school_id UUID,
  ADD COLUMN IF NOT EXISTS teacher_id UUID,
  ADD COLUMN IF NOT EXISTS role_type VARCHAR(24),
  ADD COLUMN IF NOT EXISTS class_id UUID,
  ADD COLUMN IF NOT EXISTS subject_id UUID,
  ADD COLUMN IF NOT EXISTS course_id UUID,
  ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();

-- Migrate legacy teacher/class and teacher/subject relationships before
-- applying stricter constraints to the unified assignment table.
INSERT INTO public.teacher_assignments
  (school_id, teacher_id, role_type, class_id, assigned_at)
SELECT old.school_id, old.teacher_id, 'class_teacher',
       old.class_id, old.assigned_at
  FROM public.class_teacher_assignments old
 WHERE NOT EXISTS (
   SELECT 1 FROM public.teacher_assignments current
    WHERE current.school_id = old.school_id
      AND current.teacher_id = old.teacher_id
      AND current.role_type = 'class_teacher'
      AND current.class_id = old.class_id
 )
ON CONFLICT DO NOTHING;

INSERT INTO public.teacher_assignments
  (school_id, teacher_id, role_type, subject_id, course_id, assigned_at)
SELECT old.school_id, old.teacher_id, 'subject_teacher',
       old.subject_id, subject.course_id, old.assigned_at
  FROM public.teacher_subject_assignments old
  JOIN public.subjects subject
    ON subject.id = old.subject_id
   AND subject.school_id = old.school_id
 WHERE NOT EXISTS (
   SELECT 1 FROM public.teacher_assignments current
    WHERE current.school_id = old.school_id
      AND current.teacher_id = old.teacher_id
      AND current.role_type = 'subject_teacher'
      AND current.subject_id = old.subject_id
 )
ON CONFLICT DO NOTHING;

-- Convert old table shape to the canonical required fields. The existing
-- teacher_assignments table was empty in the latest inventory; fail clearly
-- if unexpected incomplete rows exist rather than inventing assignments.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.teacher_assignments
     WHERE school_id IS NULL OR teacher_id IS NULL OR role_type IS NULL
  ) THEN
    RAISE EXCEPTION
      'teacher_assignments contains incomplete legacy rows; reconcile them before applying v2 academic constraints.';
  END IF;
END
$$;

ALTER TABLE public.teacher_assignments
  ALTER COLUMN id SET NOT NULL,
  ALTER COLUMN school_id SET NOT NULL,
  ALTER COLUMN teacher_id SET NOT NULL,
  ALTER COLUMN role_type SET NOT NULL,
  ALTER COLUMN assigned_at SET NOT NULL,
  ALTER COLUMN created_at SET NOT NULL;

-- Remove legacy one-row-per-teacher constraints and nullable-school
-- semantics before applying the canonical multi-assignment key.
ALTER TABLE public.teacher_assignments
  DROP CONSTRAINT IF EXISTS teacher_assignment_class_requires_school,
  DROP CONSTRAINT IF EXISTS teacher_assignment_class_same_school;

DO $
DECLARE
  primary_key_name TEXT;
  primary_key_columns TEXT[];
  school_fk RECORD;
BEGIN
  SELECT constraint_row.conname,
         ARRAY_AGG(attribute.attname ORDER BY key_column.ordinality)
    INTO primary_key_name, primary_key_columns
    FROM pg_constraint AS constraint_row
    CROSS JOIN LATERAL unnest(constraint_row.conkey) WITH ORDINALITY
      AS key_column(attnum, ordinality)
    JOIN pg_attribute AS attribute
      ON attribute.attrelid = constraint_row.conrelid
     AND attribute.attnum = key_column.attnum
   WHERE constraint_row.conrelid = 'public.teacher_assignments'::regclass
     AND constraint_row.contype = 'p'
   GROUP BY constraint_row.conname;

  IF primary_key_columns = ARRAY['teacher_id']::TEXT[] THEN
    EXECUTE format(
      'ALTER TABLE public.teacher_assignments DROP CONSTRAINT %I',
      primary_key_name
    );
    ALTER TABLE public.teacher_assignments
      ADD CONSTRAINT teacher_assignments_pkey PRIMARY KEY (id);
  ELSIF primary_key_columns IS DISTINCT FROM ARRAY['id']::TEXT[] THEN
    RAISE EXCEPTION
      'Unexpected teacher_assignments primary key %. Expected teacher_id (legacy) or id (v2).',
      primary_key_columns;
  END IF;

  FOR school_fk IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.teacher_assignments'::regclass
       AND contype = 'f'
       AND confrelid = 'public.schools'::regclass
  LOOP
    EXECUTE format(
      'ALTER TABLE public.teacher_assignments DROP CONSTRAINT %I',
      school_fk.conname
    );
  END LOOP;

  ALTER TABLE public.teacher_assignments
    ADD CONSTRAINT teacher_assignments_school_fk
    FOREIGN KEY (school_id) REFERENCES public.schools(id) ON DELETE CASCADE;
END
$;

DO $
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'teacher_assignments'
       AND column_name = 'assigned_by'
  ) THEN
    ALTER TABLE public.teacher_assignments
      ALTER COLUMN assigned_by DROP NOT NULL;
  END IF;
END
$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.teacher_assignments'::regclass
       AND conname = 'teacher_assignments_role_type_check'
  ) THEN
    ALTER TABLE public.teacher_assignments
      ADD CONSTRAINT teacher_assignments_role_type_check
      CHECK (role_type IN ('class_teacher', 'subject_teacher', 'exam_teacher'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.teacher_assignments'::regclass
       AND conname = 'teacher_assignments_teacher_school_fk'
  ) THEN
    ALTER TABLE public.teacher_assignments
      ADD CONSTRAINT teacher_assignments_teacher_school_fk
      FOREIGN KEY (teacher_id, school_id)
      REFERENCES public.users (id, school_id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.teacher_assignments'::regclass
       AND conname = 'teacher_assignments_class_school_fk'
  ) THEN
    ALTER TABLE public.teacher_assignments
      ADD CONSTRAINT teacher_assignments_class_school_fk
      FOREIGN KEY (class_id, school_id)
      REFERENCES public.classes (id, school_id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.teacher_assignments'::regclass
       AND conname = 'teacher_assignments_subject_school_fk'
  ) THEN
    ALTER TABLE public.teacher_assignments
      ADD CONSTRAINT teacher_assignments_subject_school_fk
      FOREIGN KEY (subject_id, school_id)
      REFERENCES public.subjects (id, school_id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.teacher_assignments'::regclass
       AND conname = 'teacher_assignments_course_school_fk'
  ) THEN
    ALTER TABLE public.teacher_assignments
      ADD CONSTRAINT teacher_assignments_course_school_fk
      FOREIGN KEY (course_id, school_id)
      REFERENCES public.courses (id, school_id) ON DELETE CASCADE;
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS teacher_assignments_id_school_unique
  ON public.teacher_assignments (id, school_id);

CREATE UNIQUE INDEX IF NOT EXISTS teacher_assignments_role_target_unique
  ON public.teacher_assignments (
    school_id, teacher_id, role_type,
    COALESCE(class_id, '00000000-0000-0000-0000-000000000000'::UUID),
    COALESCE(subject_id, '00000000-0000-0000-0000-000000000000'::UUID)
  );

CREATE INDEX IF NOT EXISTS teacher_assignments_teacher_school_idx
  ON public.teacher_assignments (school_id, teacher_id);

CREATE INDEX IF NOT EXISTS teacher_assignments_class_school_idx
  ON public.teacher_assignments (school_id, class_id)
  WHERE class_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS teacher_assignments_subject_school_idx
  ON public.teacher_assignments (school_id, subject_id)
  WHERE subject_id IS NOT NULL;

-- Migrate existing single-class student assignments into enrolment history.
INSERT INTO public.student_enrolments
  (school_id, class_id, student_id, status, enrolled_at)
SELECT old.school_id, old.class_id, old.student_id, 'active', old.assigned_at
  FROM public.student_class_assignments old
ON CONFLICT (school_id, class_id, student_id) DO NOTHING;

COMMENT ON TABLE public.student_enrolments IS
  'School-scoped student class enrolment history; status supports transfers and completion without deleting history.';
COMMENT ON TABLE public.teacher_assignments IS
  'Unified teacher assignment model for class, subject and examination responsibilities. Replaces the separate assignment concepts after transition.';
