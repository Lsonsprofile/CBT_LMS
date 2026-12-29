-- KidsTech Global Production Model v2
-- Stage 8/10: results, communication and operational records.
-- Tables are created additively. RLS policies are deliberately deferred to
-- Stage 10 so the complete authenticated context is installed first.

CREATE TABLE IF NOT EXISTS public.result_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  student_id UUID NOT NULL,
  examination_id UUID,
  assignment_id UUID,
  result_type VARCHAR(20) NOT NULL
    CHECK (result_type IN ('examination', 'assignment', 'continuous_assessment', 'other')),
  title VARCHAR(200) NOT NULL,
  score NUMERIC(10,2) NOT NULL CHECK (score >= 0),
  maximum_score NUMERIC(10,2) NOT NULL CHECK (maximum_score > 0),
  grade VARCHAR(20),
  remarks TEXT NOT NULL DEFAULT '',
  recorded_by UUID NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, school_id),
  FOREIGN KEY (student_id, school_id)
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (examination_id, school_id)
    REFERENCES public.examinations (id, school_id) ON DELETE RESTRICT,
  FOREIGN KEY (assignment_id, school_id)
    REFERENCES public.assignments (id, school_id) ON DELETE RESTRICT,
  FOREIGN KEY (recorded_by, school_id)
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE RESTRICT,
  CHECK (score <= maximum_score),
  CHECK (
    (result_type = 'examination' AND examination_id IS NOT NULL AND assignment_id IS NULL)
    OR (result_type = 'assignment' AND assignment_id IS NOT NULL AND examination_id IS NULL)
    OR (result_type IN ('continuous_assessment', 'other')
        AND examination_id IS NULL AND assignment_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS result_records_school_student_recorded_idx
  ON public.result_records (school_id, student_id, recorded_at DESC);

CREATE INDEX IF NOT EXISTS result_records_school_exam_idx
  ON public.result_records (school_id, examination_id)
  WHERE examination_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.report_cards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  student_id UUID NOT NULL,
  academic_year_id UUID NOT NULL,
  term VARCHAR(40) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published', 'withdrawn')),
  total_score NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total_score >= 0),
  average_score NUMERIC(8,2) NOT NULL DEFAULT 0
    CHECK (average_score BETWEEN 0 AND 100),
  class_position INTEGER CHECK (class_position IS NULL OR class_position > 0),
  teacher_comment TEXT NOT NULL DEFAULT '',
  principal_comment TEXT NOT NULL DEFAULT '',
  prepared_by UUID NOT NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, school_id),
  UNIQUE (school_id, student_id, academic_year_id, term),
  FOREIGN KEY (student_id, school_id)
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (academic_year_id, school_id)
    REFERENCES public.academic_years (id, school_id) ON DELETE RESTRICT,
  FOREIGN KEY (prepared_by, school_id)
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.report_card_subjects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  report_card_id UUID NOT NULL,
  subject_id UUID NOT NULL,
  ca_score NUMERIC(8,2) NOT NULL DEFAULT 0 CHECK (ca_score >= 0),
  exam_score NUMERIC(8,2) NOT NULL DEFAULT 0 CHECK (exam_score >= 0),
  maximum_score NUMERIC(8,2) NOT NULL DEFAULT 100 CHECK (maximum_score > 0),
  total_score NUMERIC(8,2) NOT NULL DEFAULT 0 CHECK (total_score >= 0),
  grade VARCHAR(20),
  teacher_comment TEXT NOT NULL DEFAULT '',
  UNIQUE (report_card_id, subject_id),
  FOREIGN KEY (report_card_id, school_id)
    REFERENCES public.report_cards (id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (subject_id, school_id)
    REFERENCES public.subjects (id, school_id) ON DELETE RESTRICT,
  CHECK (ca_score + exam_score <= maximum_score),
  CHECK (total_score = ca_score + exam_score)
);

CREATE TABLE IF NOT EXISTS public.conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  conversation_type VARCHAR(12) NOT NULL DEFAULT 'direct'
    CHECK (conversation_type IN ('direct', 'group')),
  title VARCHAR(160),
  created_by_type VARCHAR(20) NOT NULL
    CHECK (created_by_type IN ('student', 'teacher', 'school_admin', 'platform_admin')),
  created_by_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, school_id),
  CHECK ((conversation_type = 'direct' AND title IS NULL) OR conversation_type = 'group')
);

