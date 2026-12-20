-- Expose aggregate platform counts without granting the platform login
-- direct access to school-scoped user records protected by row-level security.
CREATE OR REPLACE FUNCTION get_platform_dashboard_statistics()
RETURNS TABLE (
  total_schools INTEGER,
  active_schools INTEGER,
  total_students INTEGER,
  total_teachers INTEGER,
  pending_school_admin_applications INTEGER
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    (SELECT COUNT(*)::INTEGER FROM schools),
    (SELECT COUNT(*)::INTEGER FROM schools WHERE status = 'active'),
    (SELECT COUNT(*)::INTEGER FROM users WHERE role = 'student'),
    (SELECT COUNT(*)::INTEGER FROM users WHERE role = 'teacher'),
    (SELECT COUNT(*)::INTEGER FROM users
      WHERE role = 'school_admin' AND status = 'pending_approval');
$$;

ALTER FUNCTION get_platform_dashboard_statistics() OWNER TO postgres;
REVOKE ALL ON FUNCTION get_platform_dashboard_statistics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_platform_dashboard_statistics() TO kidstech_platform;
