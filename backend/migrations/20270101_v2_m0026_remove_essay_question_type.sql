-- The platform supports auto-marked objective and short-answer questions only.
DO $$
DECLARE constraint_row RECORD;
BEGIN
  FOR constraint_row IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.questions'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%question_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.questions DROP CONSTRAINT %I', constraint_row.conname);
  END LOOP;
END
$$;

ALTER TABLE public.questions
  ADD CONSTRAINT questions_question_type_supported_check
  CHECK (question_type IN ('multiple_choice', 'multiple_select', 'true_false', 'short_answer'));
