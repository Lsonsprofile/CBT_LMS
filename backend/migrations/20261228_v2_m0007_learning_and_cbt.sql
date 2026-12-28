-- KidsTech Global Production Model v2
-- Stage 7/10: learning delivery and computer-based testing.
-- All records are school-keyed. RLS is installed centrally in Stage 10 after
-- the authenticated transaction context and helper functions are ready.

CREATE TABLE IF NOT EXISTS public.learning_materials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL,
  class_id UUID NOT NULL,
  title VARCHAR(200) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  file_asset_id UUID,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, school_id),
  FOREIGN KEY (subject_id, school_id)
    REFERENCES public.subjects (id, school_id) ON DELETE RESTRICT,
  FOREIGN KEY (class_id, school_id)
    REFERENCES public.classes (id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (created_by, school_id)
    REFERENCES public.users (id, school_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  class_id UUID NOT NULL,
  subject_id UUID NOT NULL,
  title VARCHAR(200) NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  due_at TIMESTAMPTZ,
  total_marks NUMERIC(8,2) NOT NULL DEFAULT 100 CHECK (total_marks > 0),
  status VARCHAR(20) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published', 'closed', 'archived')),
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, school_id),
  FOREIGN KEY (class_id, school_id)
    REFERENCES public.classes (id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (subject_id, school_id)
    REFERENCES public.subjects (id, school_id) ON DELETE RESTRICT,
  FOREIGN KEY (created_by, school_id)
    REFERENCES public.users (id, school_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.assignment_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  assignment_id UUID NOT NULL,
  student_id UUID NOT NULL,
  submission_text TEXT,
  file_asset_id UUID,
  status VARCHAR(20) NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('draft', 'submitted', 'late', 'returned', 'graded')),
  submitted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, school_id),
  UNIQUE (school_id, assignment_id, student_id),
  FOREIGN KEY (assignment_id, school_id)
    REFERENCES public.assignments (id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (student_id, school_id)
    REFERENCES public.users (id, school_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.assignment_grades (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  submission_id UUID NOT NULL,
  graded_by UUID NOT NULL,
  score NUMERIC(8,2) NOT NULL CHECK (score >= 0),
  grade VARCHAR(20),
  feedback TEXT NOT NULL DEFAULT '',
  graded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (submission_id),
  FOREIGN KEY (submission_id, school_id)
    REFERENCES public.assignment_submissions (id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (graded_by, school_id)
    REFERENCES public.users (id, school_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.question_banks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL,
  name VARCHAR(160) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, school_id),
  FOREIGN KEY (subject_id, school_id)
    REFERENCES public.subjects (id, school_id) ON DELETE RESTRICT,
  FOREIGN KEY (created_by, school_id)
    REFERENCES public.users (id, school_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  question_bank_id UUID NOT NULL,
  question_type VARCHAR(24) NOT NULL DEFAULT 'multiple_choice'
    CHECK (question_type IN ('multiple_choice', 'multiple_select', 'true_false', 'short_answer', 'essay')),
  prompt TEXT NOT NULL,
  explanation TEXT NOT NULL DEFAULT '',
  default_marks NUMERIC(8,2) NOT NULL DEFAULT 1 CHECK (default_marks > 0),
  difficulty VARCHAR(16) NOT NULL DEFAULT 'medium'
    CHECK (difficulty IN ('easy', 'medium', 'hard')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, school_id),
  FOREIGN KEY (question_bank_id, school_id)
    REFERENCES public.question_banks (id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (created_by, school_id)
    REFERENCES public.users (id, school_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.question_options (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  question_id UUID NOT NULL,
  option_key VARCHAR(12) NOT NULL,
  option_text TEXT NOT NULL,
  is_correct BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (question_id, option_key),
  FOREIGN KEY (question_id, school_id)
    REFERENCES public.questions (id, school_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.examinations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  class_id UUID NOT NULL,
  subject_id UUID NOT NULL,
  title VARCHAR(200) NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  status VARCHAR(20) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published', 'in_progress', 'closed', 'archived')),
  published_at TIMESTAMPTZ,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, school_id),
  FOREIGN KEY (class_id, school_id)
    REFERENCES public.classes (id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (subject_id, school_id)
    REFERENCES public.subjects (id, school_id) ON DELETE RESTRICT,
  FOREIGN KEY (created_by, school_id)
    REFERENCES public.users (id, school_id) ON DELETE RESTRICT,
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
);

CREATE TABLE IF NOT EXISTS public.exam_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  examination_id UUID NOT NULL,
  question_id UUID NOT NULL,
  sort_order INTEGER NOT NULL,
  marks NUMERIC(8,2) NOT NULL CHECK (marks > 0),
  snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (examination_id, question_id),
  UNIQUE (examination_id, sort_order),
  UNIQUE (id, school_id),
  FOREIGN KEY (examination_id, school_id)
    REFERENCES public.examinations (id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (question_id, school_id)
    REFERENCES public.questions (id, school_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.exam_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  examination_id UUID NOT NULL,
  student_id UUID NOT NULL,
  attempt_number INTEGER NOT NULL DEFAULT 1 CHECK (attempt_number > 0),
  status VARCHAR(20) NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'submitted', 'auto_submitted', 'graded', 'voided')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at TIMESTAMPTZ,
  score NUMERIC(10,2),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, school_id),
  UNIQUE (school_id, examination_id, student_id, attempt_number),
  FOREIGN KEY (examination_id, school_id)
    REFERENCES public.examinations (id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (student_id, school_id)
    REFERENCES public.users (id, school_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.student_answers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  attempt_id UUID NOT NULL,
  exam_question_id UUID NOT NULL,
  selected_option_ids UUID[] NOT NULL DEFAULT '{}',
  answer_text TEXT,
  awarded_marks NUMERIC(8,2),
  feedback TEXT NOT NULL DEFAULT '',
  answered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (attempt_id, exam_question_id),
  FOREIGN KEY (attempt_id, school_id)
    REFERENCES public.exam_attempts (id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (exam_question_id, school_id)
    REFERENCES public.exam_questions (id, school_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS learning_materials_school_class_subject_idx
  ON public.learning_materials (school_id, class_id, subject_id);
CREATE INDEX IF NOT EXISTS assignments_school_class_due_idx
  ON public.assignments (school_id, class_id, due_at);
CREATE INDEX IF NOT EXISTS assignment_submissions_school_student_idx
  ON public.assignment_submissions (school_id, student_id, status);
CREATE INDEX IF NOT EXISTS question_banks_school_subject_idx
  ON public.question_banks (school_id, subject_id);
CREATE INDEX IF NOT EXISTS questions_school_bank_idx
  ON public.questions (school_id, question_bank_id);
CREATE INDEX IF NOT EXISTS examinations_school_class_window_idx
  ON public.examinations (school_id, class_id, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS exam_attempts_school_student_idx
  ON public.exam_attempts (school_id, student_id, examination_id);
CREATE INDEX IF NOT EXISTS student_answers_school_attempt_idx
  ON public.student_answers (school_id, attempt_id);

COMMENT ON COLUMN public.exam_questions.snapshot IS
  'Immutable published question, option and mark snapshot. Examination delivery must read this snapshot rather than mutable question-bank records.';
