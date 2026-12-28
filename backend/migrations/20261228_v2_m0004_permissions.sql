-- KidsTech Global Production Model v2
-- Stage 4/10: permission catalogue, role grants and canonical Platform Admin bridge.
-- Existing platform_admins and platform_admin_sessions remain intact.
-- Account linking uses the source UUID, never email matching. A conflicting
-- UUID or Google subject stops the migration for manual identity review.

CREATE TABLE IF NOT EXISTS public.permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key TEXT NOT NULL UNIQUE,
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT permissions_key_format CHECK (key ~ '^[a-z][a-z0-9_.-]*$')
);

CREATE TABLE IF NOT EXISTS public.role_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role_id UUID NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT role_permissions_role_permission_unique UNIQUE (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS public.user_permission_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  school_id UUID REFERENCES public.schools(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS user_permission_overrides_school_unique
  ON public.user_permission_overrides (user_id, school_id, permission_id)
  WHERE school_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS user_permission_overrides_global_unique
  ON public.user_permission_overrides (user_id, permission_id)
  WHERE school_id IS NULL;

-- Canonical identity fields are additive; legacy auth/profile columns remain.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS full_name TEXT,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN;

UPDATE public.users
   SET full_name = NULLIF(BTRIM(CONCAT_WS(' ', first_name, middle_name, last_name)), ''),
       is_active = (status = 'active')
 WHERE full_name IS NULL OR is_active IS NULL;

-- Platform identities have no school tenant. Existing school accounts keep
-- their current school_id and legacy role field.
ALTER TABLE public.users ALTER COLUMN school_id DROP NOT NULL;

DO $$
DECLARE
  role_check RECORD;
BEGIN
  FOR role_check IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.users'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public.users DROP CONSTRAINT %I', role_check.conname);
  END LOOP;
END
$$;

ALTER TABLE public.users
  ADD CONSTRAINT users_role_v2_check
  CHECK (role IN ('student', 'teacher', 'school_admin', 'platform_admin'));

-- Add Platform Admin canonical users by stable source UUID. Never merge on
-- email. A matching Google subject on a different user is an identity conflict.
DO $$
DECLARE
  conflict_record RECORD;
BEGIN
  SELECT p.id, p.google_sub
    INTO conflict_record
    FROM public.platform_admins p
    JOIN public.users u ON u.google_sub = p.google_sub
   WHERE p.google_sub IS NOT NULL
     AND u.id <> p.id
   LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION
      'Platform Admin Google identity conflict for platform_admins.id %. Resolve the duplicate Google subject before migration.',
      conflict_record.id;
  END IF;

  SELECT p.id
    INTO conflict_record
    FROM public.platform_admins p
    JOIN public.users u ON u.id = p.id
   LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION
      'Platform Admin UUID % already exists in users. Manual identity reconciliation is required.',
      conflict_record.id;
  END IF;
END
$$;

INSERT INTO public.users (
  id, school_id, first_name, middle_name, last_name, username,
  email, password_hash, google_sub, role, status,
  must_change_password, created_at, updated_at, full_name, is_active
)
SELECT p.id, NULL, p.username, NULL, 'Platform Admin', p.username,
       p.email, p.password_hash, p.google_sub, 'platform_admin',
       CASE WHEN p.status = 'active' THEN 'active' ELSE 'suspended' END,
       FALSE, p.created_at, p.updated_at, p.username,
       (p.status = 'active')
  FROM public.platform_admins p
ON CONFLICT (id) DO NOTHING;

-- Create one global Platform Admin membership for each bridged account.
INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
SELECT p.id, NULL, r.id,
       CASE WHEN p.status = 'active' THEN 'active' ELSE 'suspended' END
  FROM public.platform_admins p
  JOIN public.roles r ON r.key = 'platform_admin' AND r.school_id IS NULL
ON CONFLICT DO NOTHING;

-- Copy Platform Admin sessions to the canonical session store, retaining
-- their token hashes and lifecycle timestamps. Legacy sessions stay intact.
INSERT INTO public.auth_sessions (
  user_id, membership_id, refresh_token_hash,
  expires_at, revoked_at, last_used_at, created_at
)
SELECT s.platform_admin_id, m.id, s.token_hash,
       s.expires_at, s.revoked_at, s.last_used_at, s.created_at
  FROM public.platform_admin_sessions s
  JOIN public.school_memberships m
    ON m.user_id = s.platform_admin_id
   AND m.school_id IS NULL
  JOIN public.roles r
    ON r.id = m.role_id
   AND r.key = 'platform_admin'
 WHERE NOT EXISTS (
   SELECT 1 FROM public.auth_sessions a
    WHERE a.refresh_token_hash = s.token_hash
 )
ON CONFLICT (refresh_token_hash) DO NOTHING;

-- Permission catalogue. Each key is an independently enforceable capability.
INSERT INTO public.permissions (key, module, action, description)
VALUES
  ('dashboard.view', 'dashboard', 'view', 'Open the unified dashboard'),
  ('profile.view', 'profile', 'view', 'View permitted profile fields'),
  ('profile.update', 'profile', 'update', 'Update own profile'),
  ('student.courses.view', 'courses', 'view', 'View assigned courses'),
  ('student.timetable.view', 'timetable', 'view', 'View personal timetable'),
  ('students.view', 'students', 'view', 'View student records'),
  ('students.manage', 'students', 'manage', 'Create and update student records'),
  ('teachers.view', 'teachers', 'view', 'View teacher records'),
  ('teachers.manage', 'teachers', 'manage', 'Manage teacher records'),
  ('classes.view', 'classes', 'view', 'View classes'),
  ('classes.manage', 'classes', 'manage', 'Manage classes and enrolments'),
  ('courses.view', 'courses', 'view', 'View course catalogue and allocations'),
  ('courses.manage', 'courses', 'manage', 'Manage course allocations'),
  ('subjects.view', 'subjects', 'view', 'View subjects'),
  ('subjects.manage', 'subjects', 'manage', 'Manage subjects and assignments'),
  ('timetable.manage', 'timetable', 'manage', 'Manage timetable entries'),
  ('assignments.view', 'assignments', 'view', 'View learning assignments'),
  ('assignments.manage', 'assignments', 'manage', 'Create and grade assignments'),
  ('examinations.view', 'examinations', 'view', 'View examinations'),
  ('examinations.manage', 'examinations', 'manage', 'Manage examinations and attempts'),
  ('results.view', 'results', 'view', 'View authorized results'),
  ('results.manage', 'results', 'manage', 'Manage results and report cards'),
  ('communication.view', 'communication', 'view', 'View authorized conversations'),
  ('messages.view', 'messages', 'view', 'View authorized school messages'),
  ('messages.send', 'messages', 'send', 'Send authorized school messages'),
  ('messages.manage', 'messages', 'manage', 'Manage own message conversation state'),
  ('communication.manage', 'communication', 'manage', 'Manage school communications'),
  ('reports.view', 'reports', 'view', 'View school reports'),
  ('school.settings.view', 'settings', 'view', 'View school settings'),
  ('school.settings.manage', 'settings', 'manage', 'Manage school settings'),
  ('platform.schools.view', 'platform.schools', 'view', 'View school directory and status'),
  ('platform.schools.manage', 'platform.schools', 'manage', 'Manage school lifecycle'),
  ('platform.admins.manage', 'platform.admins', 'manage', 'Manage Platform Admin accounts'),
  ('platform.settings.manage', 'platform.settings', 'manage', 'Manage global platform settings'),
  ('platform.audit.view', 'platform.audit', 'view', 'View platform audit records'),
  ('platform.school_oversight.view', 'platform.school_oversight', 'view', 'View school-level operational summaries')
ON CONFLICT (key) DO NOTHING;

-- Preserve every legacy access-control key, including keys that are not
-- part of the initial v2 defaults. Existing explicit false values become
-- deny overrides and therefore continue to override any role-level grant.
INSERT INTO public.permissions (key, module, action, description)
SELECT legacy.key,
       split_part(legacy.key, '.', 1),
       reverse(split_part(reverse(legacy.key), '.', 1)),
       'Preserved legacy access-control permission'
  FROM (
    SELECT unnest(ARRAY[
      'dashboard.view',
      'students.view', 'students.create', 'students.edit', 'students.delete', 'students.reset_password',
      'teachers.view', 'teachers.approve', 'teachers.reject',
      'academics.view', 'academics.classes.create', 'academics.classes.edit', 'academics.classes.delete',
      'academics.courses.create', 'academics.courses.edit', 'academics.courses.delete',
      'academics.subjects.create', 'academics.subjects.edit', 'academics.subjects.delete',
      'academics.assign_students', 'academics.assign_teachers',
      'academics.manage_courses', 'academics.manage_subjects',
      'timetable.view', 'timetable.manage',
      'exams.view', 'exams.manage', 'results.view',
      'settings.view', 'settings.manage',
      'messages.view', 'messages.send', 'messages.manage',
      'profile.view', 'profile.edit', 'teacher.subjects.view', 'teacher.class.view',
      'student.courses.view', 'student.materials.view', 'student.assignments.view',
      'student.exams.view', 'student.results.view', 'student.timetable.view',
      'student.notifications.view', 'student.settings.view', 'student.settings.edit'
    ]) AS key
    UNION
    SELECT entry.key
      FROM public.user_access_permissions AS access
      CROSS JOIN LATERAL jsonb_each(access.permissions) AS entry(key, value)
     WHERE jsonb_typeof(entry.value) = 'boolean'
  ) AS legacy
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.user_permission_overrides (
  user_id, school_id, permission_id, effect, reason, created_by
)
SELECT access.user_id,
       account.school_id,
       permission.id,
       CASE WHEN entry.value = 'true'::JSONB THEN 'allow' ELSE 'deny' END,
       'Migrated from legacy user_access_permissions',
       CASE WHEN EXISTS (SELECT 1 FROM public.users AS creator WHERE creator.id = access.granted_by)
            THEN access.granted_by ELSE NULL END
  FROM public.user_access_permissions AS access
  JOIN public.users AS account ON account.id = access.user_id
  CROSS JOIN LATERAL jsonb_each(access.permissions) AS entry(key, value)
  JOIN public.permissions AS permission ON permission.key = entry.key
 WHERE jsonb_typeof(entry.value) = 'boolean'
ON CONFLICT DO NOTHING;

-- Default school role grants. Effective permission evaluation must still
-- apply user denials before role grants and enforce tenant membership/RLS.
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM public.roles r
  JOIN public.permissions p ON p.key IN (
    'dashboard.view', 'profile.view', 'profile.update'
  )
 WHERE r.key IN ('student', 'teacher', 'school_admin', 'platform_admin')
   AND r.school_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM public.roles r
  JOIN public.permissions p ON p.key IN (
    'student.courses.view', 'student.timetable.view'
  )
 WHERE r.key = 'student' AND r.school_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Legacy UI permission aliases remain available while dashboard modules
-- are migrated to the canonical capability names.
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM public.roles r
  JOIN public.permissions p ON p.key IN (
    'teacher.subjects.view', 'teacher.class.view'
  )
 WHERE r.key = 'teacher' AND r.school_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM public.roles r
  JOIN public.permissions p ON p.key IN (
    'students.view', 'students.create', 'students.edit', 'students.delete',
    'students.reset_password', 'teachers.view', 'teachers.approve', 'teachers.reject',
    'academics.view', 'academics.classes.create', 'academics.classes.edit',
    'academics.classes.delete', 'academics.courses.create', 'academics.courses.edit',
    'academics.courses.delete', 'academics.subjects.create', 'academics.subjects.edit',
    'academics.subjects.delete', 'academics.assign_students', 'academics.assign_teachers',
    'timetable.view', 'timetable.manage', 'exams.view', 'exams.manage',
    'results.view', 'settings.view', 'settings.manage', 'profile.edit'
  )
 WHERE r.key = 'school_admin' AND r.school_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Messaging defaults preserve the existing school-role experience.
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM public.roles r
  JOIN public.permissions p ON p.key IN ('messages.view', 'messages.send')
 WHERE r.key IN ('student', 'teacher') AND r.school_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM public.roles r
  JOIN public.permissions p ON p.key IN ('messages.view', 'messages.send', 'messages.manage')
 WHERE r.key = 'school_admin' AND r.school_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM public.roles r
  JOIN public.permissions p ON p.key IN (
    'students.view', 'teachers.view', 'classes.view', 'courses.view',
    'subjects.view', 'timetable.manage', 'assignments.view',
    'assignments.manage', 'examinations.view', 'examinations.manage',
    'results.view', 'results.manage', 'communication.view',
    'communication.manage', 'reports.view', 'school.settings.view',
    'school.settings.manage', 'students.manage', 'teachers.manage',
    'classes.manage', 'courses.manage', 'subjects.manage'
  )
 WHERE r.key = 'school_admin' AND r.school_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM public.roles r
  JOIN public.permissions p ON p.key IN (
    'platform.schools.view', 'platform.schools.manage',
    'platform.admins.manage', 'platform.settings.manage',
    'platform.audit.view', 'platform.school_oversight.view'
  )
 WHERE r.key = 'platform_admin' AND r.school_id IS NULL
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMENT ON TABLE public.user_permission_overrides IS
  'Per-user permission exceptions. Explicit deny takes precedence over role grants; overrides never bypass membership or RLS boundaries.';
COMMENT ON TABLE public.auth_sessions IS
  'Canonical bearer-session store. Legacy session tables remain during authentication transition.';
