-- Term-aware exam metadata and persisted WAEC grading/report-card fields.
ALTER TABLE public.examinations
  ADD COLUMN IF NOT EXISTS academic_year_id UUID,
  ADD COLUMN IF NOT EXISTS term VARCHAR(40),
  ADD COLUMN IF NOT EXISTS pass_mark NUMERIC(5,2) NOT NULL DEFAULT 40
    CHECK (pass_mark BETWEEN 0 AND 100);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.examinations'::regclass
       AND conname = 'examinations_academic_year_school_fk'
  ) THEN
    ALTER TABLE public.examinations
      ADD CONSTRAINT examinations_academic_year_school_fk
      FOREIGN KEY (academic_year_id, school_id)
      REFERENCES public.academic_years (id, school_id) ON DELETE RESTRICT;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS examinations_school_year_term_idx
  ON public.examinations (school_id, academic_year_id, term, class_id, subject_id);

ALTER TABLE public.report_cards
  ADD COLUMN IF NOT EXISTS maximum_score NUMERIC(12,2) NOT NULL DEFAULT 0
    CHECK (maximum_score >= 0),
  ADD COLUMN IF NOT EXISTS overall_grade VARCHAR(2),
  ADD COLUMN IF NOT EXISTS overall_passed BOOLEAN;

ALTER TABLE public.report_card_subjects
  ADD COLUMN IF NOT EXISTS percentage NUMERIC(5,2) NOT NULL DEFAULT 0
    CHECK (percentage BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS passed BOOLEAN,
  ADD COLUMN IF NOT EXISTS remark VARCHAR(40) NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS public.grade_bands (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  grade VARCHAR(2) NOT NULL UNIQUE,
  minimum_percentage NUMERIC(5,2) NOT NULL,
  maximum_percentage NUMERIC(5,2) NOT NULL,
  remark VARCHAR(40) NOT NULL,
  is_pass BOOLEAN NOT NULL,
  sort_order SMALLINT NOT NULL UNIQUE,
  CONSTRAINT grade_bands_percentage_range CHECK (
    minimum_percentage >= 0 AND maximum_percentage <= 100
    AND maximum_percentage >= minimum_percentage
  )
);

INSERT INTO public.grade_bands
  (grade, minimum_percentage, maximum_percentage, remark, is_pass, sort_order)
VALUES
  ('A1',75,100,'Excellent',TRUE,1),
  ('B2',70,74.99,'Very Good',TRUE,2),
  ('B3',65,69.99,'Good',TRUE,3),
  ('C4',60,64.99,'Credit',TRUE,4),
  ('C5',55,59.99,'Credit',TRUE,5),
  ('C6',50,54.99,'Credit',TRUE,6),
  ('D7',45,49.99,'Pass',TRUE,7),
  ('E8',40,44.99,'Pass',TRUE,8),
  ('F9',0,39.99,'Fail',FALSE,9)
ON CONFLICT (grade) DO UPDATE SET
  minimum_percentage = EXCLUDED.minimum_percentage,
  maximum_percentage = EXCLUDED.maximum_percentage,
  remark = EXCLUDED.remark,
  is_pass = EXCLUDED.is_pass,
  sort_order = EXCLUDED.sort_order;
