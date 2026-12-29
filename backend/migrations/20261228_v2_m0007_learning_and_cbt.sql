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
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE RESTRICT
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
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE RESTRICT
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
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE CASCADE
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
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE RESTRICT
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
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE RESTRICT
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
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE RESTRICT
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
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE RESTRICT,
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
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE CASCADE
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


-- Published examination content is frozen in exam_questions.snapshot.
-- Keep source question/options unchanged once any published examination uses it.
CREATE OR REPLACE FUNCTION public.prevent_published_question_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  target_question_id UUID;
  affected_question_ids UUID[];
BEGIN
  IF TG_TABLE_NAME = 'questions' THEN
    target_question_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
    IF EXISTS (
      SELECT 1
        FROM public.exam_questions AS eq
        JOIN public.examinations AS e
          ON e.id = eq.examination_id
         AND e.school_id = eq.school_id
       WHERE eq.question_id = target_question_id
         AND e.status IN ('published', 'in_progress', 'closed', 'archived')
    ) THEN
      RAISE EXCEPTION
        'Question % is used by a published examination and cannot be changed or removed.',
        target_question_id
        USING ERRCODE = '55000';
    END IF;
  ELSE
    IF TG_OP = 'INSERT' THEN
      affected_question_ids := ARRAY[NEW.question_id];
    ELSIF TG_OP = 'UPDATE' THEN
      affected_question_ids := ARRAY[OLD.question_id, NEW.question_id];
    ELSE
      affected_question_ids := ARRAY[OLD.question_id];
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.exam_questions AS eq
        JOIN public.examinations AS e
          ON e.id = eq.examination_id
         AND e.school_id = eq.school_id
       WHERE eq.question_id = ANY(affected_question_ids)
         AND e.status IN ('published', 'in_progress', 'closed', 'archived')
    ) THEN
      RAISE EXCEPTION
        'Options belonging to a question used by a published examination cannot be changed or removed.'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS questions_published_immutable_trg ON public.questions;
CREATE TRIGGER questions_published_immutable_trg
BEFORE UPDATE OR DELETE ON public.questions
FOR EACH ROW EXECUTE FUNCTION public.prevent_published_question_mutation();

DROP TRIGGER IF EXISTS question_options_published_immutable_trg ON public.question_options;
CREATE TRIGGER question_options_published_immutable_trg
BEFORE INSERT OR UPDATE OR DELETE ON public.question_options
FOR EACH ROW EXECUTE FUNCTION public.prevent_published_question_mutation();

-- Enforce marks against their parent records, including cross-row changes.
-- Prevent lowering an assignment maximum below grades already recorded.
CREATE OR REPLACE FUNCTION public.prevent_assignment_maximum_reduction()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.total_marks < OLD.total_marks
     AND EXISTS (
       SELECT 1
         FROM public.assignment_submissions AS submission
         JOIN public.assignment_grades AS grade
           ON grade.submission_id = submission.id
          AND grade.school_id = submission.school_id
        WHERE submission.assignment_id = OLD.id
          AND submission.school_id = OLD.school_id
          AND grade.score > NEW.total_marks
     ) THEN
    RAISE EXCEPTION
      'Assignment maximum cannot be reduced below an existing grade.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS assignment_maximum_reduction_trg ON public.assignments;
CREATE TRIGGER assignment_maximum_reduction_trg
BEFORE UPDATE OF total_marks ON public.assignments
FOR EACH ROW EXECUTE FUNCTION public.prevent_assignment_maximum_reduction();

-- A published examination cannot be reset to draft to bypass immutability.
CREATE OR REPLACE FUNCTION public.prevent_published_exam_reset()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN ('published', 'in_progress', 'closed', 'archived')
     AND NEW.status = 'draft' THEN
    RAISE EXCEPTION
      'A published examination cannot be reset to draft.'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS examinations_no_reset_to_draft_trg ON public.examinations;
CREATE TRIGGER examinations_no_reset_to_draft_trg
BEFORE UPDATE OF status ON public.examinations
FOR EACH ROW EXECUTE FUNCTION public.prevent_published_exam_reset();

-- Freeze the published exam-question snapshot, marks and question linkage.
CREATE OR REPLACE FUNCTION public.prevent_published_exam_question_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  affected_exam_ids UUID[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    affected_exam_ids := ARRAY[NEW.examination_id];
  ELSIF TG_OP = 'UPDATE' THEN
    affected_exam_ids := ARRAY[OLD.examination_id, NEW.examination_id];
  ELSE
    affected_exam_ids := ARRAY[OLD.examination_id];
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.examinations AS examination
     WHERE examination.id = ANY(affected_exam_ids)
       AND examination.status IN ('published', 'in_progress', 'closed', 'archived')
  ) THEN
    RAISE EXCEPTION
      'Questions and snapshots in a published examination cannot be changed or removed.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS exam_questions_published_immutable_trg ON public.exam_questions;
