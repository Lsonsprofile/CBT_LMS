-- Preserve report-card class provenance and freeze published records.
ALTER TABLE public.report_cards
  ADD COLUMN IF NOT EXISTS class_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid='public.report_cards'::regclass
       AND conname='report_cards_class_school_fk'
  ) THEN
    ALTER TABLE public.report_cards
      ADD CONSTRAINT report_cards_class_school_fk
      FOREIGN KEY (class_id,school_id)
      REFERENCES public.classes(id,school_id) ON DELETE RESTRICT;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.prevent_published_report_card_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status='published' THEN
    RAISE EXCEPTION 'Published report cards are immutable.'
      USING ERRCODE='55000';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS report_cards_published_immutable_trg ON public.report_cards;
CREATE TRIGGER report_cards_published_immutable_trg
BEFORE UPDATE OR DELETE ON public.report_cards
FOR EACH ROW EXECUTE FUNCTION public.prevent_published_report_card_mutation();

CREATE OR REPLACE FUNCTION public.prevent_published_report_card_subject_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  target_id UUID;
BEGIN
  IF (TG_OP <> 'INSERT' AND EXISTS (SELECT 1 FROM public.report_cards WHERE id=OLD.report_card_id AND status='published'))
     OR (TG_OP <> 'DELETE' AND EXISTS (SELECT 1 FROM public.report_cards WHERE id=NEW.report_card_id AND status='published')) THEN
    RAISE EXCEPTION 'Subjects on a published report card are immutable.'
      USING ERRCODE='55000';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS report_card_subjects_published_immutable_trg ON public.report_card_subjects;
CREATE TRIGGER report_card_subjects_published_immutable_trg
BEFORE INSERT OR UPDATE OR DELETE ON public.report_card_subjects
FOR EACH ROW EXECUTE FUNCTION public.prevent_published_report_card_subject_mutation();