CREATE TABLE IF NOT EXISTS public.conversation_participants (
  conversation_id UUID NOT NULL,
  school_id UUID NOT NULL,
  participant_type VARCHAR(20) NOT NULL
    CHECK (participant_type IN ('student', 'teacher', 'school_admin', 'platform_admin')),
  participant_id UUID NOT NULL,
  school_user_id UUID,
  platform_admin_id UUID,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_read_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  starred_at TIMESTAMPTZ,
  PRIMARY KEY (conversation_id, participant_type, participant_id),
  UNIQUE (conversation_id, school_id, participant_type, participant_id),
  FOREIGN KEY (conversation_id, school_id)
    REFERENCES public.conversations (id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (school_user_id, school_id)
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE CASCADE,
  CHECK (
    (participant_type = 'platform_admin'
      AND platform_admin_id = participant_id AND school_user_id IS NULL)
    OR (participant_type <> 'platform_admin'
      AND school_user_id = participant_id AND platform_admin_id IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL,
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  sender_type VARCHAR(20) NOT NULL
    CHECK (sender_type IN ('student', 'teacher', 'school_admin', 'platform_admin')),
  sender_id UUID NOT NULL,
  body TEXT NOT NULL
    CHECK (length(body) BETWEEN 1 AND 10000 AND length(btrim(body)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  edited_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  FOREIGN KEY (conversation_id, school_id)
    REFERENCES public.conversations (id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id, school_id, sender_type, sender_id)
    REFERENCES public.conversation_participants
      (conversation_id, school_id, participant_type, participant_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS conversations_school_updated_idx
  ON public.conversations (school_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS conversation_participants_inbox_idx
  ON public.conversation_participants
    (school_id, participant_type, participant_id, conversation_id);
CREATE INDEX IF NOT EXISTS messages_conversation_created_idx
  ON public.messages (school_id, conversation_id, created_at DESC, id DESC);

-- The pre-v2 messaging table referenced users(id, school_id), which
-- prevents a canonical user from participating in more than one school.
-- Scope school participants through school_memberships instead.
ALTER TABLE public.conversation_participants
  DROP CONSTRAINT IF EXISTS conversation_participants_school_user_id_school_id_fkey;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.conversation_participants'::regclass
       AND conname = 'conversation_participants_school_membership_fk'
  ) THEN
    ALTER TABLE public.conversation_participants
      ADD CONSTRAINT conversation_participants_school_membership_fk
      FOREIGN KEY (school_user_id, school_id)
      REFERENCES public.school_memberships (user_id, school_id)
      ON DELETE CASCADE;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  notification_type VARCHAR(60) NOT NULL,
  title VARCHAR(180) NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (user_id, school_id)
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS notifications_user_inbox_idx
  ON public.notifications (school_id, user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID REFERENCES public.schools(id) ON DELETE RESTRICT,
  actor_user_id UUID,
  actor_type VARCHAR(24) NOT NULL,
  action VARCHAR(120) NOT NULL,
  resource_type VARCHAR(80) NOT NULL,
  resource_id UUID,
  before_data JSONB,
  after_data JSONB,
  ip_address INET,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (actor_type IN ('student', 'teacher', 'school_admin', 'platform_admin', 'system'))
);

CREATE INDEX IF NOT EXISTS audit_logs_school_created_idx
  ON public.audit_logs (school_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_actor_created_idx
  ON public.audit_logs (actor_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.file_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  uploaded_by UUID NOT NULL,
  storage_key TEXT NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(160) NOT NULL,
  byte_size BIGINT NOT NULL CHECK (byte_size >= 0),
  checksum_sha256 CHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (school_id, storage_key),
  UNIQUE (id, school_id),
  FOREIGN KEY (uploaded_by, school_id)
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE RESTRICT
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.learning_materials'::regclass
       AND conname = 'learning_materials_file_asset_school_fk'
  ) THEN
    ALTER TABLE public.learning_materials
      ADD CONSTRAINT learning_materials_file_asset_school_fk
      FOREIGN KEY (file_asset_id, school_id)
      REFERENCES public.file_assets (id, school_id) ON DELETE RESTRICT;
  END IF;
END
$$;

-- File references for learning materials and submissions are added only after
-- file_assets exists. The submission attachment uses a nullable composite FK.
-- Stage 7 already defines file_asset_id. Reuse that canonical column rather
-- than introducing a second attachment column. Null only the asset reference
-- on deletion; school_id remains the tenant key.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.assignment_submissions'::regclass
       AND conname = 'assignment_submissions_file_asset_school_fk'
  ) THEN
    ALTER TABLE public.assignment_submissions
      ADD CONSTRAINT assignment_submissions_file_asset_school_fk
      FOREIGN KEY (file_asset_id, school_id)
      REFERENCES public.file_assets (id, school_id)
      ON DELETE SET NULL (file_asset_id);
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.school_settings (
  school_id UUID PRIMARY KEY REFERENCES public.schools(id) ON DELETE CASCADE,
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (updated_by, school_id)
    REFERENCES public.school_memberships (user_id, school_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.platform_settings (
  key VARCHAR(120) PRIMARY KEY,
  value JSONB NOT NULL,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.audit_logs IS
  'Append-oriented audit trail. Platform-wide rows use NULL school_id; school events carry their tenant key.';
COMMENT ON TABLE public.platform_settings IS
  'Global platform configuration. Access is restricted to authorized platform operations.';
