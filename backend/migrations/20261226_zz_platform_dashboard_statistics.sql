-- Provide the aggregate data required by the Platform Admin dashboard.
CREATE OR REPLACE FUNCTION public.get_platform_dashboard_statistics()
RETURNS TABLE (
  total_schools INTEGER,
  active_schools INTEGER,
  total_students INTEGER,
  total_teachers INTEGER
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
  SELECT
    (SELECT COUNT(*)::INTEGER FROM public.schools),
    (SELECT COUNT(*)::INTEGER FROM public.schools WHERE status = 'active'),
    (SELECT COUNT(*)::INTEGER FROM public.users WHERE role = 'student'),
    (SELECT COUNT(*)::INTEGER FROM public.users WHERE role = 'teacher')
$function$;

REVOKE ALL ON FUNCTION public.get_platform_dashboard_statistics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_platform_dashboard_statistics() TO kidstech_app;
