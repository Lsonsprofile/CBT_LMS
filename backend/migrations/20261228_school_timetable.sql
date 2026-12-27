CREATE TABLE IF NOT EXISTS public.timetable_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  class_id UUID NOT NULL,
  subject_id UUID NOT NULL,
  teacher_id UUID NOT NULL,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  room VARCHAR(80),
  status VARCHAR(16) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published')),
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT timetable_entry_valid_time CHECK (end_time > start_time),
  CONSTRAINT timetable_entry_id_school_unique UNIQUE (id, school_id),
  CONSTRAINT timetable_entry_class_school_fk
    FOREIGN KEY (class_id, school_id)
    REFERENCES public.classes(id, school_id) ON DELETE CASCADE,
  CONSTRAINT timetable_entry_subject_school_fk
    FOREIGN KEY (subject_id, school_id)
    REFERENCES public.subjects(id, school_id) ON DELETE CASCADE,
  CONSTRAINT timetable_entry_teacher_school_fk
    FOREIGN KEY (teacher_id, school_id)
    REFERENCES public.users(id, school_id) ON DELETE CASCADE,
  CONSTRAINT timetable_entry_creator_school_fk
    FOREIGN KEY (created_by, school_id)
    REFERENCES public.users(id, school_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS timetable_entries_school_class_day_idx
  ON public.timetable_entries (school_id, class_id, day_of_week, start_time);
CREATE INDEX IF NOT EXISTS timetable_entries_school_teacher_day_idx
  ON public.timetable_entries (school_id, teacher_id, day_of_week, start_time);
CREATE INDEX IF NOT EXISTS timetable_entries_published_student_idx
  ON public.timetable_entries (school_id, class_id, day_of_week, start_time)
  WHERE status = 'published';

ALTER TABLE public.timetable_entries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS timetable_entries_school_isolation ON public.timetable_entries;
CREATE POLICY timetable_entries_school_isolation ON public.timetable_entries
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.timetable_entries TO kidstech_app;
