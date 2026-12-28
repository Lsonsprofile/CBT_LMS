-- KidsTech Global Production Model v2
-- Stage 9/10: normalize global catalogue relationships and enforce academic
-- cross-table invariants. This is the final structural transition before RLS.

-- The class-course bridge is the tenant-owned association to the global
-- course catalogue. Create it here because this timestamped v2 migration runs
-- before the legacy 20261229 bridge migration.
CREATE TABLE IF NOT EXISTS public.class_courses (
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  class_id UUID NOT NULL,
  course_id UUID NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  PRIMARY KEY (class_id, course_id),
  CONSTRAINT class_courses_class_school_fk
    FOREIGN KEY (class_id, school_id)
    REFERENCES public.classes (id, school_id) ON DELETE CASCADE,
  CONSTRAINT class_courses_course_fk
    FOREIGN KEY (course_id) REFERENCES public.courses (id) ON DELETE RESTRICT
);

ALTER TABLE public.class_courses
  ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.class_courses'::regclass
       AND conname = 'class_courses_status_check'
  ) THEN
    ALTER TABLE public.class_courses
      ADD CONSTRAINT class_courses_status_check
      CHECK (status IN ('active', 'inactive', 'archived'));
  END IF;
END
$$;

-- Remove legacy composite tenant FKs involving course/subject catalogue rows.
-- Their tenant ownership is represented by class_courses in the v2 model.
DO $$
DECLARE
  item RECORD;
BEGIN
  FOR item IN
    SELECT conrelid::regclass AS table_name, conname
      FROM pg_constraint
     WHERE contype = 'f'
       AND NOT (
         conrelid = 'public.class_courses'::regclass
         AND confrelid = 'public.courses'::regclass
       )
       AND (
         confrelid IN ('public.courses'::regclass, 'public.subjects'::regclass)
         OR conrelid IN ('public.courses'::regclass, 'public.subjects'::regclass)
       )
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', item.table_name, item.conname);
  END LOOP;
END
$$;

-- Remove legacy school-specific RLS from global catalogue tables.
DROP POLICY IF EXISTS courses_school_isolation ON public.courses;
DROP POLICY IF EXISTS subjects_school_isolation ON public.subjects;
ALTER TABLE public.courses DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.subjects DISABLE ROW LEVEL SECURITY;

-- Convert catalogues to global tables. IDs and all existing course/subject
-- records remain unchanged; tenant associations stay in class_courses.
ALTER TABLE public.subjects DROP COLUMN IF EXISTS school_id CASCADE;
ALTER TABLE public.courses DROP COLUMN IF EXISTS school_id CASCADE;

-- Subjects are globally unique within their parent course.
CREATE UNIQUE INDEX IF NOT EXISTS subjects_id_course_unique
  ON public.subjects (id, course_id);
CREATE UNIQUE INDEX IF NOT EXISTS subjects_course_code_unique
  ON public.subjects (course_id, code);

-- PostgreSQL requires a unique target before the composite teacher-assignment FK.
CREATE UNIQUE INDEX IF NOT EXISTS class_courses_school_class_course_unique
  ON public.class_courses (school_id, class_id, course_id);

-- Restore simple catalogue references from school-owned learning records.
ALTER TABLE public.learning_materials
  ADD CONSTRAINT learning_materials_subject_fk
  FOREIGN KEY (subject_id) REFERENCES public.subjects(id) ON DELETE RESTRICT;

ALTER TABLE public.assignments
  ADD CONSTRAINT assignments_subject_fk
  FOREIGN KEY (subject_id) REFERENCES public.subjects(id) ON DELETE RESTRICT;

ALTER TABLE public.question_banks
  ADD CONSTRAINT question_banks_subject_fk
  FOREIGN KEY (subject_id) REFERENCES public.subjects(id) ON DELETE RESTRICT;

ALTER TABLE public.examinations
  ADD CONSTRAINT examinations_subject_fk
  FOREIGN KEY (subject_id) REFERENCES public.subjects(id) ON DELETE RESTRICT;

ALTER TABLE public.report_card_subjects
  ADD CONSTRAINT report_card_subjects_subject_fk
  FOREIGN KEY (subject_id) REFERENCES public.subjects(id) ON DELETE RESTRICT;

