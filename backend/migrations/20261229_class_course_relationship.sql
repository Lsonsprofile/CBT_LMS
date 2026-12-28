CREATE TABLE IF NOT EXISTS public.class_courses (
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  class_id UUID NOT NULL,
  course_id UUID NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (class_id, course_id),
  CONSTRAINT class_courses_class_school_fk
    FOREIGN KEY (class_id, school_id)
    REFERENCES public.classes(id, school_id) ON DELETE CASCADE,
  CONSTRAINT class_courses_course_fk
    FOREIGN KEY (course_id)
    REFERENCES public.courses(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS class_courses_school_course_idx
  ON public.class_courses (school_id, course_id, class_id);

-- Preserve existing enrolment intent by linking a course to a class whenever
-- at least one student in that class already has an individual course assignment.
INSERT INTO public.class_courses (school_id, class_id, course_id)
SELECT DISTINCT class_assignment.school_id,
       class_assignment.class_id,
       course_assignment.course_id
FROM public.student_class_assignments AS class_assignment
JOIN public.student_course_assignments AS course_assignment
  ON course_assignment.school_id = class_assignment.school_id
 AND course_assignment.student_id = class_assignment.student_id
ON CONFLICT (class_id, course_id) DO NOTHING;

-- Existing timetable entries also represent a class/course relationship.
INSERT INTO public.class_courses (school_id, class_id, course_id)
SELECT DISTINCT entry.school_id, entry.class_id, subject.course_id
FROM public.timetable_entries AS entry
JOIN public.subjects AS subject
  ON subject.id = entry.subject_id
ON CONFLICT (class_id, course_id) DO NOTHING;

-- A legacy subject-teacher assignment did not identify a class.
-- Resolve it against the classes that take the subject's parent course.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.teacher_subject_assignments AS legacy
      JOIN public.subjects AS subject
        ON subject.id = legacy.subject_id
      LEFT JOIN public.class_courses AS allocation
        ON allocation.school_id = legacy.school_id
       AND allocation.course_id = subject.course_id
     WHERE allocation.class_id IS NULL
  ) THEN
    RAISE EXCEPTION
      'A legacy teacher-subject assignment has no class-course allocation. Reconcile the class/course relationship before migrating it.';
  END IF;
END
$$;

INSERT INTO public.teacher_assignments
  (school_id, teacher_id, role_type, class_id, subject_id, course_id, assigned_at)
SELECT legacy.school_id, legacy.teacher_id, 'subject_teacher',
       allocation.class_id, legacy.subject_id, subject.course_id, legacy.assigned_at
  FROM public.teacher_subject_assignments AS legacy
  JOIN public.subjects AS subject
    ON subject.id = legacy.subject_id
  JOIN public.class_courses AS allocation
    ON allocation.school_id = legacy.school_id
   AND allocation.course_id = subject.course_id
ON CONFLICT DO NOTHING;

ALTER TABLE public.class_courses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS class_courses_school_isolation ON public.class_courses;
CREATE POLICY class_courses_school_isolation ON public.class_courses
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.class_courses TO kidstech_app;
