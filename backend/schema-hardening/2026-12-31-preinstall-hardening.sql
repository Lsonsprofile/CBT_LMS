-- KidsTech Global: pre-install schema hardening patch
-- Target: apply immediately after backend/kidstech-global-schema.sql
-- Baseline branch: rebuild/authoritative-66-table-baseline
-- This patch is additive/replacement-only and does not drop application data.
-- Review and test on a disposable database before production installation.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Exam deadlines are server-derived and immutable.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_exam_attempt_policy() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  e examinations%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.started_at IS DISTINCT FROM OLD.started_at
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
      RAISE EXCEPTION 'exam_attempts: started_at and expires_at are immutable'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO e
    FROM examinations
   WHERE id = NEW.examination_id AND school_id = NEW.school_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF e.status NOT IN ('published', 'closed') THEN
    RAISE EXCEPTION 'examination % is not open for attempts (status %)', e.id, e.status
      USING ERRCODE = 'check_violation';
  END IF;

  IF e.scheduled_start_at IS NOT NULL AND statement_timestamp() < e.scheduled_start_at THEN
    RAISE EXCEPTION 'examination % opens at %', e.id, e.scheduled_start_at
      USING ERRCODE = 'check_violation';
  END IF;

  IF e.scheduled_end_at IS NOT NULL AND statement_timestamp() > e.scheduled_end_at THEN
    RAISE EXCEPTION 'examination % closed at %', e.id, e.scheduled_end_at
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.attempt_number > e.max_attempts THEN
    RAISE EXCEPTION 'attempt % exceeds the policy for examination % (max_attempts = %)',
      NEW.attempt_number, e.id, e.max_attempts
      USING ERRCODE = 'check_violation';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM student_class_assignments sca
     WHERE sca.school_id = NEW.school_id
       AND sca.student_id = NEW.student_id
       AND sca.class_id = e.class_id
       AND sca.is_current
  ) THEN
    RAISE EXCEPTION 'student % is not currently placed in class % of examination %',
      NEW.student_id, e.class_id, e.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- Ignore client-supplied start/deadline values.
  NEW.started_at := statement_timestamp();
  NEW.expires_at := NEW.started_at + make_interval(mins => e.duration_minutes);
  IF e.scheduled_end_at IS NOT NULL THEN
    NEW.expires_at := LEAST(NEW.expires_at, e.scheduled_end_at);
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_exam_attempt_policy ON exam_attempts;
CREATE TRIGGER trg_exam_attempt_policy
  BEFORE INSERT OR UPDATE ON exam_attempts
  FOR EACH ROW EXECUTE FUNCTION app.enforce_exam_attempt_policy();

-- ---------------------------------------------------------------------------
-- 2. Validate MCQ/true-false questions on INSERT as well as type changes.
-- The existing deferred function already handles questions-table events.
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_question_type_integrity ON questions;
CREATE CONSTRAINT TRIGGER trg_question_type_integrity
  AFTER INSERT OR UPDATE OF question_type ON questions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.enforce_question_option_integrity();

-- ---------------------------------------------------------------------------
-- 3. Report-card totals must be coherent.
-- ---------------------------------------------------------------------------
ALTER TABLE report_cards DROP CONSTRAINT IF EXISTS chk_report_cards_totals;
ALTER TABLE report_cards
  ADD CONSTRAINT chk_report_cards_totals
  CHECK (
    (total_score IS NULL AND total_max_score IS NULL)
    OR
    (total_score IS NOT NULL AND total_max_score IS NOT NULL
     AND total_max_score > 0 AND total_score >= 0
     AND total_score <= total_max_score)
  );

-- ---------------------------------------------------------------------------
-- 4. Assignment grade cannot exceed the assignment's configured maximum.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.check_assignment_grade_score() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_max_score numeric(6,2);
BEGIN
  SELECT a.max_score INTO v_max_score
    FROM assignment_submissions s
    JOIN assignments a
      ON a.school_id = s.school_id AND a.id = s.assignment_id
   WHERE s.school_id = NEW.school_id
     AND s.id = NEW.submission_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'assignment_grades: matching submission/assignment not found'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF NEW.score < 0 OR NEW.score > v_max_score THEN
    RAISE EXCEPTION 'assignment_grades: score % is outside 0..%', NEW.score, v_max_score
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_check_assignment_grade_score ON assignment_grades;
CREATE TRIGGER trg_check_assignment_grade_score
  BEFORE INSERT OR UPDATE OF score, submission_id, school_id ON assignment_grades
  FOR EACH ROW EXECUTE FUNCTION app.check_assignment_grade_score();

-- ---------------------------------------------------------------------------
-- 5. Awarded marks cannot exceed the marks allocated to the exam question.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.check_student_answer_marks() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_max_marks numeric(5,2);
BEGIN
  IF NEW.marks_awarded IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT marks INTO v_max_marks
    FROM exam_questions
   WHERE id = NEW.exam_question_id
     AND examination_id = NEW.examination_id
     AND school_id = NEW.school_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'student_answers: matching exam question not found'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF NEW.marks_awarded < 0 OR NEW.marks_awarded > v_max_marks THEN
    RAISE EXCEPTION 'student_answers: awarded marks % are outside 0..%',
      NEW.marks_awarded, v_max_marks
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_check_student_answer_marks ON student_answers;
CREATE TRIGGER trg_check_student_answer_marks
  BEFORE INSERT OR UPDATE OF marks_awarded, exam_question_id, examination_id, school_id
  ON student_answers
  FOR EACH ROW EXECUTE FUNCTION app.check_student_answer_marks();

