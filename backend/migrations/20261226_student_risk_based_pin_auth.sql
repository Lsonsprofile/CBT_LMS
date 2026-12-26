-- Risk-based student PIN verification and trusted-device records.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS student_pin_hash TEXT;

CREATE TABLE IF NOT EXISTS public.student_login_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  challenge_hash CHAR(64) NOT NULL UNIQUE,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS student_login_challenges_lookup_idx
  ON public.student_login_challenges (school_id, user_id, expires_at)
  WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS public.student_trusted_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  user_agent_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS student_trusted_devices_user_idx
  ON public.student_trusted_devices (school_id, user_id, expires_at)
  WHERE revoked_at IS NULL;

ALTER TABLE public.student_login_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_trusted_devices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS student_login_challenges_school_isolation ON public.student_login_challenges;
CREATE POLICY student_login_challenges_school_isolation ON public.student_login_challenges
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS student_trusted_devices_school_isolation ON public.student_trusted_devices;
CREATE POLICY student_trusted_devices_school_isolation ON public.student_trusted_devices
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.student_login_challenges, public.student_trusted_devices
  TO kidstech_app;
