-- Remove unnecessary direct access to school user records.
-- Platform operations use restricted SECURITY DEFINER functions instead.

REVOKE SELECT ON TABLE public.users
FROM kidstech_platform;
