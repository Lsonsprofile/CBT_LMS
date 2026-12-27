-- Secure, school-scoped messaging foundation.
-- Platform Admin identities are authenticated by PLATFORM_DATABASE_URL, so their
-- IDs are stored as external actor references rather than cross-database FKs.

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
  CHECK (
    (conversation_type = 'direct' AND title IS NULL)
    OR conversation_type = 'group'
  )
);

CREATE TABLE IF NOT EXISTS public.conversation_participants (
  conversation_id UUID NOT NULL,
  school_id UUID NOT NULL,
  participant_type VARCHAR(20) NOT NULL
    CHECK (participant_type IN ('student', 'teacher', 'school_admin', 'platform_admin')),
  participant_id UUID NOT NULL,
  -- School users are enforced by a composite FK. Platform Admin identities
  -- live in the platform database and are validated by the authenticated API.
  school_user_id UUID,
  platform_admin_id UUID,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_read_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  starred_at TIMESTAMPTZ,
  PRIMARY KEY (conversation_id, participant_type, participant_id),
  UNIQUE (conversation_id, school_id, participant_type, participant_id),
  FOREIGN KEY (conversation_id, school_id)
    REFERENCES public.conversations(id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (school_user_id, school_id)
    REFERENCES public.users(id, school_id) ON DELETE CASCADE,
  CHECK (
    (participant_type = 'platform_admin'
      AND platform_admin_id = participant_id
      AND school_user_id IS NULL)
    OR
    (participant_type <> 'platform_admin'
      AND school_user_id = participant_id
      AND platform_admin_id IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL,
  school_id UUID NOT NULL,
  sender_type VARCHAR(20) NOT NULL
    CHECK (sender_type IN ('student', 'teacher', 'school_admin', 'platform_admin')),
  sender_id UUID NOT NULL,
  body TEXT NOT NULL
    CHECK (length(body) BETWEEN 1 AND 10000 AND length(btrim(body)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  edited_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  FOREIGN KEY (conversation_id, school_id)
    REFERENCES public.conversations(id, school_id) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id, school_id, sender_type, sender_id)
    REFERENCES public.conversation_participants
      (conversation_id, school_id, participant_type, participant_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS conversations_school_updated_idx
  ON public.conversations (school_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS conversation_participants_inbox_idx
  ON public.conversation_participants (school_id, participant_type, participant_id, conversation_id);

CREATE INDEX IF NOT EXISTS messages_conversation_created_idx
  ON public.messages (school_id, conversation_id, created_at DESC, id DESC);

ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS conversations_school_isolation ON public.conversations;
CREATE POLICY conversations_school_isolation ON public.conversations
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS conversation_participants_school_isolation ON public.conversation_participants;
CREATE POLICY conversation_participants_school_isolation ON public.conversation_participants
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS messages_school_isolation ON public.messages;
CREATE POLICY messages_school_isolation ON public.messages
  USING (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID)
  WITH CHECK (school_id = NULLIF(current_setting('app.current_school_id', TRUE), '')::UUID);

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.conversations,
     public.conversation_participants,
     public.messages
  TO kidstech_app;
