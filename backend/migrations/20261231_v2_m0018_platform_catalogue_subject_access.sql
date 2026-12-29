-- M0018: keep platform subject catalogue reads and writes behind
-- narrowly scoped SECURITY DEFINER functions, consistent with M0015.

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = 'app_internal'
      AND rolcanlogin = FALSE
      AND rolsuper = FALSE
      AND rolbypassrls = TRUE
  ) THEN
    RAISE EXCEPTION 'M0018 requires the restricted app_internal role.';
  END IF;

  IF pg_catalog.to_regclass('public.courses') IS NULL
     OR pg_catalog.to_regclass('public.subjects') IS NULL
     OR pg_catalog.to_regprocedure('app.has_platform_permission(text)') IS NULL THEN
    RAISE EXCEPTION 'M0018 prerequisites are missing.';
  END IF;
END;
$preflight$;

-- Grant app_internal only the columns required by these catalogue operations.
-- M0015 already grants courses(id, name, code, description).
GRANT SELECT (status) ON public.courses TO app_internal;
GRANT SELECT (id, course_id, name, code, status) ON public.subjects TO app_internal;
GRANT INSERT (course_id, name) ON public.subjects TO app_internal;

CREATE OR REPLACE FUNCTION app.list_platform_catalogue_subjects()
RETURNS TABLE (
  id UUID,
  course_id UUID,
  name TEXT,
  subject_code TEXT,
  course_name TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
BEGIN
  IF NOT app.has_platform_permission('platform.catalogue.view') THEN
    RAISE EXCEPTION 'Platform catalogue view permission required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT subject.id,
         subject.course_id,
         subject.name::TEXT,
         subject.code::TEXT,
         course.name::TEXT
  FROM public.subjects AS subject
  JOIN public.courses AS course ON course.id = subject.course_id
  WHERE subject.status = 'active'
    AND course.status = 'active'
  ORDER BY course.name, subject.name;
END;
$function$;

CREATE OR REPLACE FUNCTION app.create_platform_catalogue_subject(
  p_course_id UUID,
  p_name TEXT
)
RETURNS TABLE (
  id UUID,
  course_id UUID,
  name TEXT,
  subject_code TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
BEGIN
  IF NOT app.has_platform_permission('platform.catalogue.manage') THEN
    RAISE EXCEPTION 'Platform catalogue manage permission required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  INSERT INTO public.subjects AS created_subject (course_id, name)
  SELECT course.id, p_name
  FROM public.courses AS course
  WHERE course.id = p_course_id
    AND course.status = 'active'
  RETURNING created_subject.id,
            created_subject.course_id,
            created_subject.name::TEXT,
            created_subject.code::TEXT;
END;
$function$;

ALTER FUNCTION app.list_platform_catalogue_subjects() OWNER TO app_internal;
ALTER FUNCTION app.create_platform_catalogue_subject(UUID, TEXT) OWNER TO app_internal;

REVOKE ALL ON FUNCTION app.list_platform_catalogue_subjects()
  FROM PUBLIC, kidstech_app, app_api;
REVOKE ALL ON FUNCTION app.create_platform_catalogue_subject(UUID, TEXT)
  FROM PUBLIC, kidstech_app, app_api;

GRANT EXECUTE ON FUNCTION app.list_platform_catalogue_subjects()
  TO kidstech_platform;
GRANT EXECUTE ON FUNCTION app.create_platform_catalogue_subject(UUID, TEXT)
  TO kidstech_platform;