-- Global course and subject relationships.
ALTER TABLE public.subjects
  ADD CONSTRAINT subjects_course_fk
  FOREIGN KEY (course_id) REFERENCES public.courses(id) ON DELETE RESTRICT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.class_courses'::regclass
       AND conname = 'class_courses_course_fk'
  ) THEN
    ALTER TABLE public.class_courses
      ADD CONSTRAINT class_courses_course_fk
      FOREIGN KEY (course_id) REFERENCES public.courses(id) ON DELETE RESTRICT;
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS class_courses_school_class_course_unique
  ON public.class_courses (school_id, class_id, course_id);

-- Teacher assignment integrity: a subject assignment must name its parent
-- course, and the class must actually take that course.
ALTER TABLE public.teacher_assignments
  ADD CONSTRAINT teacher_assignments_subject_course_fk
  FOREIGN KEY (subject_id, course_id)
  REFERENCES public.subjects (id, course_id) ON DELETE RESTRICT;

ALTER TABLE public.teacher_assignments
  ADD CONSTRAINT teacher_assignments_class_course_fk
  FOREIGN KEY (school_id, class_id, course_id)
  REFERENCES public.class_courses (school_id, class_id, course_id)
  ON DELETE RESTRICT;

ALTER TABLE public.teacher_assignments
  ADD CONSTRAINT teacher_assignments_role_target_check
  CHECK (
    (role_type = 'class_teacher'
      AND class_id IS NOT NULL AND subject_id IS NULL AND course_id IS NULL)
    OR
    (role_type IN ('subject_teacher', 'exam_teacher')
      AND class_id IS NOT NULL AND subject_id IS NOT NULL AND course_id IS NOT NULL)
  );

-- Subject-based learning content must belong to a course assigned to its class.
-- These triggers enforce the relationship without duplicating course_id across
-- every learning table.
CREATE OR REPLACE FUNCTION public.enforce_class_subject_course()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  subject_course_id UUID;
BEGIN
  SELECT course_id INTO subject_course_id
    FROM public.subjects
   WHERE id = NEW.subject_id;

  IF subject_course_id IS NULL OR NOT EXISTS (
    SELECT 1
      FROM public.class_courses
     WHERE school_id = NEW.school_id
       AND class_id = NEW.class_id
       AND course_id = subject_course_id
       AND status = 'active'
  ) THEN
    RAISE EXCEPTION
      'Subject % does not belong to a course assigned to class % in school %',
      NEW.subject_id, NEW.class_id, NEW.school_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS learning_materials_class_subject_course_trg
  ON public.learning_materials;
CREATE TRIGGER learning_materials_class_subject_course_trg
BEFORE INSERT OR UPDATE OF school_id, class_id, subject_id
ON public.learning_materials
FOR EACH ROW EXECUTE FUNCTION public.enforce_class_subject_course();

DROP TRIGGER IF EXISTS assignments_class_subject_course_trg
  ON public.assignments;
CREATE TRIGGER assignments_class_subject_course_trg
BEFORE INSERT OR UPDATE OF school_id, class_id, subject_id
ON public.assignments
FOR EACH ROW EXECUTE FUNCTION public.enforce_class_subject_course();

DROP TRIGGER IF EXISTS examinations_class_subject_course_trg
  ON public.examinations;
CREATE TRIGGER examinations_class_subject_course_trg
BEFORE INSERT OR UPDATE OF school_id, class_id, subject_id
ON public.examinations
FOR EACH ROW EXECUTE FUNCTION public.enforce_class_subject_course();

-- Catalogue tables are global and readable through the application role;
-- write authority remains controlled by backend platform permissions.
GRANT SELECT ON public.courses, public.subjects TO kidstech_app;
REVOKE INSERT, UPDATE, DELETE ON public.courses, public.subjects FROM kidstech_app;

COMMENT ON TABLE public.courses IS
  'Global course catalogue. Schools associate courses with classes through class_courses.';
COMMENT ON TABLE public.subjects IS
  'Global subject catalogue. Each subject belongs to one global course.';
COMMENT ON TABLE public.class_courses IS
  'Tenant-scoped bridge connecting school classes to globally defined courses.';
