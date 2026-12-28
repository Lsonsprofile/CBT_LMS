-- KidsTech Global Production Model v2
-- Stage 3/10: school lifecycle, academic years and unified invitations.
-- Existing schools and legacy student/teacher invitation tables are retained.
-- No school, class, account or invitation records are deleted or rewritten.

CREATE TABLE IF NOT EXISTS public.academic_years (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT academic_years_date_order CHECK (end_date >= start_date),
  CONSTRAINT academic_years_school_name_unique UNIQUE (school_id, name),
  CONSTRAINT academic_years_id_school_unique UNIQUE (id, school_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS academic_years_one_current_per_school
  ON public.academic_years (school_id)
  WHERE is_current = TRUE;

CREATE INDEX IF NOT EXISTS academic_years_school_dates_idx
  ON public.academic_years (school_id, start_date, end_date);

CREATE TABLE IF NOT EXISTS public.school_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID REFERENCES public.schools(id) ON DELETE CASCADE,
  email CITEXT NOT NULL,
  role_id UUID NOT NULL REFERENCES public.roles(id) ON DELETE RESTRICT,
  token_hash CHAR(64) NOT NULL UNIQUE,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'expired', 'revoked')),
  invited_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT school_invitations_acceptance_consistency CHECK (
    (status = 'accepted' AND accepted_at IS NOT NULL)
    OR (status <> 'accepted')
  )
);

-- A pending invitation is unique for the same email, role and school.
-- Separate partial indexes handle global (NULL school) invitations.
CREATE UNIQUE INDEX IF NOT EXISTS school_invitations_pending_school_unique
  ON public.school_invitations (school_id, email, role_id)
  WHERE status = 'pending' AND school_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS school_invitations_pending_global_unique
  ON public.school_invitations (email, role_id)
  WHERE status = 'pending' AND school_id IS NULL;

CREATE INDEX IF NOT EXISTS school_invitations_expiry_idx
  ON public.school_invitations (expires_at)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS school_invitations_invited_by_idx
  ON public.school_invitations (invited_by)
  WHERE invited_by IS NOT NULL;

COMMENT ON TABLE public.academic_years IS
  'School-owned academic periods. Legacy classes are linked in the academic delivery stage after year assignment is defined.';

COMMENT ON TABLE public.school_invitations IS
  'Unified school and platform invitation records. Legacy student_invitations and teacher_invitations remain available during transition.';
