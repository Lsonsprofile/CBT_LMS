-- Guarded repair for the two M0006 composite unique indexes missing
-- from the isolated KidsTech v2 test database.
--
-- REVIEW ONLY: this script changes schema by creating two indexes.
-- Do not run against production or any database other than kidstech_v2_test
-- on 127.0.0.1:5433.
--
-- Run only after explicit approval:
-- psql -h 127.0.0.1 -p 5433 -U postgres -d kidstech_v2_test -v ON_ERROR_STOP=1 -f .\\scripts\\repair-m0006-composite-indexes.sql

\\set ON_ERROR_STOP on
BEGIN;

DO $preflight$
DECLARE
  duplicate_count BIGINT;
  existing_index RECORD;
BEGIN
  IF current_database() <> 'kidstech_v2_test'
     OR inet_server_port() <> 5433
     OR inet_server_addr() <> '127.0.0.1'::inet
     OR NOT EXISTS (
       SELECT 1 FROM pg_roles
        WHERE rolname = current_user AND rolsuper = TRUE
     ) THEN
    RAISE EXCEPTION
      'SAFETY STOP: this repair is restricted to a PostgreSQL superuser on 127.0.0.1:5433/kidstech_v2_test.';
  END IF;

  IF to_regclass('public.courses') IS NULL
     OR to_regclass('public.subjects') IS NULL THEN
    RAISE EXCEPTION 'SAFETY STOP: courses or subjects table is missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='courses' AND column_name='id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='courses' AND column_name='school_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='subjects' AND column_name='id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='subjects' AND column_name='school_id'
  ) THEN
    RAISE EXCEPTION 'SAFETY STOP: required composite-index columns are missing.';
  END IF;

  SELECT count(*) INTO duplicate_count
    FROM (
      SELECT id, school_id
        FROM public.courses
       GROUP BY id, school_id
      HAVING count(*) > 1
    ) AS duplicates;
  IF duplicate_count <> 0 THEN
    RAISE EXCEPTION 'SAFETY STOP: courses contains duplicate (id, school_id) keys.';
  END IF;

  SELECT count(*) INTO duplicate_count
    FROM (
      SELECT id, school_id
        FROM public.subjects
       GROUP BY id, school_id
      HAVING count(*) > 1
    ) AS duplicates;
  IF duplicate_count <> 0 THEN
    RAISE EXCEPTION 'SAFETY STOP: subjects contains duplicate (id, school_id) keys.';
  END IF;

  SELECT i.indisunique, i.indisvalid, pg_get_indexdef(i.indexrelid) AS definition
    INTO existing_index
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_index i ON i.indexrelid = c.oid
   WHERE n.nspname='public' AND c.relname='courses_id_school_unique';

  IF FOUND AND (
    existing_index.indisunique IS NOT TRUE
    OR existing_index.indisvalid IS NOT TRUE
    OR existing_index.definition NOT ILIKE '%USING btree (id, school_id)%'
  ) THEN
    RAISE EXCEPTION 'SAFETY STOP: courses_id_school_unique exists but is not the expected valid unique index.';
  END IF;

  SELECT i.indisunique, i.indisvalid, pg_get_indexdef(i.indexrelid) AS definition
    INTO existing_index
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_index i ON i.indexrelid = c.oid
   WHERE n.nspname='public' AND c.relname='subjects_id_school_unique';

  IF FOUND AND (
    existing_index.indisunique IS NOT TRUE
    OR existing_index.indisvalid IS NOT TRUE
    OR existing_index.definition NOT ILIKE '%USING btree (id, school_id)%'
  ) THEN
    RAISE EXCEPTION 'SAFETY STOP: subjects_id_school_unique exists but is not the expected valid unique index.';
  END IF;
END;
$preflight$;

CREATE UNIQUE INDEX IF NOT EXISTS courses_id_school_unique
  ON public.courses (id, school_id);

CREATE UNIQUE INDEX IF NOT EXISTS subjects_id_school_unique
  ON public.subjects (id, school_id);

DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class c ON c.oid=i.indexrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='public'
       AND c.relname='courses_id_school_unique'
       AND i.indisunique AND i.indisvalid
       AND pg_get_indexdef(i.indexrelid) ILIKE '%USING btree (id, school_id)%'
  ) OR NOT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class c ON c.oid=i.indexrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='public'
       AND c.relname='subjects_id_school_unique'
       AND i.indisunique AND i.indisvalid
       AND pg_get_indexdef(i.indexrelid) ILIKE '%USING btree (id, school_id)%'
  ) THEN
    RAISE EXCEPTION 'Verification failed: both M0006 indexes are not valid.';
  END IF;
END;
$verify$;

COMMIT;
