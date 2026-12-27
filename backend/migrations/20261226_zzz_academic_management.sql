CREATE UNIQUE INDEX IF NOT EXISTS users_id_school_id_unique
  ON public.users (id, school_id);

CREATE TABLE IF NOT EXISTS public.courses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  description VARCHAR(500) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (school_id, name),
  UNIQUE (id, school_id)
);

CREATE TABLE IF NOT EXISTS public.subjects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  course_id UUID NOT NULL,
  name VARCHAR(120) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (course_id, name),
  UNIQUE (id, school_id),
  FOREIGN KEY (course_id, school_id)
    REFERENCES public.courses(id, school_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.class_teacher_assignments (
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  class_id UUID NOT NULL,
  teacher_id UUID NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (class_id, teacher_id),
  FOREIGN KEY (class_id, school_id)
    REFERENCES public.classes(id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (teacher_id, school_id)
    REFERENCES public.users(id, school_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.teacher_subject_assignments (
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL,
  teacher_id UUID NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (subject_id, teacher_id),
  FOREIGN KEY (subject_id, school_id)
    REFERENCES public.subjects(id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (teacher_id, school_id)
    REFERENCES public.users(id, school_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.student_class_assignments (
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  class_id UUID NOT NULL,
  student_id UUID NOT NULL UNIQUE,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (class_id, school_id)
    REFERENCES public.classes(id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (student_id, school_id)
    REFERENCES public.users(id, school_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.student_course_assignments (
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  course_id UUID NOT NULL,
  student_id UUID NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (course_id, student_id),
  FOREIGN KEY (course_id, school_id)
    REFERENCES public.courses(id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (student_id, school_id)
    REFERENCES public.users(id, school_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS academic_subjects_school_idx
  ON public.subjects (school_id, course_id);
CREATE INDEX IF NOT EXISTS academic_student_classes_school_idx
  ON public.student_class_assignments (school_id, class_id);
CREATE INDEX IF NOT EXISTS academic_student_courses_school_idx
  ON public.student_course_assignments (school_id, student_id);

ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.class_teacher_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teacher_subject_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_class_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_course_assignments ENABLE ROW LEVEL SECURITY;

CREATE POLICY courses_school_isolation ON public.courses
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);
CREATE POLICY subjects_school_isolation ON public.subjects
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);
CREATE POLICY class_teacher_assignments_school_isolation ON public.class_teacher_assignments
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);
CREATE POLICY teacher_subject_assignments_school_isolation ON public.teacher_subject_assignments
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);
CREATE POLICY student_class_assignments_school_isolation ON public.student_class_assignments
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);
CREATE POLICY student_course_assignments_school_isolation ON public.student_course_assignments
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.classes, public.courses, public.subjects,
  public.class_teacher_assignments, public.teacher_subject_assignments,
  public.student_class_assignments, public.student_course_assignments TO kidstech_app;