-- ---------------------------------------------------------------------------
-- 6. Serialize revision assignment for the same student/assignment pair.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.manage_submission_revision() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  next_rev smallint;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended(NEW.assignment_id::text || ':' || NEW.student_id::text, 0)
  );

  SELECT (coalesce(max(revision), 0) + 1)::smallint INTO next_rev
    FROM assignment_submissions
   WHERE assignment_id = NEW.assignment_id
     AND student_id = NEW.student_id;

  IF next_rev IS NULL OR next_rev < 1 THEN
    RAISE EXCEPTION 'assignment_submissions: revision counter overflow'
      USING ERRCODE = 'numeric_value_out_of_range';
  END IF;

  NEW.revision := next_rev;

  IF NEW.is_current THEN
    UPDATE assignment_submissions
       SET is_current = false
     WHERE assignment_id = NEW.assignment_id
       AND student_id = NEW.student_id
       AND is_current;
  END IF;

  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- 7. A membership's role must be valid for its member type and school.
-- Platform role templates remain reusable across schools; custom roles must
-- belong to the same school as the membership.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.check_membership_role_scope() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_role_school_id uuid;
  v_role_key text;
BEGIN
  SELECT school_id, key::text
    INTO v_role_school_id, v_role_key
    FROM roles
   WHERE id = NEW.role_id;

  IF NOT FOUND THEN
    RETURN NEW; -- the FK reports a missing role
  END IF;

  IF v_role_school_id IS NOT NULL AND v_role_school_id IS DISTINCT FROM NEW.school_id THEN
    RAISE EXCEPTION 'school_memberships: custom role must belong to the same school'
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_role_school_id IS NULL AND v_role_key IS DISTINCT FROM (
       CASE NEW.member_type
         WHEN 'school_admin' THEN 'school_admin'
         WHEN 'teacher'      THEN 'teacher'
         WHEN 'student'      THEN 'student'
         WHEN 'staff'        THEN 'school_staff'
       END
  ) THEN
    RAISE EXCEPTION 'school_memberships: platform role % is incompatible with member type %',
      v_role_key, NEW.member_type
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_membership_role_scope ON school_memberships;
CREATE TRIGGER trg_membership_role_scope
  BEFORE INSERT OR UPDATE OF role_id, school_id, member_type ON school_memberships
  FOR EACH ROW EXECUTE FUNCTION app.check_membership_role_scope();

-- ---------------------------------------------------------------------------
-- 8. Published report cards and their subject rows are immutable.
-- Withdrawal remains an allowed status-only transition.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.guard_published_report_card() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'published' THEN
      RAISE EXCEPTION 'report_cards: published report cards cannot be deleted'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'published' THEN
    IF NEW.status NOT IN ('published', 'withdrawn')
       OR (to_jsonb(NEW) - 'updated_at' - 'status')
          IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'status') THEN
      RAISE EXCEPTION 'report_cards: published report cards are immutable; withdraw instead'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_guard_published_report_card ON report_cards;
CREATE TRIGGER trg_guard_published_report_card
  BEFORE UPDATE OR DELETE ON report_cards
  FOR EACH ROW EXECUTE FUNCTION app.guard_published_report_card();

CREATE OR REPLACE FUNCTION app.guard_published_report_card_subject() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_report_card_id uuid;
  v_status text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_report_card_id := NEW.report_card_id;
  ELSE
    v_report_card_id := OLD.report_card_id;
  END IF;

  SELECT status INTO v_status
    FROM report_cards
   WHERE id = v_report_card_id;

  IF v_status = 'published' THEN
    RAISE EXCEPTION 'report_card_subjects: subjects of a published report card are immutable'
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.report_card_id IS DISTINCT FROM OLD.report_card_id THEN
    SELECT status INTO v_status FROM report_cards WHERE id = NEW.report_card_id;
    IF v_status = 'published' THEN
      RAISE EXCEPTION 'report_card_subjects: cannot move a subject into a published report card'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_guard_published_report_card_subject ON report_card_subjects;
CREATE TRIGGER trg_guard_published_report_card_subject
  BEFORE INSERT OR UPDATE OR DELETE ON report_card_subjects
  FOR EACH ROW EXECUTE FUNCTION app.guard_published_report_card_subject();

COMMIT;

-- ---------------------------------------------------------------------------
-- Mandatory follow-up before production:
-- * Review authentication/session context. app.current_user_id() and
--   app.is_platform_admin() currently read custom GUC values. They are safe
--   only if untrusted clients cannot connect with a DB role able to set those
--   values and execute application queries. Confirm the backend's DB role and
--   session-setting boundary before enabling production traffic.
-- * Review column-level write permissions for users. The current self policy
--   permits row updates and does not itself restrict security-sensitive fields.
-- * Review school_invitations.role_id against school_id and invitation role
--   type; this needs a role policy decision for reusable templates vs custom roles.
-- * Test all trigger paths, RLS policies, seed inserts, and application queries
--   against a disposable PostgreSQL database before applying to production.
