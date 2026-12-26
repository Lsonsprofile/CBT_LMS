-- Teacher invitations are independent of school assignment.
ALTER TABLE public.users ALTER COLUMN school_id DROP NOT NULL;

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
    ON DELETE SET NULL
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
