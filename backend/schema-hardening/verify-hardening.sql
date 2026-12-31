-- Structural smoke checks after applying the hardening patch.
DO $$
DECLARE
  missing_triggers text[];
BEGIN
  SELECT array_agg(required.name ORDER BY required.name)
    INTO missing_triggers
    FROM (VALUES
      ('trg_exam_attempt_policy'),
      ('trg_question_type_integrity'),
      ('trg_check_assignment_grade_score'),
      ('trg_check_student_answer_marks'),
      ('trg_manage_submission_revision'),
      ('trg_membership_role_scope'),
      ('trg_guard_published_report_card'),
      ('trg_guard_published_report_card_subject')
    ) AS required(name)
   WHERE NOT EXISTS (
     SELECT 1
       FROM pg_trigger t
      WHERE t.tgname = required.name
        AND NOT t.tgisinternal
   );

  IF missing_triggers IS NOT NULL THEN
    RAISE EXCEPTION 'Missing hardening triggers: %', missing_triggers;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_report_cards_totals'
       AND conrelid = 'public.report_cards'::regclass
  ) THEN
    RAISE EXCEPTION 'Missing report-card totals constraint';
  END IF;

  IF to_regprocedure('app.enforce_exam_attempt_policy()') IS NULL
     OR to_regprocedure('app.check_assignment_grade_score()') IS NULL
     OR to_regprocedure('app.check_student_answer_marks()') IS NULL
     OR to_regprocedure('app.manage_submission_revision()') IS NULL
     OR to_regprocedure('app.check_membership_role_scope()') IS NULL
     OR to_regprocedure('app.guard_published_report_card()') IS NULL
     OR to_regprocedure('app.guard_published_report_card_subject()') IS NULL THEN
    RAISE EXCEPTION 'One or more hardening trigger functions are missing';
  END IF;
END
$$;
