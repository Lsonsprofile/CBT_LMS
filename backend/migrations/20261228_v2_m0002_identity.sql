-- KidsTech Global Production Model v2
-- Stage 2/10: canonical identity structures.
-- Additive compatibility migration:
--   * preserves the existing users table and credential columns;
--   * preserves all three legacy session tables;
--   * copies school-user and teacher sessions into auth_sessions only where a
--     matching canonical membership exists;
--   * does not auto-merge platform_admins with users by email.
--
-- Roles are created here because school_memberships.role_id requires them.
-- Stage 4 adds the permission catalogue and role grants.

CREATE TABLE IF NOT EXISTS public.roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID REFERENCES public.schools(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('platform', 'school')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT roles_scope_school_consistency CHECK (
    (scope = 'platform' AND school_id IS NULL)
    OR (scope = 'school' AND school_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS roles_platform_key_unique
  ON public.roles (key) WHERE school_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS roles_school_key_unique
  ON public.roles (school_id, key) WHERE school_id IS NOT NULL;

INSERT INTO public.roles (key, name, scope)
VALUES
  ('student', 'Student', 'platform'),
  ('teacher', 'Teacher', 'platform'),
  ('school_admin', 'School Admin', 'platform'),
  ('platform_admin', 'Platform Admin', 'platform')
ON CONFLICT (key) WHERE school_id IS NULL DO NOTHING;

CREATE TABLE IF NOT EXISTS public.user_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  phone TEXT,
  avatar_url TEXT,
  locale TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Preserve profile phone data without replacing the existing legacy column.
INSERT INTO public.user_profiles (user_id, phone)
SELECT u.id, u.phone_number
  FROM public.users u
ON CONFLICT (user_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.school_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  school_id UUID REFERENCES public.schools(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES public.roles(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'pending', 'suspended', 'revoked')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT school_memberships_school_user_unique UNIQUE (school_id, user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS school_memberships_unassigned_role_unique
  ON public.school_memberships (user_id, role_id)
  WHERE school_id IS NULL;

-- One membership per existing account in its current role and school context.
-- An unassigned teacher remains unassigned; no school is fabricated.
INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
SELECT u.id, u.school_id, r.id,
       CASE WHEN u.status = 'active' THEN 'active' ELSE 'suspended' END
  FROM public.users u
  JOIN public.roles r ON r.key = u.role
 WHERE u.role IN ('student', 'teacher', 'school_admin')
ON CONFLICT (school_id, user_id) DO NOTHING;

CREATE UNIQUE INDEX IF NOT EXISTS school_memberships_id_user_unique
  ON public.school_memberships (id, user_id);

CREATE UNIQUE INDEX IF NOT EXISTS school_memberships_user_school_unique
  ON public.school_memberships (user_id, school_id);

CREATE TABLE IF NOT EXISTS public.auth_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  membership_id UUID NOT NULL REFERENCES public.school_memberships(id) ON DELETE RESTRICT,
  refresh_token_hash CHAR(64) NOT NULL UNIQUE,
  user_agent TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT auth_sessions_membership_user_consistency
    FOREIGN KEY (membership_id, user_id)
    REFERENCES public.school_memberships (id, user_id)
    DEFERRABLE INITIALLY IMMEDIATE
);

-- Required composite target for session ownership validation.
CREATE INDEX IF NOT EXISTS auth_sessions_user_idx
  ON public.auth_sessions (user_id, expires_at DESC);

CREATE INDEX IF NOT EXISTS auth_sessions_membership_idx
  ON public.auth_sessions (membership_id)
  WHERE revoked_at IS NULL;

-- Migrate existing school-user sessions, retaining token hashes, expiry,
-- revocation and last-use timestamps. Legacy rows remain untouched.
INSERT INTO public.auth_sessions (
  user_id, membership_id, refresh_token_hash,
  expires_at, revoked_at, last_used_at, created_at
)
SELECT s.user_id, m.id, s.token_hash,
       s.expires_at, s.revoked_at, s.last_used_at, s.created_at
  FROM public.school_user_sessions s
  JOIN public.school_memberships m
    ON m.user_id = s.user_id
   AND m.school_id IS NOT DISTINCT FROM s.school_id
 WHERE NOT EXISTS (
   SELECT 1 FROM public.auth_sessions a
    WHERE a.refresh_token_hash = s.token_hash
 )
ON CONFLICT (refresh_token_hash) DO NOTHING;

-- Migrate teacher sessions where the teacher has a matching unassigned
-- or school membership. Do not infer or invent a school assignment.
INSERT INTO public.auth_sessions (
  user_id, membership_id, refresh_token_hash,
  expires_at, revoked_at, last_used_at, created_at
)
SELECT s.teacher_id, m.id, s.token_hash,
       s.expires_at, s.revoked_at, s.last_used_at, s.created_at
  FROM public.teacher_sessions s
  JOIN public.users u
    ON u.id = s.teacher_id
  JOIN public.school_memberships m
    ON m.user_id = s.teacher_id
   AND m.school_id IS NOT DISTINCT FROM u.school_id
 WHERE NOT EXISTS (
   SELECT 1 FROM public.auth_sessions a
    WHERE a.refresh_token_hash = s.token_hash
 )
ON CONFLICT (refresh_token_hash) DO NOTHING;

-- Platform-admin identities and sessions are intentionally not copied here.
-- Their separate credential store has no verified canonical users mapping.
-- They remain intact for a later explicit identity-bridge stage.
