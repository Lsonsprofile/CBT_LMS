-- M0013: Fix the PL/pgSQL output-column ambiguity in teacher invitation acceptance.
--
-- The function RETURNS TABLE (id, ...) creates an OUT variable named "id".
-- Its unqualified UPDATE predicate therefore conflicts with the table column.
-- Qualifying every predicate with the target table alias fixes the ambiguity
-- without changing the function contract, authorization, or row-level security.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_roles
     WHERE rolname = 'app_internal'
       AND rolcanlogin = FALSE
       AND rolsuper = FALSE
       AND rolbypassrls = TRUE
  ) THEN
    RAISE EXCEPTION 'Required role app_internal is missing or unsafe.';
  END IF;

  IF to_regprocedure(
    'app.accept_teacher_invitation(uuid,character,text,text,text)'
  ) IS NULL THEN
    RAISE EXCEPTION 'Expected app.accept_teacher_invitation function does not exist.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION app.accept_teacher_invitation(
  p_invitation_id UUID,
  p_token_hash CHAR(64),
  p_username TEXT,
  p_password_hash TEXT,
  p_google_sub TEXT
)
RETURNS TABLE (
  id UUID,
  first_name TEXT,
  last_name TEXT,
  email TEXT,
  username TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $function$
DECLARE
  invitation RECORD;
  created_teacher RECORD;
BEGIN
  IF NULLIF(BTRIM(p_username), '') IS NULL
     OR (p_password_hash IS NULL AND p_google_sub IS NULL) THEN
    RAISE EXCEPTION 'A username and at least one sign-in method are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT source.id, source.first_name, source.last_name, source.email
    INTO invitation
    FROM public.teacher_invitations AS source
   WHERE source.id = p_invitation_id
     AND source.token_hash = p_token_hash
     AND source.accepted_at IS NULL
     AND source.revoked_at IS NULL
     AND source.expires_at > NOW()
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The teacher invitation is invalid or expired.'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.users (
    school_id, first_name, last_name, username, email,
    password_hash, google_sub, role, status
  )
  VALUES (
    NULL, invitation.first_name, invitation.last_name, p_username,
    invitation.email, p_password_hash, p_google_sub, 'teacher', 'active'
  )
  RETURNING users.id, users.first_name, users.last_name, users.email, users.username
    INTO created_teacher;

  PERFORM app.create_unassigned_teacher_membership(created_teacher.id, p_invitation_id);

  UPDATE public.teacher_invitations AS target_invitation
     SET accepted_at = NOW()
   WHERE target_invitation.id = p_invitation_id
     AND target_invitation.accepted_at IS NULL
     AND target_invitation.revoked_at IS NULL;

  RETURN QUERY
  SELECT created_teacher.id, created_teacher.first_name,
         created_teacher.last_name, created_teacher.email, created_teacher.username;
END;
$function$;

ALTER FUNCTION app.accept_teacher_invitation(UUID, CHARACTER, TEXT, TEXT, TEXT)
  OWNER TO app_internal;

REVOKE ALL
  ON FUNCTION app.accept_teacher_invitation(UUID, CHARACTER, TEXT, TEXT, TEXT)
  FROM PUBLIC;
GRANT EXECUTE
  ON FUNCTION app.accept_teacher_invitation(UUID, CHARACTER, TEXT, TEXT, TEXT)
  TO kidstech_platform;

COMMENT ON FUNCTION app.accept_teacher_invitation(UUID, CHARACTER, TEXT, TEXT, TEXT) IS
  'Atomically accepts a valid teacher invitation; update predicates are table-qualified to avoid PL/pgSQL OUT-parameter ambiguity.';