CREATE TRIGGER exam_questions_published_immutable_trg
BEFORE INSERT OR UPDATE OR DELETE ON public.exam_questions
FOR EACH ROW EXECUTE FUNCTION public.prevent_published_exam_question_mutation();

CREATE OR REPLACE FUNCTION public.enforce_assignment_grade_maximum()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  maximum_marks NUMERIC(8,2);
BEGIN
  SELECT a.total_marks
    INTO maximum_marks
    FROM public.assignment_submissions AS s
    JOIN public.assignments AS a
      ON a.id = s.assignment_id
     AND a.school_id = s.school_id
   WHERE s.id = NEW.submission_id
     AND s.school_id = NEW.school_id
   FOR SHARE OF a;

  IF maximum_marks IS NULL OR NEW.score > maximum_marks THEN
    RAISE EXCEPTION 'Assignment grade exceeds the assignment maximum.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS assignment_grade_maximum_trg ON public.assignment_grades;
CREATE TRIGGER assignment_grade_maximum_trg
BEFORE INSERT OR UPDATE OF submission_id, school_id, score
ON public.assignment_grades
FOR EACH ROW EXECUTE FUNCTION public.enforce_assignment_grade_maximum();

CREATE OR REPLACE FUNCTION public.enforce_awarded_exam_marks_maximum()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  maximum_marks NUMERIC(8,2);
BEGIN
  SELECT eq.marks
    INTO maximum_marks
    FROM public.exam_questions AS eq
   WHERE eq.id = NEW.exam_question_id
     AND eq.school_id = NEW.school_id
   FOR SHARE;

  IF maximum_marks IS NULL
     OR (NEW.awarded_marks IS NOT NULL AND NEW.awarded_marks > maximum_marks)
     OR (NEW.awarded_marks IS NOT NULL AND NEW.awarded_marks < 0) THEN
    RAISE EXCEPTION 'Awarded marks must be between zero and the question maximum.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS student_answer_marks_maximum_trg ON public.student_answers;
CREATE TRIGGER student_answer_marks_maximum_trg
BEFORE INSERT OR UPDATE OF exam_question_id, school_id, awarded_marks
ON public.student_answers
FOR EACH ROW EXECUTE FUNCTION public.enforce_awarded_exam_marks_maximum();

-- UUID arrays are validated against the immutable option snapshot. This avoids
-- a cross-row foreign key that cannot be expressed for an array column.
CREATE OR REPLACE FUNCTION public.validate_student_answer_options()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  question_snapshot JSONB;
  option_id UUID;
  allowed_ids UUID[] := '{}';
BEGIN
  IF cardinality(NEW.selected_option_ids) = 0 THEN
    RETURN NEW;
  END IF;

  SELECT eq.snapshot
    INTO question_snapshot
    FROM public.exam_questions AS eq
   WHERE eq.id = NEW.exam_question_id
     AND eq.school_id = NEW.school_id
   FOR SHARE;

  IF question_snapshot IS NULL
     OR jsonb_typeof(question_snapshot -> 'options') <> 'array' THEN
    RAISE EXCEPTION 'Exam question snapshot has no valid option list.'
      USING ERRCODE = '23514';
  END IF;

  FOR option_id IN
    SELECT (option_item ->> 'id')::UUID
      FROM jsonb_array_elements(question_snapshot -> 'options') AS option_item
  LOOP
    allowed_ids := array_append(allowed_ids, option_id);
  END LOOP;

  IF EXISTS (
    SELECT 1
      FROM unnest(NEW.selected_option_ids) AS selected(id)
     WHERE NOT (selected.id = ANY(allowed_ids))
  ) THEN
    RAISE EXCEPTION 'Answer contains an option outside the published snapshot.'
      USING ERRCODE = '23514';
  END IF;

  IF cardinality(NEW.selected_option_ids) <> (
    SELECT COUNT(DISTINCT selected.id)
      FROM unnest(NEW.selected_option_ids) AS selected(id)
  ) THEN
    RAISE EXCEPTION 'An answer cannot select the same option more than once.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS student_answer_options_snapshot_trg ON public.student_answers;
CREATE TRIGGER student_answer_options_snapshot_trg
BEFORE INSERT OR UPDATE OF exam_question_id, school_id, selected_option_ids
ON public.student_answers
FOR EACH ROW EXECUTE FUNCTION public.validate_student_answer_options();
