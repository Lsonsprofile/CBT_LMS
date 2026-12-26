-- Teacher invitations are independent of school assignment.
ALTER TABLE public.users ALTER COLUMN school_id DROP NOT NULL;
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_non_teacher_requires_school;
ALTER TABLE public.users ADD CONSTRAINT users_non_teacher_requires_school
  CHECK (role = 'teacher' OR school_id IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS users_teacher_email_global_unique
  ON public.users (LOWER(email))
  WHERE role = 'teacher' AND email IS NOT NULL;

DROP POLICY IF EXISTS users_unassigned_teacher_access ON public.users;
CREATE POLICY users_unassigned_teacher_access ON public.users
  FOR ALL
  USING (school_id IS NULL AND role = 'teacher')
  WITH CHECK (school_id IS NULL AND role = 'teacher');

CREATE TABLE IF NOT EXISTS public.teacher_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(254) NOT NULL,
  first_name VARCHAR(80) NOT NULL,
  last_name VARCHAR(80) NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS teacher_invitations_email_idx
  ON public.teacher_invitations (LOWER(email), created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS teacher_invitations_one_open_per_email
  ON public.teacher_invitations (LOWER(email))
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.classes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (school_id, name),
  UNIQUE (id, school_id)
);

CREATE TABLE IF NOT EXISTS public.teacher_assignments (
  teacher_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  school_id UUID REFERENCES public.schools(id) ON DELETE SET NULL,
  is_class_teacher BOOLEAN NOT NULL DEFAULT FALSE,
  class_id UUID,
  assigned_by UUID NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT teacher_assignment_class_requires_school
    CHECK ((class_id IS NULL AND NOT is_class_teacher) OR (class_id IS NOT NULL AND is_class_teacher AND school_id IS NOT NULL)),
  CONSTRAINT teacher_assignment_class_same_school
    FOREIGN KEY (class_id, school_id) REFERENCES public.classes(id, school_id)
    ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.teacher_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS teacher_sessions_teacher_idx
  ON public.teacher_sessions (teacher_id) WHERE revoked_at IS NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.teacher_invitations,
  public.classes, public.teacher_assignments, public.teacher_sessions TO kidstech_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO kidstech_app;


-- Platform-only teacher directory and assignment operations bypass tenant RLS
-- while exposing only the fields needed by the Platform Admin console.
CREATE OR REPLACE FUNCTION public.platform_list_teachers()
RETURNS TABLE (
  id UUID, first_name TEXT, last_name TEXT, email TEXT,
  school_id UUID, school_name TEXT, is_class_teacher BOOLEAN,
  class_id UUID, class_name TEXT, created_at TIMESTAMPTZ
)
LANGUAGE SQL SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
  SELECT u.id, u.first_name::TEXT, u.last_name::TEXT, u.email::TEXT,
         u.school_id, s.name::TEXT, COALESCE(a.is_class_teacher, FALSE),
         a.class_id, c.name::TEXT, u.created_at
  FROM public.users u
  LEFT JOIN public.schools s ON s.id = u.school_id
  LEFT JOIN public.teacher_assignments a ON a.teacher_id = u.id
  LEFT JOIN public.classes c ON c.id = a.class_id
  WHERE u.role = 'teacher'
  ORDER BY u.created_at DESC
$function$;

CREATE OR REPLACE FUNCTION public.platform_assign_teacher(
  p_teacher_id UUID, p_school_id UUID, p_class_id UUID,
  p_is_class_teacher BOOLEAN, p_admin_id UUID
)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_teacher_id AND role = 'teacher') THEN
    RAISE EXCEPTION 'Teacher account not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_school_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.schools WHERE id = p_school_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Select an active school' USING ERRCODE = '23514';
  END IF;
  IF p_is_class_teacher AND (
    p_school_id IS NULL OR p_class_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.classes
      WHERE id = p_class_id AND school_id = p_school_id
    )
  ) THEN
    RAISE EXCEPTION 'Select a class belonging to the assigned school' USING ERRCODE = '23514';
  END IF;
  IF NOT p_is_class_teacher AND p_class_id IS NOT NULL THEN
    RAISE EXCEPTION 'A class can only be assigned to a Class Teacher' USING ERRCODE = '23514';
  END IF;

  UPDATE public.users SET school_id = p_school_id, updated_at = NOW()
  WHERE id = p_teacher_id AND role = 'teacher';

  INSERT INTO public.teacher_assignments
    (teacher_id, school_id, is_class_teacher, class_id, assigned_by, assigned_at, updated_at)
  VALUES
    (p_teacher_id, p_school_id, p_is_class_teacher, p_class_id, p_admin_id, NOW(), NOW())
  ON CONFLICT (teacher_id) DO UPDATE
    SET school_id = EXCLUDED.school_id,
        is_class_teacher = EXCLUDED.is_class_teacher,
        class_id = EXCLUDED.class_id,
        assigned_by = EXCLUDED.assigned_by,
        assigned_at = NOW(),
        updated_at = NOW();
END
$function$;

CREATE OR REPLACE FUNCTION public.find_teacher_login_account(p_email TEXT)
RETURNS TABLE (
  id UUID, first_name TEXT, last_name TEXT, email TEXT,
  google_sub TEXT, school_id UUID, username TEXT, status TEXT
)
LANGUAGE SQL SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
  SELECT id, first_name::TEXT, last_name::TEXT, email::TEXT,
         google_sub::TEXT, school_id, username::TEXT, status::TEXT
  FROM public.users
  WHERE role = 'teacher' AND LOWER(email) = LOWER(BTRIM(p_email))
  LIMIT 1
$function$;

CREATE OR REPLACE FUNCTION public.find_teacher_session(p_token_hash TEXT)
RETURNS TABLE (
  session_id UUID, teacher_id UUID, first_name TEXT, last_name TEXT,
  email TEXT, school_id UUID, is_class_teacher BOOLEAN, class_id UUID
)
LANGUAGE SQL SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
  SELECT ts.id, u.id, u.first_name::TEXT, u.last_name::TEXT,
         u.email::TEXT, u.school_id, COALESCE(ta.is_class_teacher, FALSE),
         ta.class_id
  FROM public.teacher_sessions ts
  JOIN public.users u ON u.id = ts.teacher_id AND u.role = 'teacher'
  LEFT JOIN public.teacher_assignments ta ON ta.teacher_id = u.id
  WHERE ts.token_hash = p_token_hash AND ts.revoked_at IS NULL
    AND ts.expires_at > NOW() AND u.status = 'active'
  LIMIT 1
$function$;

REVOKE ALL ON FUNCTION public.platform_list_teachers() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.platform_assign_teacher(UUID, UUID, UUID, BOOLEAN, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.find_teacher_login_account(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.find_teacher_session(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.platform_list_teachers() TO kidstech_app;
GRANT EXECUTE ON FUNCTION public.platform_assign_teacher(UUID, UUID, UUID, BOOLEAN, UUID) TO kidstech_app;
GRANT EXECUTE ON FUNCTION public.find_teacher_login_account(TEXT) TO kidstech_app;
GRANT EXECUTE ON FUNCTION public.find_teacher_session(TEXT) TO kidstech_app;

-- Keep assignment mutations behind the SECURITY DEFINER platform function.
REVOKE ALL ON public.teacher_assignments FROM kidstech_app;
REVOKE UPDATE, DELETE ON public.classes FROM kidstech_app;
REVOKE SELECT, DELETE ON public.teacher_sessions FROM kidstech_app;

GRANT SELECT (id, token_hash, revoked_at, expires_at)
  ON public.teacher_sessions TO kidstech_app;
