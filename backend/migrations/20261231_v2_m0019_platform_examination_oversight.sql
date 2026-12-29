-- M0019: expose aggregate-only CBT oversight to authorized Platform Admins.
DO $preflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='app_internal') THEN
    RAISE EXCEPTION 'M0019 requires app_internal.';
  END IF;
  IF pg_catalog.to_regclass('public.schools') IS NULL
     OR pg_catalog.to_regclass('public.examinations') IS NULL
     OR pg_catalog.to_regclass('public.exam_attempts') IS NULL
     OR pg_catalog.to_regprocedure('app.has_platform_permission(text)') IS NULL THEN
    RAISE EXCEPTION 'M0019 prerequisites are missing.';
  END IF;
END;
$preflight$;

GRANT SELECT (id,name,status) ON public.schools TO app_internal;
GRANT SELECT (id,school_id,status) ON public.examinations TO app_internal;
GRANT SELECT (id,school_id,examination_id,status) ON public.exam_attempts TO app_internal;

CREATE OR REPLACE FUNCTION app.get_platform_examination_overview()
RETURNS TABLE (
  school_id UUID,
  school_name TEXT,
  examination_count BIGINT,
  active_examinations BIGINT,
  attempt_count BIGINT,
  submitted_attempts BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path=pg_catalog,public,app
SET row_security=off
AS $function$
BEGIN
  IF NOT app.has_platform_permission('platform.school_oversight.view') THEN
    RAISE EXCEPTION 'Platform examination oversight permission required.'
      USING ERRCODE='42501';
  END IF;

  RETURN QUERY
  SELECT school.id,school.name::TEXT,
    COUNT(DISTINCT examination.id),
    COUNT(DISTINCT examination.id) FILTER(WHERE examination.status IN ('published','in_progress')),
    COUNT(DISTINCT attempt.id),
    COUNT(DISTINCT attempt.id) FILTER(WHERE attempt.status IN ('submitted','auto_submitted','graded'))
  FROM public.schools school
  LEFT JOIN public.examinations examination ON examination.school_id=school.id
  LEFT JOIN public.exam_attempts attempt
    ON attempt.examination_id=examination.id AND attempt.school_id=school.id
  WHERE school.status='active'
  GROUP BY school.id,school.name
  ORDER BY school.name;
END;
$function$;

ALTER FUNCTION app.get_platform_examination_overview() OWNER TO app_internal;
REVOKE ALL ON FUNCTION app.get_platform_examination_overview()
  FROM PUBLIC,kidstech_app,app_api;
GRANT EXECUTE ON FUNCTION app.get_platform_examination_overview() TO kidstech_platform;
