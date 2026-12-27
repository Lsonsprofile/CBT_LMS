-- Keep RLS bypass confined to these narrowly scoped Super Admin functions.
-- The application role must never receive BYPASSRLS.
ALTER FUNCTION public.platform_list_access_control_users(TEXT, UUID) OWNER TO postgres;
ALTER FUNCTION public.platform_set_access_control_permissions(UUID, TEXT, JSONB, UUID) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.platform_list_access_control_users(TEXT, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.platform_set_access_control_permissions(UUID, TEXT, JSONB, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.platform_list_access_control_users(TEXT, UUID) TO kidstech_app;
GRANT EXECUTE ON FUNCTION public.platform_set_access_control_permissions(UUID, TEXT, JSONB, UUID) TO kidstech_app;
