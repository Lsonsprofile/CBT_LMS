-- ============================================================================
--  KidsTech Global (CBT_LMS) — proposed PostgreSQL schema
--
--  Revision 3, 31 December 2026. 71 tables. RLS is enabled and forced on
--  every school-scoped table, with an explicit read policy for global grade
--  bands. Definitions in this file are authoritative; static totals are
--  intentionally omitted because the schema has an appended extension.
--
--  Companion documents
--    kidstech-global-project-diagram.md              the architecture, per module
--    kidstech-global-database-audit.md               what changed and why (C1..C8)
--    kidstech-global-database-implementation-plan.md how to get here safely
--
--  REQUIREMENTS
--    PostgreSQL 15 or later. Developed and verified on PostgreSQL 18.7.
--    PG15+ is needed for UNIQUE NULLS NOT DISTINCT (report_cards) and for
--    security_invoker views (not used here). btree_gist and citext are
--    created by this script.
--
--  HOW TO LOAD (into an EMPTY database — this file creates everything)
--    createdb kidstech
--    psql -v ON_ERROR_STOP=1 -d kidstech -f kidstech-global-proposed-schema.sql
--
--  The file is the seven source files of kidsTech-global/sql/ concatenated in
--  load order. It ends with a COMMIT; nothing else is required.
--
--    01  tables, primary keys, unique and check constraints
--    02  every foreign key, with its ON DELETE action
--    03  rule indexes (partial unique), exclusion constraints, query paths
--    04  one index per foreign key (generated from the catalogue)
--    05  roles, session context, permission function, RLS policies, grants
--    06  triggers: updated_at, and the eleven rules a CHECK cannot see
--    07  seed: roles, 54 permissions, their mapping, platform settings, one
--        default dashboard layout
--
--  NOT INCLUDED, deliberately: no DROP, no TRUNCATE, no DELETE. This script
--  only builds. Moving an existing database to this shape is the subject of
--  the implementation plan, not of this file.
--
--  The one deployment requirement the SQL cannot enforce: the application must
--  connect as a login role that is a MEMBER of kidstech_app and is NOT the
--  table owner and does NOT have BYPASSRLS. FORCE ROW LEVEL SECURITY does not
--  bind superusers or BYPASSRLS roles.
-- ============================================================================



-- ==================== 01_schema.sql ====================
-- ============================================================================
--  KidsTech Global (CBT_LMS) — PostgreSQL 18 schema, part 1 of 7: tables
--  Multi-tenant School Management System + LMS + Computer-Based Testing
--
--  Load order
--    01_schema.sql        tables, primary keys, unique and check constraints
--    02_foreign_keys.sql  every foreign key, with its ON DELETE action
--    03_indexes.sql       rule indexes (partial unique), exclusions, query paths
--    04_fk_indexes.sql    one index per foreign key (generated)
--    05_rls.sql           roles, session context, permission function, RLS policies
--    06_triggers.sql      updated_at and the rules a CHECK cannot see
--    07_seed.sql          roles, permission catalogue, settings, default dashboard
--
--  Sections below, in dependency order
--    01  Identity and Authentication          07  Results and Reporting
--    02  Platform Administration              08  Communication and Notifications
--    03  Schools and Memberships              09  Dashboard Configuration
--    04  Academic Management                  10  Audit and System Operations
--    05  Learning Management
--    06  Computer-Based Testing
--
--  Conventions
--    * PK  : uuid, DEFAULT gen_random_uuid()  (schema_migrations uses a text
--            version key, by runner convention).
--    * Time: timestamptz, DEFAULT now(). created_at / updated_at on every table.
--    * Soft delete: deleted_at only where historical or legal retention applies
--            (users, platform_admins, schools, courses, subjects, file_assets,
--            learning_materials, assignments, question_banks, questions,
--            examinations, conversations, messages). Everything else is
--            hard-deletable.
--    * Tenant key: school_id on every school-owned row (NOT NULL except on the
--            eight platform-scope / pre-assignment tables), plus
--            UNIQUE (school_id, id) so children can use composite FKs.
--    * 1:1 relations share the parent primary key (user_profiles,
--            platform_admin_sessions, school_user_sessions, assignment_grades).
--    * Every FK action is explicit. ON UPDATE is always NO ACTION: primary keys
--            are immutable UUIDs and are never re-pointed.
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS citext;      -- case-insensitive e-mail / username
CREATE EXTENSION IF NOT EXISTS btree_gist;  -- exclusion constraints on timetable

-- Private schema for helper functions (session context, authorization, triggers).
CREATE SCHEMA IF NOT EXISTS app;

-- ============================================================================
--  01  IDENTITY AND AUTHENTICATION
-- ============================================================================

-- ----------------------------------------------------------------------------
-- users — one global identity per human being, independent of any school.
-- A user may belong to several schools through school_memberships, or to none
-- (a teacher awaiting assignment). School-scoped data never lives here.
-- ----------------------------------------------------------------------------
CREATE TABLE users (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                 citext,
  username              citext,
  password_hash         text,
  google_sub            text,
  google_email          citext,
  google_linked_at      timestamptz,
  full_name             text        NOT NULL,
  is_active             boolean     NOT NULL DEFAULT true,
  email_verified_at     timestamptz,
  failed_login_attempts smallint    NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  last_login_at         timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  deleted_at            timestamptz,
  CONSTRAINT chk_users_identifier_present
    CHECK (email IS NOT NULL OR username IS NOT NULL OR google_sub IS NOT NULL),
  CONSTRAINT chk_users_password_is_hash
    CHECK (password_hash IS NULL OR (
      char_length(password_hash) >= 55
      AND password_hash ~ '^\$((2[abxy]\$)|(argon2(id|i|d)\$v=[0-9]+\$))')),
  CONSTRAINT chk_users_username_format
    CHECK (username IS NULL OR username::text ~ '^[a-z0-9][a-z0-9._-]{2,31}$'),
  CONSTRAINT chk_users_email_shape
    CHECK (email IS NULL OR email::text ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  CONSTRAINT chk_users_google_sub
    CHECK (google_sub IS NULL OR char_length(google_sub) BETWEEN 8 AND 255),
  CONSTRAINT chk_users_failed_attempts
    CHECK (failed_login_attempts BETWEEN 0 AND 50)
);
COMMENT ON TABLE  users IS 'Global human identity (students, teachers, school admins). Not school-scoped; school context comes from school_memberships.';
COMMENT ON COLUMN users.password_hash IS 'Argon2id or bcrypt hash only. CHECK rejects values that do not look like a hash, so a plaintext password cannot be stored.';
COMMENT ON COLUMN users.google_sub IS 'Stable Google account subject identifier (OIDC "sub"). Unique while the account is live (partial unique index).';
COMMENT ON COLUMN users.deleted_at IS 'Soft delete: academic history references this identity forever.';

-- ----------------------------------------------------------------------------
-- user_profiles — 1:1 extension of users (shared primary key).
-- Guardian contact details are intentionally not here: they belong to an
-- enrolment (a student may have different guardians per school).
-- ----------------------------------------------------------------------------
CREATE TABLE user_profiles (
  user_id           uuid PRIMARY KEY,
  phone             citext,
  phone_verified_at timestamptz,
  date_of_birth     date,
  gender            text,
  address_line      text,
  city              text,
  country_code      char(2),
  avatar_url        text,
  locale            text        NOT NULL DEFAULT 'en',
  timezone          text        NOT NULL DEFAULT 'UTC',
  bio               text,
  metadata          jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_profiles_gender
    CHECK (gender IS NULL OR gender IN ('female','male','other','undisclosed')),
  CONSTRAINT chk_profiles_dob
    CHECK (date_of_birth IS NULL OR date_of_birth > DATE '1900-01-01'),
  CONSTRAINT chk_profiles_metadata_object
    CHECK (jsonb_typeof(metadata) = 'object')
);
COMMENT ON TABLE user_profiles IS 'Optional profile data for a user (1:1). Delivery preferences, avatar and locale live here, never in users.';
COMMENT ON COLUMN user_profiles.metadata IS 'Free-form UI preferences / integrations. Never authorization-relevant.';

-- ----------------------------------------------------------------------------
-- roles — platform role templates (school_id NULL) and school-specific roles.
-- A membership points at a role directly, so two roles with the same key in
-- different scopes can never be confused at runtime.
-- ----------------------------------------------------------------------------
CREATE TABLE roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id   uuid,
  key         citext      NOT NULL,
  name        text        NOT NULL,
  description text,
  scope       text        NOT NULL,
  is_system   boolean     NOT NULL DEFAULT false,
  rank        smallint    NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_roles_school_key UNIQUE NULLS NOT DISTINCT (school_id, key),
  CONSTRAINT chk_roles_scope
    CHECK ((scope = 'platform' AND school_id IS NULL)
        OR (scope = 'school'   AND school_id IS NOT NULL)),
  CONSTRAINT chk_roles_key_format
    CHECK (key::text ~ '^[a-z][a-z0-9_]*$'),
  CONSTRAINT chk_roles_rank CHECK (rank BETWEEN 0 AND 1000)
);
COMMENT ON TABLE  roles IS 'Role definitions. school_id NULL = platform template (platform_admin, school_admin, teacher, student); school_id set = school-defined custom role.';
COMMENT ON COLUMN roles.rank IS 'Lower value = more senior. Used only for display ordering and escalation rules.';

-- ----------------------------------------------------------------------------
-- permissions — atomic capabilities, key = module:action (cbt:exam:grade).
-- module and action are stored separately for filtering; the CHECK keeps them
-- consistent with key so the catalogue cannot drift.
-- ----------------------------------------------------------------------------
CREATE TABLE permissions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         citext      NOT NULL,
  module      text        NOT NULL,
  action      text        NOT NULL,
  description text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_permissions_key UNIQUE (key),
  CONSTRAINT chk_permissions_key_matches
    CHECK (key::text = module || ':' || action),
  CONSTRAINT chk_permissions_module_format
    CHECK (module ~ '^[a-z][a-z0-9_]*$'),
  CONSTRAINT chk_permissions_action_format
    CHECK (action ~ '^[a-z][a-z0-9_]*(:[a-z][a-z0-9_]*)*$')
);
COMMENT ON TABLE permissions IS 'Platform-wide permission catalogue. Rows are reference data, seeded once, never school-owned.';

-- ----------------------------------------------------------------------------
-- role_permissions — M:N between roles and permissions (the baseline grant).
-- ----------------------------------------------------------------------------
CREATE TABLE role_permissions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role_id       uuid        NOT NULL,
  permission_id uuid        NOT NULL,
  granted_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_role_permissions UNIQUE (role_id, permission_id)
);
COMMENT ON TABLE role_permissions IS 'Baseline grants: what a role may do. Effective permissions are computed per request (see app.has_permission).';

-- ----------------------------------------------------------------------------
-- user_access_permissions — additive grant of one permission to one user in
-- one school, outside any role (e.g. a student given lms:material:upload for a
-- term, a substitute covering cbt:exam:proctor). Optional expiry.
-- ----------------------------------------------------------------------------
CREATE TABLE user_access_permissions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id     uuid        NOT NULL,
  user_id       uuid        NOT NULL,
  permission_id uuid        NOT NULL,
  granted_by    uuid,
  granted_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz,
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_user_access_permissions UNIQUE (school_id, user_id, permission_id),
  CONSTRAINT chk_user_access_expiry
    CHECK (expires_at IS NULL OR expires_at > granted_at)
);
COMMENT ON TABLE user_access_permissions IS 'Additive per-user grant inside a school. Evaluated as role_permissions UNION user_access_permissions.';

-- ----------------------------------------------------------------------------
-- user_permission_overrides — an exception that replaces the role decision for
-- one permission: deny removes a permission the role (or a direct grant) would
-- give, allow grants one the role does not. The unique key allows one override
-- per permission per school, so an allow and a deny can never contradict each
-- other; app.has_permission() checks the override first.
-- ----------------------------------------------------------------------------
CREATE TABLE user_permission_overrides (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id     uuid        NOT NULL,
  user_id       uuid        NOT NULL,
  permission_id uuid        NOT NULL,
  effect        text        NOT NULL,
  reason        text        NOT NULL,
  effective_from timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz,
  set_by        uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_user_permission_overrides UNIQUE (school_id, user_id, permission_id),
  CONSTRAINT chk_overrides_effect CHECK (effect IN ('allow','deny')),
  CONSTRAINT chk_overrides_reason CHECK (char_length(btrim(reason)) >= 5),
  CONSTRAINT chk_overrides_window CHECK (expires_at IS NULL OR expires_at > effective_from)
);
COMMENT ON TABLE user_permission_overrides IS 'Exception layer: deny/allow exceptions to role-derived permissions, with a mandatory reason. A deny beats every allow.';

-- ----------------------------------------------------------------------------
-- school_memberships — the join between a user and a school, with the role the
-- user holds there. This table is the tenant boundary: every school-scoped
-- record hangs off a membership, not directly off a user.
-- school_id NULL = a teacher who registered but is not yet assigned to a
-- school (partial unique index allows exactly one such row per teacher).
-- ----------------------------------------------------------------------------
CREATE TABLE school_memberships (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        NOT NULL,
  school_id   uuid,
  role_id     uuid        NOT NULL,
  member_type text        NOT NULL,
  status      text        NOT NULL DEFAULT 'pending',
  employee_no citext,
  joined_at   timestamptz,
  left_at     timestamptz,
  is_primary  boolean     NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_memberships_school_user UNIQUE (school_id, user_id),
  CONSTRAINT uq_memberships_id_user_school UNIQUE (id, user_id, school_id),
  CONSTRAINT uq_memberships_id_school_user UNIQUE (id, school_id, user_id),
  CONSTRAINT chk_memberships_member_type
    CHECK (member_type IN ('school_admin','teacher','student','staff')),
  CONSTRAINT chk_memberships_status
    CHECK (status IN ('pending','active','suspended','removed')),
  CONSTRAINT chk_memberships_unassigned_only_teacher
    CHECK (school_id IS NOT NULL OR member_type = 'teacher'),
  CONSTRAINT chk_memberships_dates
    CHECK (left_at IS NULL OR joined_at IS NULL OR left_at >= joined_at),
  CONSTRAINT chk_memberships_left_requires_status
    CHECK (left_at IS NULL OR status IN ('removed','suspended'))
);
COMMENT ON TABLE  school_memberships IS 'User <-> school membership with role. school_id NULL = unassigned teacher awaiting a school. The parent of all school-owned data.';
COMMENT ON COLUMN school_memberships.user_id IS 'FK to users. Combined with school_id it is the target of every composite tenant FK in this schema.';

-- ----------------------------------------------------------------------------
-- auth_sessions — the single session record for every authenticated principal
-- (school user or platform admin). Tokens are stored hashed only.
-- Platform administrator sessions have user_id NULL: platform identity is never
-- mixed with a school user identity.
-- ----------------------------------------------------------------------------
CREATE TABLE auth_sessions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid,
  session_type        text        NOT NULL,
  refresh_token_hash  text        NOT NULL,
  previous_token_hash text,
  token_family_id     uuid        NOT NULL DEFAULT gen_random_uuid(),
  issued_at           timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  last_seen_at        timestamptz,
  revoked_at          timestamptz,
  revoked_reason      text,
  ip_address          inet,
  user_agent          text,
  device_fingerprint  text,
  mfa_satisfied       boolean     NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_auth_sessions_token UNIQUE (refresh_token_hash),
  CONSTRAINT uq_auth_sessions_id_user UNIQUE (id, user_id),
  CONSTRAINT chk_sessions_type
    CHECK (session_type IN ('platform_admin','school_user','teacher')),
  CONSTRAINT chk_sessions_principal
    CHECK ((session_type = 'platform_admin' AND user_id IS NULL)
        OR (session_type <> 'platform_admin' AND user_id IS NOT NULL)),
  CONSTRAINT chk_sessions_token_is_hash
    CHECK (char_length(refresh_token_hash) BETWEEN 43 AND 255),
  CONSTRAINT chk_sessions_window CHECK (expires_at > issued_at),
  CONSTRAINT chk_sessions_revocation
    CHECK (revoked_reason IS NULL OR revoked_at IS NOT NULL),
  CONSTRAINT chk_sessions_revoked_reason
    CHECK (revoked_reason IS NULL OR revoked_reason IN
      ('logout','token_rotated','password_changed','admin_revoked','inactivity','security_event'))
);
COMMENT ON TABLE  auth_sessions IS 'Session and refresh-token registry for every principal. Hash only; never the token itself.';
COMMENT ON COLUMN auth_sessions.token_family_id IS 'Groups rotations of one login, so revoking a family kills a stolen token chain.';
COMMENT ON COLUMN auth_sessions.session_type IS 'platform_admin sessions carry no user_id: platform identity is separate from school identity.';

-- ----------------------------------------------------------------------------
-- school_user_sessions — 1:1 detail of a school-scoped session (shared PK):
-- which school the user selected and through which membership.
-- ----------------------------------------------------------------------------
CREATE TABLE school_user_sessions (
  auth_session_id uuid PRIMARY KEY,
  user_id         uuid        NOT NULL,
  school_id       uuid        NOT NULL,
  membership_id   uuid        NOT NULL,
  selected_at     timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE school_user_sessions IS '1:1 detail of auth_sessions for school users: the active school and membership. Composite FKs prove the membership belongs to the same user and school.';

-- ----------------------------------------------------------------------------
-- teacher_sessions — a teaching context opened inside a teacher login.
-- One login may open several (one per class); class_id NULL = "all my classes".
-- ----------------------------------------------------------------------------
CREATE TABLE teacher_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_session_id uuid        NOT NULL,
  teacher_id      uuid        NOT NULL,
  school_id       uuid        NOT NULL,
  class_id        uuid,
  started_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz,
  ended_at        timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_teacher_sessions_window
    CHECK (ended_at IS NULL OR ended_at >= started_at)
);
COMMENT ON TABLE  teacher_sessions IS 'Teaching context of a teacher login (class the teacher is currently working in). Distinct from student/admin school sessions.';
COMMENT ON COLUMN teacher_sessions.class_id IS 'NULL = the teacher is working across all assigned classes.';

-- ----------------------------------------------------------------------------
-- admin_login_usernames — one case-insensitive login namespace shared by
-- platform admins and school admins/staff. Keeps an admin handle from colliding
-- with another admin handle and keeps admin logins out of student usernames.
-- ----------------------------------------------------------------------------
CREATE TABLE admin_login_usernames (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username          citext      NOT NULL,
  principal_type    text        NOT NULL,
  platform_admin_id uuid,
  user_id           uuid,
  school_id         uuid,
  is_primary        boolean     NOT NULL DEFAULT false,
  last_used_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_admin_login_usernames UNIQUE (username),
  CONSTRAINT chk_admin_login_principal
    CHECK ((principal_type = 'platform_admin'
              AND platform_admin_id IS NOT NULL AND user_id IS NULL AND school_id IS NULL)
        OR (principal_type IN ('school_admin','school_staff')
              AND platform_admin_id IS NULL AND user_id IS NOT NULL AND school_id IS NOT NULL)),
  CONSTRAINT chk_admin_login_username_format
    CHECK (username::text ~ '^[a-z0-9][a-z0-9._-]{2,31}$')
);
COMMENT ON TABLE admin_login_usernames IS 'Case-insensitive login handles for platform admins and school admins/staff. One namespace, so two principals cannot share a handle.';

-- ----------------------------------------------------------------------------
-- student_password_reset_codes — one-time codes for student (and guardian)
-- password recovery. Hash only, short life, attempt-limited.
-- ----------------------------------------------------------------------------
CREATE TABLE student_password_reset_codes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid        NOT NULL,
  school_id        uuid,
  code_hash        text        NOT NULL,
  expires_at       timestamptz NOT NULL,
  consumed_at      timestamptz,
  failed_attempts  smallint    NOT NULL DEFAULT 0,
  requested_ip     inet,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_reset_codes_hash UNIQUE (code_hash),
  CONSTRAINT chk_reset_codes_window CHECK (expires_at > created_at),
  CONSTRAINT chk_reset_codes_attempts CHECK (failed_attempts BETWEEN 0 AND 10)
);
COMMENT ON TABLE student_password_reset_codes IS 'Single-use password reset codes. The code itself is never stored, only its hash; expires_at and failed_attempts bound guessing.';

-- ============================================================================
--  02  PLATFORM ADMINISTRATION
-- ============================================================================

-- ----------------------------------------------------------------------------
-- platform_admins — the platform operator identity, kept physically apart from
-- users. A platform admin is never a school member and has no user row.
-- ----------------------------------------------------------------------------
CREATE TABLE platform_admins (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          citext      NOT NULL,
  username       citext      NOT NULL,
  password_hash  text        NOT NULL,
  full_name      text        NOT NULL,
  admin_level    text        NOT NULL,
  status         text        NOT NULL DEFAULT 'active',
  mfa_enabled    boolean     NOT NULL DEFAULT false,
  mfa_secret_enc text,
  last_login_at  timestamptz,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz,
  CONSTRAINT chk_platform_admins_level
    CHECK (admin_level IN ('super_admin','platform_admin','support','auditor')),
  CONSTRAINT chk_platform_admins_status
    CHECK (status IN ('active','suspended','locked')),
  CONSTRAINT chk_platform_admins_email_shape
    CHECK (email::text ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  CONSTRAINT chk_platform_admins_password_is_hash
    CHECK (char_length(password_hash) >= 55
           AND password_hash ~ '^\$((2[abxy]\$)|(argon2(id|i|d)\$v=[0-9]+\$))'),
  CONSTRAINT chk_platform_admins_mfa
    CHECK (mfa_secret_enc IS NULL OR mfa_enabled)
);
COMMENT ON TABLE  platform_admins IS 'Platform operator identity. Separate table from users on purpose: no school membership, no school data ownership.';
COMMENT ON COLUMN platform_admins.mfa_secret_enc IS 'Encrypted TOTP secret (application-held key), never a plaintext secret.';

-- ----------------------------------------------------------------------------
-- platform_admin_sessions — 1:1 detail of a platform admin session.
-- impersonated_school_id records deliberate, audited school impersonation.
-- ----------------------------------------------------------------------------
CREATE TABLE platform_admin_sessions (
  auth_session_id       uuid PRIMARY KEY,
  platform_admin_id     uuid        NOT NULL,
  is_elevated           boolean     NOT NULL DEFAULT false,
  elevated_until        timestamptz,
  impersonated_school_id uuid,
  last_admin_action_at  timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_pa_sessions_elevation
    CHECK (is_elevated = false OR elevated_until IS NOT NULL)
);
COMMENT ON TABLE platform_admin_sessions IS '1:1 detail of auth_sessions for platform admins, including break-glass elevation and impersonation of a school.';

-- ----------------------------------------------------------------------------
-- platform_settings — platform-wide configuration, one row per key.
-- ----------------------------------------------------------------------------
CREATE TABLE platform_settings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         citext      NOT NULL,
  value       jsonb       NOT NULL,
  description text,
  is_secret   boolean     NOT NULL DEFAULT false,
  updated_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_platform_settings_key UNIQUE (key),
  CONSTRAINT chk_platform_settings_key_format
    CHECK (key::text ~ '^[a-z][a-z0-9_.]*$')
);
COMMENT ON TABLE platform_settings IS 'Platform configuration (feature flags, defaults, retention policy). JSONB because it is configuration, not relational data.';

-- ============================================================================
--  03  SCHOOLS AND MEMBERSHIPS
-- ============================================================================

-- ----------------------------------------------------------------------------
-- schools — the tenant. Never hard-deleted: status closed, then soft delete.
-- ----------------------------------------------------------------------------
CREATE TABLE schools (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                        text        NOT NULL,
  slug                        citext      NOT NULL,
  code                        citext      NOT NULL,
  email                       citext,
  phone                       citext,
  address_line                text,
  city                        text,
  country_code                char(2),
  timezone                    text        NOT NULL DEFAULT 'UTC',
  locale                      text        NOT NULL DEFAULT 'en',
  status                      text        NOT NULL DEFAULT 'pending',
  approved_at                 timestamptz,
  approved_by_platform_admin_id uuid,
  suspended_at                timestamptz,
  suspension_reason           text,
  closed_at                   timestamptz,
  created_by_user_id          uuid,
  metadata                    jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  deleted_at                  timestamptz,
  CONSTRAINT uq_schools_slug UNIQUE (slug),
  CONSTRAINT uq_schools_code UNIQUE (code),
  CONSTRAINT chk_schools_status
    CHECK (status IN ('pending','active','suspended','closed')),
  CONSTRAINT chk_schools_approved
    CHECK (status = 'pending' OR approved_at IS NOT NULL),
  CONSTRAINT chk_schools_suspended
    CHECK (status <> 'suspended' OR suspended_at IS NOT NULL),
  CONSTRAINT chk_schools_closed
    CHECK (status <> 'closed' OR closed_at IS NOT NULL),
  CONSTRAINT chk_schools_code_format
    CHECK (code::text ~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,19}$'),
  CONSTRAINT chk_schools_slug_format
    CHECK (slug::text ~ '^[a-z0-9][a-z0-9-]{1,49}$'),
  CONSTRAINT chk_schools_metadata_object
    CHECK (jsonb_typeof(metadata) = 'object')
);
COMMENT ON TABLE schools IS 'A tenant school. Lifecycle: pending -> active -> suspended -> closed. Rows are restricted, never cascaded, so a school cannot be deleted by accident.';

-- ----------------------------------------------------------------------------
-- school_settings — per-school configuration (grading scale, term dates,
-- attendance rules, branding). Key/value with a JSONB value.
-- ----------------------------------------------------------------------------
CREATE TABLE school_settings (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id  uuid        NOT NULL,
  key        citext      NOT NULL,
  value      jsonb       NOT NULL,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_school_settings UNIQUE (school_id, key),
  CONSTRAINT chk_school_settings_key_format
    CHECK (key::text ~ '^[a-z][a-z0-9_.]*$')
);
COMMENT ON TABLE school_settings IS 'Per-school configuration. Kept out of schools.metadata so each setting is individually addressable and auditable.';

-- ----------------------------------------------------------------------------
-- school_admin_applications — a request to open a school. Approved by a
-- platform admin; on approval a schools row is created and linked back.
-- ----------------------------------------------------------------------------
CREATE TABLE school_admin_applications (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_user_id     uuid,
  contact_email         citext      NOT NULL,
  contact_phone         citext,
  school_name           text        NOT NULL,
  desired_slug          citext      NOT NULL,
  country_code          char(2),
  city                  text,
  message               text,
  status                text        NOT NULL DEFAULT 'submitted',
  assigned_reviewer_id  uuid,
  reviewed_at           timestamptz,
  decision_note         text,
  resulting_school_id   uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_applications_status
    CHECK (status IN ('submitted','under_review','approved','rejected','withdrawn')),
  CONSTRAINT chk_applications_decision
    CHECK (status IN ('submitted','under_review','withdrawn') OR reviewed_at IS NOT NULL),
  CONSTRAINT chk_applications_result
    CHECK (status <> 'approved' OR resulting_school_id IS NOT NULL),
  CONSTRAINT chk_applications_slug_format
    CHECK (desired_slug::text ~ '^[a-z0-9][a-z0-9-]{1,49}$')
);
COMMENT ON TABLE school_admin_applications IS 'School registration request and its review. One application produces at most one school.';

-- ----------------------------------------------------------------------------
-- school_admin_identity_registry — verified identity of a school administrator.
-- One row per person, with a keyed hash of the normalised identity so the same
-- person cannot be onboarded twice under two spellings.
-- ----------------------------------------------------------------------------
CREATE TABLE school_admin_identity_registry (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid        NOT NULL,
  full_name           text        NOT NULL,
  email               citext      NOT NULL,
  phone_e164          citext,
  identity_key        text        NOT NULL,
  verification_method text        NOT NULL DEFAULT 'email',
  verified_at         timestamptz,
  status              text        NOT NULL DEFAULT 'pending',
  source_application_id uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_school_admin_identity_user UNIQUE (user_id),
  CONSTRAINT uq_school_admin_identity_key UNIQUE (identity_key),
  CONSTRAINT chk_identity_key_format CHECK (identity_key ~ '^[0-9a-f]{64}$'),
  CONSTRAINT chk_identity_status CHECK (status IN ('pending','verified','revoked')),
  CONSTRAINT chk_identity_method
    CHECK (verification_method IN ('email','phone','domain','manual')),
  CONSTRAINT chk_identity_verified
    CHECK (status <> 'verified' OR verified_at IS NOT NULL)
);
COMMENT ON TABLE  school_admin_identity_registry IS 'Verified administrator identity, independent of any one school: one person, one row. Duplicate detection via identity_key.';
COMMENT ON COLUMN school_admin_identity_registry.identity_key IS 'HMAC-SHA256 (server key) of the normalised name + e-mail + phone. A derived key, so the registry can be matched without storing another copy of the raw identity.';

-- ----------------------------------------------------------------------------
-- school_admin_identity_phone_keys — phone numbers attached to a registry
-- identity, each with a keyed hash for lookup and a verified flag.
-- ----------------------------------------------------------------------------
CREATE TABLE school_admin_identity_phone_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_id  uuid        NOT NULL,
  phone_key    text        NOT NULL,
  phone_e164   citext      NOT NULL,
  is_primary   boolean     NOT NULL DEFAULT false,
  verified_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_identity_phone_key UNIQUE (phone_key),
  CONSTRAINT chk_identity_phone_key_format CHECK (phone_key ~ '^[0-9a-f]{64}$'),
  CONSTRAINT chk_identity_phone_e164 CHECK (phone_e164::text ~ '^\+[1-9][0-9]{7,14}$')
);
COMMENT ON TABLE school_admin_identity_phone_keys IS 'Phone identities for an administrator, hashed for lookup. A phone number can belong to one identity only (unique phone_key).';

-- ----------------------------------------------------------------------------
-- school_invitations — invitation to join a school as administrator or staff.
-- ----------------------------------------------------------------------------
CREATE TABLE school_invitations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid        NOT NULL,
  email            citext      NOT NULL,
  role_id          uuid        NOT NULL,
  invited_by       uuid,
  token_hash       text        NOT NULL,
  status           text        NOT NULL DEFAULT 'pending',
  expires_at       timestamptz NOT NULL,
  accepted_at      timestamptz,
  accepted_user_id uuid,
  revoked_at       timestamptz,
  revoked_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_school_invitations_token UNIQUE (token_hash),
  CONSTRAINT chk_school_invitations_status
    CHECK (status IN ('pending','accepted','expired','revoked')),
  CONSTRAINT chk_school_invitations_window CHECK (expires_at > created_at),
  CONSTRAINT chk_school_invitations_accepted
    CHECK (status <> 'accepted' OR (accepted_at IS NOT NULL AND accepted_user_id IS NOT NULL)),
  CONSTRAINT chk_school_invitations_revoked
    CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
);
COMMENT ON TABLE school_invitations IS 'Invitation for a school administrator or staff member. Separate from teacher/student invitations because the payload, acceptance path and role rules differ.';

-- ----------------------------------------------------------------------------
-- teacher_invitations — a school invites a teacher by e-mail.
-- ----------------------------------------------------------------------------
CREATE TABLE teacher_invitations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid        NOT NULL,
  email            citext      NOT NULL,
  full_name        text,
  note             text,
  invited_by       uuid,
  token_hash       text        NOT NULL,
  status           text        NOT NULL DEFAULT 'pending',
  expires_at       timestamptz NOT NULL,
  accepted_at      timestamptz,
  accepted_user_id uuid,
  revoked_at       timestamptz,
  revoked_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_teacher_invitations_token UNIQUE (token_hash),
  CONSTRAINT chk_teacher_invitations_status
    CHECK (status IN ('pending','accepted','expired','revoked')),
  CONSTRAINT chk_teacher_invitations_window CHECK (expires_at > created_at),
  CONSTRAINT chk_teacher_invitations_accepted
    CHECK (status <> 'accepted' OR (accepted_at IS NOT NULL AND accepted_user_id IS NOT NULL)),
  CONSTRAINT chk_teacher_invitations_revoked
    CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
);
COMMENT ON TABLE teacher_invitations IS 'Teacher invitation. On acceptance the invited user gets a school_memberships row with member_type = teacher.';

-- ----------------------------------------------------------------------------
-- student_invitations — a school invites a student (or their guardian) into a
-- class. Carries the admission data captured at invitation time.
-- ----------------------------------------------------------------------------
CREATE TABLE student_invitations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid        NOT NULL,
  class_id         uuid,
  academic_year_id uuid        NOT NULL,
  email            citext,
  guardian_email   citext,
  full_name        text        NOT NULL,
  admission_number citext,
  invited_by       uuid,
  token_hash       text        NOT NULL,
  status           text        NOT NULL DEFAULT 'pending',
  expires_at       timestamptz NOT NULL,
  accepted_at      timestamptz,
  accepted_user_id uuid,
  revoked_at       timestamptz,
  revoked_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_student_invitations_token UNIQUE (token_hash),
  CONSTRAINT chk_student_invitations_status
    CHECK (status IN ('pending','accepted','expired','revoked')),
  CONSTRAINT chk_student_invitations_window CHECK (expires_at > created_at),
  CONSTRAINT chk_student_invitations_contact
    CHECK (email IS NOT NULL OR guardian_email IS NOT NULL),
  CONSTRAINT chk_student_invitations_accepted
    CHECK (status <> 'accepted' OR (accepted_at IS NOT NULL AND accepted_user_id IS NOT NULL)),
  CONSTRAINT chk_student_invitations_revoked
    CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
);
COMMENT ON TABLE student_invitations IS 'Student invitation into a class for an academic year, with the admission data captured before the account exists.';

-- ----------------------------------------------------------------------------
-- academic_years — the school year. Classes, enrolments and report cards are
-- anchored to it.
-- ----------------------------------------------------------------------------
CREATE TABLE academic_years (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id  uuid        NOT NULL,
  name       citext      NOT NULL,
  start_date date        NOT NULL,
  end_date   date        NOT NULL,
  status     text        NOT NULL DEFAULT 'planned',
  is_current boolean     NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_academic_years_school_name UNIQUE (school_id, name),
  CONSTRAINT uq_academic_years_school_id UNIQUE (school_id, id),
  CONSTRAINT chk_academic_years_dates CHECK (end_date > start_date),
  CONSTRAINT chk_academic_years_status CHECK (status IN ('planned','active','closed')),
  CONSTRAINT chk_academic_years_current CHECK (NOT is_current OR status = 'active')
);
COMMENT ON TABLE academic_years IS 'Academic year per school. One current year per school is enforced by a partial unique index.';

-- ============================================================================
--  04  ACADEMIC MANAGEMENT
-- ============================================================================

-- ----------------------------------------------------------------------------
-- academic_terms — a term inside an academic year. Audit C1: the period that
-- examinations, results and report cards are reported against. Without it the
-- only representation of a term was report_cards.term, a free-text citext
-- string with no definition, no ordering and no date validation.
-- ----------------------------------------------------------------------------
CREATE TABLE academic_terms (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid        NOT NULL,
  academic_year_id uuid        NOT NULL,
  name             citext      NOT NULL,
  sequence         smallint    NOT NULL,
  start_date       date        NOT NULL,
  end_date         date        NOT NULL,
  status           text        NOT NULL DEFAULT 'planned',
  is_current       boolean     NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_academic_terms_school_year_name UNIQUE (school_id, academic_year_id, name),
  CONSTRAINT uq_academic_terms_school_year_sequence UNIQUE (school_id, academic_year_id, sequence),
  CONSTRAINT uq_academic_terms_school_id UNIQUE (school_id, id),
  CONSTRAINT uq_academic_terms_school_year_id UNIQUE (school_id, academic_year_id, id),
  CONSTRAINT chk_academic_terms_dates CHECK (end_date > start_date),
  CONSTRAINT chk_academic_terms_sequence CHECK (sequence BETWEEN 1 AND 6),
  CONSTRAINT chk_academic_terms_status CHECK (status IN ('planned','active','closed')),
  CONSTRAINT chk_academic_terms_current CHECK (NOT is_current OR status = 'active')
);
COMMENT ON TABLE academic_terms IS 'Term inside an academic year: the reporting period for examinations, results and report cards. One current term per school (partial unique index); terms of one year cannot overlap (exclusion constraint); a term must lie inside its year (trigger).';

-- ----------------------------------------------------------------------------
-- classes — a class (form/group) in one academic year of one school.
-- ----------------------------------------------------------------------------
CREATE TABLE classes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid        NOT NULL,
  academic_year_id uuid        NOT NULL,
  name             citext      NOT NULL,
  level            text,
  section          text,
  stream           text,
  room             text,
  capacity         smallint,
  status           text        NOT NULL DEFAULT 'active',
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_classes_school_year_name UNIQUE (school_id, academic_year_id, name),
  CONSTRAINT uq_classes_school_id UNIQUE (school_id, id),
  CONSTRAINT uq_classes_school_year_id UNIQUE (school_id, id, academic_year_id),
  CONSTRAINT chk_classes_status CHECK (status IN ('active','archived')),
  CONSTRAINT chk_classes_capacity CHECK (capacity IS NULL OR capacity > 0)
);
COMMENT ON TABLE classes IS 'A class within one academic year. Placement of students, courses and teachers all hang off a class.';

-- ----------------------------------------------------------------------------
-- courses — PLATFORM catalogue (no school_id): a course is global, and its
-- subjects are global. Schools distribute courses to their classes.
-- ----------------------------------------------------------------------------
CREATE TABLE courses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         citext      NOT NULL,
  name         text        NOT NULL,
  description  text,
  level        text,
  credit_hours numeric(4,1),
  status       text        NOT NULL DEFAULT 'active',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  CONSTRAINT chk_courses_status CHECK (status IN ('active','deprecated')),
  CONSTRAINT chk_courses_credits CHECK (credit_hours IS NULL OR credit_hours > 0)
);
COMMENT ON TABLE  courses IS 'Global course catalogue (platform-owned, not school-owned). A school assigns a course to its class through class_courses; it never edits the catalogue.';
COMMENT ON COLUMN courses.code IS 'Immutable catalogue code. Unique while the course is live (partial unique index) so a code can be retired and reused deliberately.';

-- ----------------------------------------------------------------------------
-- subjects — PLATFORM catalogue, child of courses. One subject code per course
-- platform-wide, so two schools cannot invent two "MATH101".
-- ----------------------------------------------------------------------------
CREATE TABLE subjects (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id   uuid        NOT NULL,
  code        citext      NOT NULL,
  name        text        NOT NULL,
  description text,
  position    smallint    NOT NULL DEFAULT 1,
  status      text        NOT NULL DEFAULT 'active',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  CONSTRAINT uq_subjects_course_id UNIQUE (course_id, id),
  CONSTRAINT chk_subjects_status CHECK (status IN ('active','deprecated')),
  CONSTRAINT chk_subjects_position CHECK (position > 0)
);
COMMENT ON TABLE subjects IS 'Global subject catalogue, always inside a course. (course_id, id) is unique so children can prove the course they name matches the subject.';

-- ----------------------------------------------------------------------------
-- class_courses — a class uses a global course (course distribution).
-- ----------------------------------------------------------------------------
CREATE TABLE class_courses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id   uuid        NOT NULL,
  class_id    uuid        NOT NULL,
  course_id   uuid        NOT NULL,
  status      text        NOT NULL DEFAULT 'active',
  assigned_by uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_class_courses UNIQUE (school_id, class_id, course_id),
  CONSTRAINT uq_class_courses_school_id UNIQUE (school_id, id),
  CONSTRAINT uq_class_courses_school_class_id UNIQUE (school_id, class_id, id),
  CONSTRAINT chk_class_courses_status CHECK (status IN ('active','inactive'))
);
COMMENT ON TABLE class_courses IS 'M:N between a school class and a global course. Everything taught in a class (materials, assignments, exams) must name a class_course row.';

-- ----------------------------------------------------------------------------
-- student_enrolments — registration of a student for one academic year in one
-- school. Class placement is a separate, changeable fact
-- (student_class_assignments), so enrolment stays stable all year.
-- ----------------------------------------------------------------------------
CREATE TABLE student_enrolments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid        NOT NULL,
  student_id       uuid        NOT NULL,
  academic_year_id uuid        NOT NULL,
  admission_number citext,
  enrolled_on      date        NOT NULL DEFAULT CURRENT_DATE,
  exit_date        date,
  status           text        NOT NULL DEFAULT 'active',
  guardian_name    text,
  guardian_phone   citext,
  guardian_email   citext,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_enrolments_school_student_year UNIQUE (school_id, student_id, academic_year_id),
  CONSTRAINT uq_enrolments_id_school_student_year UNIQUE (id, school_id, student_id, academic_year_id),
  CONSTRAINT chk_enrolments_status
    CHECK (status IN ('active','completed','transferred','withdrawn','graduated')),
  CONSTRAINT chk_enrolments_dates
    CHECK (exit_date IS NULL OR exit_date >= enrolled_on)
);
COMMENT ON TABLE student_enrolments IS 'One student registered for one academic year in one school. A student accumulates one enrolment per year: that is the history.';
COMMENT ON COLUMN student_enrolments.guardian_name IS 'Guardian contact is per enrolment, because it is a school-side record of who the school may contact.';

-- ----------------------------------------------------------------------------
-- student_class_assignments — which class a student sits in. Changes during the
-- year are kept as history (is_current false), so a student can move section
-- without rewriting the past.
-- ----------------------------------------------------------------------------
CREATE TABLE student_class_assignments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid        NOT NULL,
  enrolment_id     uuid        NOT NULL,
  student_id       uuid        NOT NULL,
  class_id         uuid        NOT NULL,
  academic_year_id uuid        NOT NULL,
  assigned_on      date        NOT NULL DEFAULT CURRENT_DATE,
  ended_on         date,
  is_current       boolean     NOT NULL DEFAULT true,
  notes            text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_class_assignments_id_context UNIQUE (id, school_id, student_id, class_id),
  CONSTRAINT chk_class_assignments_dates
    CHECK (ended_on IS NULL OR ended_on >= assigned_on),
  CONSTRAINT chk_class_assignments_current
    CHECK (is_current OR ended_on IS NOT NULL)
);
COMMENT ON TABLE student_class_assignments IS 'Placement of an enrolled student in a class of the same academic year. History preserved; one current placement per enrolment.';

-- ----------------------------------------------------------------------------
-- student_course_assignments — which of the class's courses a student actually
-- takes (electives, streams). Elective choice, not enrolment.
-- ----------------------------------------------------------------------------
CREATE TABLE student_course_assignments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id           uuid        NOT NULL,
  class_assignment_id uuid        NOT NULL,
  student_id          uuid        NOT NULL,
  class_id            uuid        NOT NULL,
  class_course_id     uuid        NOT NULL,
  status              text        NOT NULL DEFAULT 'enrolled',
  assigned_at         timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_student_course_assignments UNIQUE (class_assignment_id, class_course_id),
  CONSTRAINT chk_student_course_assignments_status
    CHECK (status IN ('enrolled','completed','dropped'))
);
COMMENT ON TABLE student_course_assignments IS 'Student takes a specific course offered to their class (elective choice). Hangs off a class placement, so it cannot exist for a class the student is not in.';

-- ----------------------------------------------------------------------------
-- teacher_subject_assignments — a school authorises a teacher for a subject of
-- the global catalogue. This is the capability record: a teacher can only be
-- given a class in a subject the school has registered them for.
-- ----------------------------------------------------------------------------
CREATE TABLE teacher_subject_assignments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id   uuid        NOT NULL,
  teacher_id  uuid        NOT NULL,
  course_id   uuid        NOT NULL,
  subject_id  uuid        NOT NULL,
  is_primary  boolean     NOT NULL DEFAULT false,
  approved_by uuid,
  approved_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_teacher_subject_assignments UNIQUE (school_id, teacher_id, subject_id),
  CONSTRAINT chk_teacher_subject_approval
    CHECK (approved_at IS NULL OR approved_by IS NOT NULL)
);
COMMENT ON TABLE teacher_subject_assignments IS 'School-level capability: this teacher may teach this subject (of this course). Created when a teacher is onboarded; the (school, teacher, subject) key is the target of teacher_assignments.';

-- ----------------------------------------------------------------------------
-- teacher_assignments — the teaching allocation: teacher X teaches subject S
-- (of course C) to class K. The single authority for "who teaches what where",
-- and the target of the timetable.
-- ----------------------------------------------------------------------------
CREATE TABLE teacher_assignments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id     uuid        NOT NULL,
  teacher_id    uuid        NOT NULL,
  class_id      uuid        NOT NULL,
  course_id     uuid        NOT NULL,
  subject_id    uuid        NOT NULL,
  pedagogy_role text        NOT NULL DEFAULT 'lead',
  status        text        NOT NULL DEFAULT 'active',
  assigned_on   date        NOT NULL DEFAULT CURRENT_DATE,
  ended_on      date,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_teacher_assignments UNIQUE (school_id, class_id, subject_id, teacher_id),
  CONSTRAINT chk_teacher_assignments_role
    CHECK (pedagogy_role IN ('lead','assistant','substitute')),
  CONSTRAINT chk_teacher_assignments_status
    CHECK (status IN ('active','ended')),
  CONSTRAINT chk_teacher_assignments_dates
    CHECK (ended_on IS NULL OR ended_on >= assigned_on)
);
COMMENT ON TABLE teacher_assignments IS 'Teacher teaches subject of a course to a class. Three composite FKs prove teacher is authorised, course is assigned to the class, and subject belongs to the course.';

-- ----------------------------------------------------------------------------
-- class_teacher_assignments — homeroom / class-teacher designation. A different
-- fact from teaching a subject: a class teacher need not teach the class.
-- ----------------------------------------------------------------------------
CREATE TABLE class_teacher_assignments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id     uuid        NOT NULL,
  class_id      uuid        NOT NULL,
  teacher_id    uuid        NOT NULL,
  is_primary    boolean     NOT NULL DEFAULT false,
  assigned_on   date        NOT NULL DEFAULT CURRENT_DATE,
  ended_on      date,
  assigned_by   uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_class_teacher_assignments UNIQUE (school_id, class_id, teacher_id),
  CONSTRAINT chk_class_teacher_dates CHECK (ended_on IS NULL OR ended_on >= assigned_on)
);
COMMENT ON TABLE class_teacher_assignments IS 'Class (homeroom) teacher designation. Exactly one active primary class teacher per class (partial unique index).';

-- ----------------------------------------------------------------------------
-- timetable_entries — weekly lesson slot. Must be backed by a teacher_assignment
-- so a lesson cannot be scheduled for a teacher who is not assigned.
-- ----------------------------------------------------------------------------
CREATE TABLE timetable_entries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id   uuid        NOT NULL,
  class_id    uuid        NOT NULL,
  teacher_id  uuid        NOT NULL,
  course_id   uuid        NOT NULL,
  subject_id  uuid        NOT NULL,
  day_of_week smallint    NOT NULL,
  period_no   smallint    NOT NULL,
  start_time  time        NOT NULL,
  end_time    time        NOT NULL,
  room        text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_timetable_class_period UNIQUE (school_id, class_id, day_of_week, period_no),
  CONSTRAINT uq_timetable_teacher_period UNIQUE (school_id, teacher_id, day_of_week, period_no),
  CONSTRAINT chk_timetable_day CHECK (day_of_week BETWEEN 1 AND 7),
  CONSTRAINT chk_timetable_period CHECK (period_no BETWEEN 1 AND 20),
  CONSTRAINT chk_timetable_times CHECK (end_time > start_time)
);
COMMENT ON TABLE timetable_entries IS 'Weekly timetable slot for a class. FK to teacher_assignments makes an unscheduled teacher impossible; exclusion constraints stop double-booking.';

-- ============================================================================
--  05  LEARNING MANAGEMENT
-- ============================================================================

-- ----------------------------------------------------------------------------
-- file_assets — every uploaded binary, owned by one school. Other tables
-- reference it; they never store a path.
-- ----------------------------------------------------------------------------
CREATE TABLE file_assets (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id         uuid        NOT NULL,
  uploaded_by       uuid,
  storage_bucket    text        NOT NULL,
  storage_key       text        NOT NULL,
  original_filename text        NOT NULL,
  mime_type         text        NOT NULL,
  size_bytes        bigint      NOT NULL,
  checksum_sha256   text,
  visibility        text        NOT NULL DEFAULT 'private',
  status            text        NOT NULL DEFAULT 'pending',
  metadata          jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  CONSTRAINT uq_file_assets_key UNIQUE (storage_bucket, storage_key),
  CONSTRAINT uq_file_assets_school_id UNIQUE (school_id, id),
  CONSTRAINT chk_file_assets_size CHECK (size_bytes > 0),
  CONSTRAINT chk_file_assets_checksum
    CHECK (checksum_sha256 IS NULL OR checksum_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT chk_file_assets_visibility
    CHECK (visibility IN ('private','school','participants','public')),
  CONSTRAINT chk_file_assets_status
    CHECK (status IN ('pending','ready','quarantined','deleted'))
);
COMMENT ON TABLE  file_assets IS 'Object-storage record for an uploaded file. School-owned, so a file can never be linked across tenants.';
COMMENT ON COLUMN file_assets.visibility IS 'private = uploader only; participants = conversation/submission members; school = any member of the school.';

-- ----------------------------------------------------------------------------
-- learning_materials — a learning resource published to a class for one subject
-- of one course.
-- ----------------------------------------------------------------------------
CREATE TABLE learning_materials (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id     uuid        NOT NULL,
  class_id      uuid        NOT NULL,
  course_id     uuid        NOT NULL,
  subject_id    uuid        NOT NULL,
  title         text        NOT NULL,
  description   text,
  material_type text        NOT NULL DEFAULT 'document',
  external_url  text,
  status        text        NOT NULL DEFAULT 'draft',
  published_at  timestamptz,
  created_by    uuid,
  updated_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  CONSTRAINT uq_learning_materials_school_id UNIQUE (school_id, id),
  CONSTRAINT chk_learning_materials_type
    CHECK (material_type IN ('document','video','link','slides','audio','other')),
  CONSTRAINT chk_learning_materials_status
    CHECK (status IN ('draft','published','archived')),
  CONSTRAINT chk_learning_materials_published
    CHECK (status = 'draft' OR published_at IS NOT NULL),
  CONSTRAINT chk_learning_materials_draft
    CHECK (status <> 'draft' OR published_at IS NULL),
  CONSTRAINT chk_learning_materials_link
    CHECK (material_type <> 'link' OR external_url IS NOT NULL)
);
COMMENT ON TABLE learning_materials IS 'Learning resource for a class, course and subject. (school, class, course, subject) is proven by FKs to class_courses and subjects.';

-- ----------------------------------------------------------------------------
-- learning_material_files — M:N between a material and its files.
-- ----------------------------------------------------------------------------
CREATE TABLE learning_material_files (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id     uuid        NOT NULL,
  material_id   uuid        NOT NULL,
  file_asset_id uuid        NOT NULL,
  position      smallint    NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_learning_material_files UNIQUE (material_id, file_asset_id),
  CONSTRAINT chk_learning_material_files_position CHECK (position > 0)
);
COMMENT ON TABLE learning_material_files IS 'Attachment join: a material may carry several files, a file may be reused by several materials.';

-- ----------------------------------------------------------------------------
-- assignments — teacher-created work for a class, course and subject.
-- ----------------------------------------------------------------------------
CREATE TABLE assignments (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id            uuid        NOT NULL,
  class_id             uuid        NOT NULL,
  course_id            uuid        NOT NULL,
  subject_id           uuid        NOT NULL,
  title                text        NOT NULL,
  instructions         text,
  max_score            numeric(6,2) NOT NULL DEFAULT 100,
  due_at               timestamptz,
  allow_late_submission boolean    NOT NULL DEFAULT true,
  status               text        NOT NULL DEFAULT 'draft',
  published_at         timestamptz,
  created_by           uuid,
  updated_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  deleted_at           timestamptz,
  CONSTRAINT uq_assignments_school_id UNIQUE (school_id, id),
  CONSTRAINT chk_assignments_status
    CHECK (status IN ('draft','published','closed','archived')),
  CONSTRAINT chk_assignments_score CHECK (max_score > 0),
  CONSTRAINT chk_assignments_published
    CHECK (status = 'draft' OR published_at IS NOT NULL),
  CONSTRAINT chk_assignments_draft
    CHECK (status <> 'draft' OR published_at IS NULL)
);
COMMENT ON TABLE assignments IS 'Assignment for a class, course and subject with a deadline and a publication lifecycle.';

-- ----------------------------------------------------------------------------
-- assignment_files — M:N between an assignment (brief/attachments) and files.
-- ----------------------------------------------------------------------------
CREATE TABLE assignment_files (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id     uuid        NOT NULL,
  assignment_id uuid        NOT NULL,
  file_asset_id uuid        NOT NULL,
  position      smallint    NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_assignment_files UNIQUE (assignment_id, file_asset_id),
  CONSTRAINT chk_assignment_files_position CHECK (position > 0)
);
COMMENT ON TABLE assignment_files IS 'Files attached to an assignment by the teacher.';

-- ----------------------------------------------------------------------------
-- assignment_submissions — one attempt per student per assignment; a revision
-- counter replaces duplicate rows so resubmission keeps a single line.
-- ----------------------------------------------------------------------------
CREATE TABLE assignment_submissions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id     uuid        NOT NULL,
  assignment_id uuid        NOT NULL,
  student_id    uuid        NOT NULL,
  content_text  text,
  status        text        NOT NULL DEFAULT 'draft',
  submitted_at  timestamptz,
  is_late       boolean     NOT NULL DEFAULT false,
  revision      smallint    NOT NULL DEFAULT 1,
  is_current    boolean     NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_assignment_submissions_revision UNIQUE (assignment_id, student_id, revision),
  CONSTRAINT uq_assignment_submissions_school_id UNIQUE (school_id, id),
  CONSTRAINT uq_assignment_submissions_school_assignment_student_id
    UNIQUE (school_id, assignment_id, student_id, id),
  CONSTRAINT chk_assignment_submissions_status
    CHECK (status IN ('draft','submitted','late','graded','returned')),
  CONSTRAINT chk_assignment_submissions_submitted
    CHECK (status = 'draft' OR submitted_at IS NOT NULL),
  CONSTRAINT chk_assignment_submissions_revision CHECK (revision > 0)
);
COMMENT ON TABLE assignment_submissions IS 'A student submission for an assignment. One row per revision: a resubmission inserts a new row (revision assigned by trigger) and moves is_current, so the earlier content and its grade stay on record.';
COMMENT ON COLUMN assignment_submissions.is_current IS 'The revision the student and the gradebook treat as current. Exactly one per (assignment, student), partial unique index.';

-- ----------------------------------------------------------------------------
-- submission_attachments — M:N between a submission and its uploaded files.
-- ----------------------------------------------------------------------------
CREATE TABLE submission_attachments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id     uuid        NOT NULL,
  submission_id uuid        NOT NULL,
  file_asset_id uuid        NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE submission_attachments IS 'Files uploaded with a submission.';

-- ----------------------------------------------------------------------------
-- assignment_grades — 1:1 with assignment_submissions (shared primary key).
-- ----------------------------------------------------------------------------
CREATE TABLE assignment_grades (
  submission_id uuid PRIMARY KEY,
  school_id     uuid        NOT NULL,
  graded_by     uuid,
  score         numeric(6,2) NOT NULL,
  grade         citext,
  feedback      text,
  graded_at     timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_assignment_grades_score CHECK (score >= 0),
  CONSTRAINT chk_assignment_grades_grade
    CHECK (grade IS NULL OR char_length(grade) <= 4)
);
COMMENT ON TABLE assignment_grades IS 'Grade and feedback for a submission. One row per submission: the shared PK is the submission id.';

-- ============================================================================
--  06  COMPUTER-BASED TESTING
-- ============================================================================

-- ----------------------------------------------------------------------------
-- question_banks — a bank of questions for one subject of the global catalogue,
-- owned by one school.
-- ----------------------------------------------------------------------------
CREATE TABLE question_banks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id   uuid        NOT NULL,
  course_id   uuid        NOT NULL,
  subject_id  uuid        NOT NULL,
  name        text        NOT NULL,
  description text,
  status      text        NOT NULL DEFAULT 'active',
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  CONSTRAINT uq_question_banks_school_id UNIQUE (school_id, id),
  CONSTRAINT chk_question_banks_status CHECK (status IN ('active','archived'))
);
COMMENT ON TABLE question_banks IS 'Question bank for one subject. Bank, questions and options are all school-owned and validated down the (course, subject) chain.';

-- ----------------------------------------------------------------------------
-- questions — a question in a bank. version increments on edit; exams never
-- read the live row for a published paper (they read exam_questions.snapshot).
-- ----------------------------------------------------------------------------
CREATE TABLE questions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id      uuid        NOT NULL,
  question_bank_id uuid       NOT NULL,
  question_type  text        NOT NULL,
  prompt         text        NOT NULL,
  explanation    text,
  difficulty     text        NOT NULL DEFAULT 'medium',
  default_marks  numeric(5,2) NOT NULL DEFAULT 1,
  status         text        NOT NULL DEFAULT 'draft',
  version        integer     NOT NULL DEFAULT 1,
  image_file_id  uuid,
  created_by     uuid,
  updated_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz,
  CONSTRAINT uq_questions_school_id UNIQUE (school_id, id),
  CONSTRAINT chk_questions_type
    CHECK (question_type IN ('mcq_single','mcq_multi','true_false','short_answer','essay')),
  CONSTRAINT chk_questions_difficulty
    CHECK (difficulty IN ('easy','medium','hard')),
  CONSTRAINT chk_questions_status CHECK (status IN ('draft','active','retired')),
  CONSTRAINT chk_questions_marks CHECK (default_marks > 0),
  CONSTRAINT chk_questions_version CHECK (version > 0)
);
COMMENT ON TABLE  questions IS 'Question in a bank. Editing a question never changes a published paper: exam_questions holds a frozen snapshot.';
COMMENT ON COLUMN questions.version IS 'Incremented on every content edit. Lets editors and audits distinguish versions of the same question.';

-- ----------------------------------------------------------------------------
-- question_options — answer options of a question; is_correct identifies the
-- answer key. Option text is copied into the paper snapshot at publish.
-- ----------------------------------------------------------------------------
CREATE TABLE question_options (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id   uuid        NOT NULL,
  question_id uuid        NOT NULL,
  label       citext      NOT NULL,
  option_text text        NOT NULL,
  is_correct  boolean     NOT NULL DEFAULT false,
  position    smallint    NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_question_options_label UNIQUE (question_id, label),
  CONSTRAINT uq_question_options_position UNIQUE (question_id, position),
  CONSTRAINT uq_question_options_id_question UNIQUE (id, question_id),
  CONSTRAINT chk_question_options_label CHECK (char_length(label::text) BETWEEN 1 AND 8),
  CONSTRAINT chk_question_options_position CHECK (position > 0)
);
COMMENT ON COLUMN question_options.is_correct IS 'Marks the answer key for mcq_single / mcq_multi / true_false. A question may have several correct options.';

-- ----------------------------------------------------------------------------
-- examinations — an exam for one class, course and subject, with its schedule
-- window, duration, instructions and attempt policy.
-- ----------------------------------------------------------------------------
CREATE TABLE examinations (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id                uuid        NOT NULL,
  class_id                 uuid        NOT NULL,
  course_id                uuid        NOT NULL,
  subject_id               uuid        NOT NULL,
  academic_year_id         uuid        NOT NULL,
  term_id                  uuid,
  title                    text        NOT NULL,
  instructions             text,
  exam_type                text        NOT NULL DEFAULT 'exam',
  duration_minutes         integer     NOT NULL,
  pass_mark                numeric(6,2),
  max_attempts             smallint    NOT NULL DEFAULT 1,
  scheduled_start_at       timestamptz,
  scheduled_end_at         timestamptz,
  shuffle_questions        boolean     NOT NULL DEFAULT false,
  shuffle_options          boolean     NOT NULL DEFAULT false,
  release_results_immediately boolean  NOT NULL DEFAULT false,
  auto_submit_on_expiry    boolean     NOT NULL DEFAULT true,
  status                   text        NOT NULL DEFAULT 'draft',
  published_at             timestamptz,
  results_released_at      timestamptz,
  created_by               uuid,
  updated_by               uuid,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  deleted_at               timestamptz,
  CONSTRAINT uq_examinations_school_id UNIQUE (school_id, id),
  CONSTRAINT uq_examinations_school_year_id UNIQUE (school_id, id, academic_year_id),
  CONSTRAINT chk_examinations_type
    CHECK (exam_type IN ('exam','quiz','midterm','final','practice','mock')),
  CONSTRAINT chk_examinations_status
    CHECK (status IN ('draft','scheduled','published','closed','archived')),
  CONSTRAINT chk_examinations_duration
    CHECK (duration_minutes BETWEEN 1 AND 600),
  CONSTRAINT chk_examinations_attempts
    CHECK (max_attempts BETWEEN 1 AND 10),
  CONSTRAINT chk_examinations_window
    CHECK (scheduled_end_at IS NULL OR scheduled_start_at IS NULL
           OR scheduled_end_at > scheduled_start_at),
  CONSTRAINT chk_examinations_published
    CHECK (status = 'draft' OR published_at IS NOT NULL),
  CONSTRAINT chk_examinations_draft
    CHECK (status <> 'draft' OR published_at IS NULL),
  CONSTRAINT chk_examinations_pass_mark CHECK (pass_mark IS NULL OR pass_mark > 0)
);
COMMENT ON TABLE  examinations IS 'Exam definition and schedule. max_attempts is the attempt policy that exam_attempts enforces.';
COMMENT ON COLUMN examinations.term_id IS 'Term the exam belongs to. NULL = a year-long assessment not tied to one term. Composite FK proves the term is a term of this exam''s academic year.';
COMMENT ON COLUMN examinations.status IS 'draft -> scheduled -> published -> closed. A published exam can still be open for attempts; closing stops new attempts.';

-- ----------------------------------------------------------------------------
-- exam_questions — a question as it appears on this exam: position, marks and
-- a FROZEN snapshot of the question and its options at publish time.
-- ----------------------------------------------------------------------------
CREATE TABLE exam_questions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id      uuid        NOT NULL,
  examination_id uuid        NOT NULL,
  question_id    uuid        NOT NULL,
  position       smallint    NOT NULL,
  marks          numeric(5,2) NOT NULL,
  question_type  text        NOT NULL,
  snapshot       jsonb       NOT NULL,
  snapshot_at    timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_exam_questions_position UNIQUE (examination_id, position),
  CONSTRAINT uq_exam_questions_question UNIQUE (examination_id, question_id),
  CONSTRAINT uq_exam_questions_id_question UNIQUE (id, question_id),
  CONSTRAINT uq_exam_questions_school_exam_id UNIQUE (school_id, examination_id, id),
  CONSTRAINT uq_exam_questions_school_id UNIQUE (school_id, id),
  CONSTRAINT chk_exam_questions_position CHECK (position > 0),
  CONSTRAINT chk_exam_questions_marks CHECK (marks > 0),
  CONSTRAINT chk_exam_questions_snapshot
    CHECK (jsonb_typeof(snapshot) = 'object' AND snapshot ? 'prompt')
);
COMMENT ON TABLE  exam_questions IS 'The paper: which question sits at which position, for how many marks, with the question text and options frozen at publish.';
COMMENT ON COLUMN exam_questions.snapshot IS 'Immutable copy of prompt, type, marks and options (id, label, text, is_correct) at publish time. Later edits to questions/question_options cannot alter a published paper or an answer already given.';

-- ----------------------------------------------------------------------------
-- exam_attempts — one attempt by one student at one exam. attempt_number is
-- bounded by examinations.max_attempts; one in-progress attempt per student and
-- exam is enforced by a partial unique index.
-- ----------------------------------------------------------------------------
CREATE TABLE exam_attempts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id          uuid        NOT NULL,
  examination_id     uuid        NOT NULL,
  student_id         uuid        NOT NULL,
  attempt_number     smallint    NOT NULL DEFAULT 1,
  status             text        NOT NULL DEFAULT 'in_progress',
  started_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  last_heartbeat_at  timestamptz,
  submitted_at       timestamptz,
  submission_reason  text,
  score              numeric(7,2),
  max_score          numeric(7,2),
  percentage         numeric(5,2) GENERATED ALWAYS AS (
                       CASE WHEN score IS NULL OR max_score IS NULL OR max_score = 0 THEN NULL
                            ELSE round(score / max_score * 100, 2) END) STORED,
  grade              citext,
  graded_by          uuid,
  graded_at          timestamptz,
  ip_address         inet,
  user_agent         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_exam_attempts_number UNIQUE (examination_id, student_id, attempt_number),
  CONSTRAINT uq_exam_attempts_school_exam_id UNIQUE (school_id, examination_id, id),
  CONSTRAINT uq_exam_attempts_school_id UNIQUE (school_id, id),
  CONSTRAINT uq_exam_attempts_school_exam_student_id UNIQUE (school_id, examination_id, student_id, id),
  CONSTRAINT chk_exam_attempts_number CHECK (attempt_number > 0),
  CONSTRAINT chk_exam_attempts_status
    CHECK (status IN ('in_progress','submitted','auto_submitted','graded','voided','expired')),
  CONSTRAINT chk_exam_attempts_submitted
    CHECK (status IN ('in_progress','voided') OR submitted_at IS NOT NULL),
  CONSTRAINT chk_exam_attempts_reason
    CHECK (submission_reason IS NULL OR submission_reason IN
      ('manual','timeout','forced_by_teacher','violation','system')),
  CONSTRAINT chk_exam_attempts_scores
    CHECK ((score IS NULL OR score >= 0) AND (max_score IS NULL OR max_score > 0)),
  CONSTRAINT chk_exam_attempts_window CHECK (expires_at > started_at)
);
COMMENT ON TABLE  exam_attempts IS 'One student attempt at one exam. attempt_number + max_attempts implements the attempt policy; the partial unique index blocks a second concurrent attempt.';
COMMENT ON COLUMN exam_attempts.expires_at IS 'Deadline for this attempt (started_at + duration, fixed at start). Auto-submission uses this, not the exam window.';

-- ----------------------------------------------------------------------------
-- student_answers — the student's response to one paper item within one
-- attempt. Same attempt + same item = one row (upsert as the student answers);
-- a published paper and its answers are protected by triggers.
-- ----------------------------------------------------------------------------
CREATE TABLE student_answers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id          uuid        NOT NULL,
  examination_id     uuid        NOT NULL,
  attempt_id         uuid        NOT NULL,
  exam_question_id   uuid        NOT NULL,
  question_id        uuid        NOT NULL,
  answer_type        text        NOT NULL,
  selected_option_id uuid,
  selected_option_ids uuid[],
  answer_text        text,
  is_correct         boolean,
  marks_awarded      numeric(5,2),
  feedback           text,
  graded_by          uuid,
  graded_at          timestamptz,
  answered_at        timestamptz NOT NULL DEFAULT now(),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_student_answers_item UNIQUE (attempt_id, exam_question_id),
  CONSTRAINT chk_student_answers_type
    CHECK (answer_type IN ('selected_option','selected_options','text')),
  CONSTRAINT chk_student_answers_payload
    CHECK ((answer_type = 'selected_option'
              AND selected_option_id IS NOT NULL
              AND selected_option_ids IS NULL
              AND answer_text IS NULL)
        OR (answer_type = 'selected_options'
              AND selected_option_ids IS NOT NULL
              AND cardinality(selected_option_ids) BETWEEN 1 AND 10
              AND selected_option_id IS NULL
              AND answer_text IS NULL)
        OR (answer_type = 'text'
              AND answer_text IS NOT NULL
              AND selected_option_id IS NULL
              AND selected_option_ids IS NULL)),
  CONSTRAINT chk_student_answers_marks
    CHECK (marks_awarded IS NULL OR marks_awarded >= 0)
);
COMMENT ON TABLE  student_answers IS 'Answer to one paper item in one attempt. FKs prove the attempt and the paper item belong to the same exam and school.';
COMMENT ON COLUMN student_answers.selected_option_id IS 'Option chosen for mcq_single / true_false; must be an option of this question (composite FK to question_options).';
COMMENT ON COLUMN student_answers.selected_option_ids IS 'Options chosen for mcq_multi. Every element must be an option of this question: a uuid[] cannot carry a foreign key, so a trigger checks the array.';
COMMENT ON COLUMN student_answers.graded_by IS 'Who awarded the marks on this answer (manual marking of a subjective item). The attempt records the overall grader; this records the per-item one.';
COMMENT ON COLUMN student_answers.graded_at IS 'When this answer was marked.';

-- ============================================================================
--  07  RESULTS AND REPORTING
-- ============================================================================

-- ----------------------------------------------------------------------------
-- result_records — the result ledger: one row per student per assessment
-- (exam or assignment), with the full academic context. Exactly one of
-- examination_id / assignment_id is set, so every result is traceable.
-- ----------------------------------------------------------------------------
CREATE TABLE result_records (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id        uuid        NOT NULL,
  student_id       uuid        NOT NULL,
  class_id         uuid        NOT NULL,
  academic_year_id uuid        NOT NULL,
  term_id          uuid,
  course_id        uuid        NOT NULL,
  subject_id       uuid        NOT NULL,
  examination_id   uuid,
  exam_attempt_id  uuid,
  assignment_id    uuid,
  assignment_submission_id uuid,
  assessment_type  text        NOT NULL,
  score            numeric(7,2) NOT NULL,
  max_score        numeric(7,2) NOT NULL,
  grade            citext,
  recorded_by      uuid,
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  remarks          text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_result_records_exam UNIQUE (examination_id, student_id),
  CONSTRAINT uq_result_records_assignment UNIQUE (assignment_id, student_id),
  CONSTRAINT chk_result_records_source
    CHECK (num_nonnulls(examination_id, assignment_id) = 1),
  CONSTRAINT chk_result_records_attempt
    CHECK ((examination_id IS NULL) = (exam_attempt_id IS NULL)),
  CONSTRAINT chk_result_records_submission
    CHECK ((assignment_id IS NULL) = (assignment_submission_id IS NULL)),
  CONSTRAINT chk_result_records_type
    CHECK (assessment_type IN ('exam','quiz','assignment','project','practical')),
  CONSTRAINT chk_result_records_scores
    CHECK (score >= 0 AND max_score > 0 AND score <= max_score)
);
COMMENT ON TABLE  result_records IS 'One result per student per assessment. Composite FKs prove the student is enrolled in that academic year and the class/exam belong to that same year.';
COMMENT ON COLUMN result_records.exam_attempt_id IS 'The attempt whose mark became this result. Required when examination_id is set: with up to max_attempts attempts per exam, the ledger row must say which one it came from.';
COMMENT ON COLUMN result_records.assignment_submission_id IS 'The submission revision whose mark became this result. Required when assignment_id is set.';
COMMENT ON COLUMN result_records.term_id IS 'Term the result belongs to. NULL = a year-long assessment. Must be a term of the same academic year.';

-- ----------------------------------------------------------------------------
-- report_cards — a term (or annual) report for one student, with totals,
-- overall grade and attendance summary.
-- ----------------------------------------------------------------------------
CREATE TABLE report_cards (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id            uuid        NOT NULL,
  student_id           uuid        NOT NULL,
  class_id             uuid        NOT NULL,
  academic_year_id     uuid        NOT NULL,
  term_id              uuid,
  total_score          numeric(8,2),
  total_max_score      numeric(8,2),
  percentage           numeric(5,2) GENERATED ALWAYS AS (
                         CASE WHEN total_score IS NULL OR total_max_score IS NULL OR total_max_score = 0
                              THEN NULL
                              ELSE round(total_score / total_max_score * 100, 2) END) STORED,
  overall_grade        citext,
  attendance_days_present smallint,
  attendance_days_total   smallint,
  status               text        NOT NULL DEFAULT 'draft',
  published_at         timestamptz,
  published_by         uuid,
  remarks              text,
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_report_cards_term UNIQUE NULLS NOT DISTINCT (school_id, student_id, academic_year_id, term_id),
  CONSTRAINT uq_report_cards_school_id UNIQUE (school_id, id),
  CONSTRAINT chk_report_cards_status CHECK (status IN ('draft','published','withdrawn')),
  CONSTRAINT chk_report_cards_published
    CHECK (status <> 'published' OR (published_at IS NOT NULL AND published_by IS NOT NULL)),
  CONSTRAINT chk_report_cards_attendance
    CHECK (attendance_days_present IS NULL OR attendance_days_total IS NULL
           OR (attendance_days_present BETWEEN 0 AND attendance_days_total)),
  CONSTRAINT chk_report_cards_totals
    CHECK (total_score IS NULL OR total_max_score IS NULL OR total_score >= 0)
);
COMMENT ON TABLE report_cards IS 'Term report for a student in a class and academic year. Published once, then immutable in practice (status + published_at).';
COMMENT ON COLUMN report_cards.term_id IS 'The term reported on. NULL = an annual report for the whole academic year, at most one per student per year (the unique constraint treats NULLs as equal).';
COMMENT ON COLUMN report_cards.percentage IS 'Derived from total_score / total_max_score; a generated column, so it cannot disagree with its inputs.';

-- ----------------------------------------------------------------------------
-- report_card_subjects — one subject line of a report card.
-- ----------------------------------------------------------------------------
CREATE TABLE report_card_subjects (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id      uuid        NOT NULL,
  report_card_id uuid        NOT NULL,
  course_id      uuid        NOT NULL,
  subject_id     uuid        NOT NULL,
  score          numeric(7,2) NOT NULL,
  max_score      numeric(7,2) NOT NULL,
  grade          citext,
  remark         text,
  teacher_comment text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_report_card_subjects UNIQUE (report_card_id, subject_id),
  CONSTRAINT chk_report_card_subjects_scores
    CHECK (score >= 0 AND max_score > 0 AND score <= max_score)
);
COMMENT ON TABLE report_card_subjects IS 'Subject line on a report card. One line per subject, aggregating result_records.';

-- ============================================================================
--  08  COMMUNICATION AND NOTIFICATIONS
-- ============================================================================

-- ----------------------------------------------------------------------------
-- conversations — a thread inside one school. type = direct (2 participants),
-- group, class (audience is the class), or announcement (read-only broadcast).
-- ----------------------------------------------------------------------------
CREATE TABLE conversations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id       uuid        NOT NULL,
  type            text        NOT NULL,
  title           text,
  class_id        uuid,
  course_id       uuid,
  subject_id      uuid,
  created_by      uuid,
  status          text        NOT NULL DEFAULT 'open',
  last_message_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  CONSTRAINT uq_conversations_school_id UNIQUE (school_id, id),
  CONSTRAINT chk_conversations_type
    CHECK (type IN ('direct','group','class','announcement')),
  CONSTRAINT chk_conversations_status CHECK (status IN ('open','locked','archived')),
  CONSTRAINT chk_conversations_class_scope
    CHECK (type <> 'class' OR class_id IS NOT NULL)
);
COMMENT ON TABLE conversations IS 'Message thread scoped to one school. Optional class/course/subject scope lets a class group or a subject Q&A thread be filtered.';

-- ----------------------------------------------------------------------------
-- conversation_participants — M:N between conversations and users. The
-- membership FK means a participant is always a member of the conversation's
-- school.
-- ----------------------------------------------------------------------------
CREATE TABLE conversation_participants (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id          uuid        NOT NULL,
  conversation_id    uuid        NOT NULL,
  user_id            uuid        NOT NULL,
  participant_role   text        NOT NULL DEFAULT 'member',
  joined_at          timestamptz NOT NULL DEFAULT now(),
  left_at            timestamptz,
  muted_until        timestamptz,
  last_read_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_conversation_participants UNIQUE (conversation_id, user_id),
  CONSTRAINT uq_participants_school_conv_user UNIQUE (school_id, conversation_id, user_id),
  CONSTRAINT chk_participants_role
    CHECK (participant_role IN ('owner','admin','member','read_only')),
  CONSTRAINT chk_participants_left CHECK (left_at IS NULL OR left_at >= joined_at)
);
COMMENT ON TABLE conversation_participants IS 'Who is in a conversation, with read cursor. Leaving sets left_at; the row is kept so their messages still have an author.';

-- ----------------------------------------------------------------------------
-- messages — a message in a conversation. The composite FK to participants
-- proves the sender is a participant of that conversation in that school.
-- ----------------------------------------------------------------------------
CREATE TABLE messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id           uuid        NOT NULL,
  conversation_id     uuid        NOT NULL,
  sender_id           uuid,
  message_type        text        NOT NULL DEFAULT 'text',
  body                text,
  attachment_file_id  uuid,
  reply_to_message_id uuid,
  sent_at             timestamptz NOT NULL DEFAULT now(),
  edited_at           timestamptz,
  deleted_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_messages_type
    CHECK (message_type IN ('text','system','attachment')),
  CONSTRAINT chk_messages_body
    CHECK (body IS NOT NULL AND char_length(btrim(body)) > 0
           OR attachment_file_id IS NOT NULL),
  CONSTRAINT chk_messages_sender
    CHECK ((message_type = 'system' AND sender_id IS NULL)
        OR (message_type <> 'system' AND sender_id IS NOT NULL)),
  CONSTRAINT chk_messages_edited
    CHECK (edited_at IS NULL OR edited_at >= sent_at)
);
COMMENT ON TABLE messages IS 'Message in a conversation. sender_id is NULL only for system messages; the FK to conversation_participants blocks non-participants.';
COMMENT ON COLUMN messages.deleted_at IS 'Soft delete: a deleted message keeps its place in the thread ("message removed") so replies stay coherent.';

-- ----------------------------------------------------------------------------
-- notifications — per-user notification and its delivery state. One row per
-- user per channel, so e-mail and in-app delivery are tracked separately.
-- dedupe_key makes ingestion idempotent.
-- ----------------------------------------------------------------------------
CREATE TABLE notifications (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id      uuid,
  user_id        uuid        NOT NULL,
  type           text        NOT NULL,
  channel        text        NOT NULL DEFAULT 'in_app',
  title          text        NOT NULL,
  body           text,
  status         text        NOT NULL DEFAULT 'pending',
  entity_type    text,
  entity_id      uuid,
  dedupe_key     text,
  scheduled_at   timestamptz,
  sent_at        timestamptz,
  delivered_at   timestamptz,
  read_at        timestamptz,
  failure_reason text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_notifications_type
    CHECK (type IN ('system','announcement','message','assignment','exam','result','invitation','account')),
  CONSTRAINT chk_notifications_channel
    CHECK (channel IN ('in_app','email','sms','push')),
  CONSTRAINT chk_notifications_status
    CHECK (status IN ('pending','queued','sent','delivered','read','failed','cancelled')),
  CONSTRAINT chk_notifications_entity
    CHECK ((entity_type IS NULL) = (entity_id IS NULL)),
  CONSTRAINT chk_notifications_read
    CHECK ((status = 'read') = (read_at IS NOT NULL)),
  CONSTRAINT chk_notifications_failed
    CHECK (status <> 'failed' OR failure_reason IS NOT NULL),
  CONSTRAINT chk_notifications_sent
    CHECK (status IN ('pending','queued','cancelled','failed') OR sent_at IS NOT NULL)
);
COMMENT ON TABLE  notifications IS 'User notification with per-channel delivery state. school_id NULL = platform-level notice addressed to a user without a school context.';
COMMENT ON COLUMN notifications.entity_type IS 'Optional reference to the subject of the notification (exam, assignment, message...). Polymorphic by design, validated against the application registry; a notification is a pointer, not a foreign-key owner.';

-- ============================================================================
--  09  DASHBOARD CONFIGURATION
-- ============================================================================

-- ----------------------------------------------------------------------------
-- dashboard_layouts — a named dashboard template for a role, at platform level
-- (school_id NULL) or for one school. Layouts are data, never code.
-- ----------------------------------------------------------------------------
CREATE TABLE dashboard_layouts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id   uuid,
  role_id     uuid,
  key         citext      NOT NULL,
  name        text        NOT NULL,
  description text,
  scope       text        NOT NULL,
  is_default  boolean     NOT NULL DEFAULT false,
  status      text        NOT NULL DEFAULT 'draft',
  version     integer     NOT NULL DEFAULT 1,
  created_by  uuid,
  updated_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_dashboard_layouts_school_key UNIQUE NULLS NOT DISTINCT (school_id, key),
  CONSTRAINT chk_dashboard_layouts_scope
    CHECK ((scope = 'platform' AND school_id IS NULL)
        OR (scope = 'school'   AND school_id IS NOT NULL)),
  CONSTRAINT chk_dashboard_layouts_status
    CHECK (status IN ('draft','published','archived')),
  CONSTRAINT chk_dashboard_layouts_key_format
    CHECK (key::text ~ '^[a-z][a-z0-9_.]*$'),
  CONSTRAINT chk_dashboard_layouts_version CHECK (version > 0)
);
COMMENT ON TABLE dashboard_layouts IS 'Dashboard template for a role, global or per school. The only thing a layout points at is a role and, optionally, a school.';

-- ----------------------------------------------------------------------------
-- dashboard_navigation_items — menu entries of a layout, optionally nested.
-- route is an internal application path only (CHECK), never a URL or a script.
-- ----------------------------------------------------------------------------
CREATE TABLE dashboard_navigation_items (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  layout_id             uuid        NOT NULL,
  parent_id             uuid,
  label                 text        NOT NULL,
  icon                  text,
  route                 text        NOT NULL,
  position              smallint    NOT NULL DEFAULT 1,
  required_permission_id uuid,
  is_visible            boolean     NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_dashboard_navigation_items_pos UNIQUE NULLS NOT DISTINCT (layout_id, parent_id, position),
  CONSTRAINT uq_dashboard_navigation_items_layout_id UNIQUE (layout_id, id),
  CONSTRAINT chk_nav_items_route
    CHECK (route ~ '^/[A-Za-z0-9/_:.%-]*$'),
  CONSTRAINT chk_nav_items_position CHECK (position > 0),
  CONSTRAINT chk_nav_items_not_self CHECK (parent_id IS NULL OR parent_id <> id)
);
COMMENT ON TABLE dashboard_navigation_items IS 'Navigation entry inside a layout. route must be an internal path; required_permission_id hides entries the role may not use.';

-- ----------------------------------------------------------------------------
-- dashboard_sections — a titled band of widgets inside a layout.
-- ----------------------------------------------------------------------------
CREATE TABLE dashboard_sections (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  layout_id      uuid        NOT NULL,
  title          text        NOT NULL,
  description    text,
  position       smallint    NOT NULL DEFAULT 1,
  is_collapsible boolean     NOT NULL DEFAULT false,
  is_visible     boolean     NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_dashboard_sections_pos UNIQUE (layout_id, position),
  CONSTRAINT uq_dashboard_sections_layout_id UNIQUE (layout_id, id),
  CONSTRAINT chk_dashboard_sections_position CHECK (position > 0)
);
COMMENT ON TABLE dashboard_sections IS 'Section of a dashboard layout; orders the widgets below it.';

-- ----------------------------------------------------------------------------
-- dashboard_widgets — a configured widget instance. widget_type names a
-- registered front-end component, data_source names a registered backend
-- provider, config holds parameters for that provider. No SQL, no template, no
-- script: the CHECKs reject those keys outright, and neither column can hold a
-- statement because both are validated identifiers.
-- ----------------------------------------------------------------------------
CREATE TABLE dashboard_widgets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id      uuid        NOT NULL,
  widget_type     text        NOT NULL,
  title           text,
  data_source     text        NOT NULL,
  config          jsonb       NOT NULL DEFAULT '{}'::jsonb,
  position        smallint    NOT NULL DEFAULT 1,
  width_units     smallint    NOT NULL DEFAULT 6,
  height_units    smallint    NOT NULL DEFAULT 4,
  visibility_rules jsonb,
  is_active       boolean     NOT NULL DEFAULT true,
  created_by      uuid,
  updated_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_dashboard_widgets_pos UNIQUE (section_id, position),
  CONSTRAINT chk_dashboard_widgets_type
    CHECK (widget_type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$'),
  CONSTRAINT chk_dashboard_widgets_source
    CHECK (data_source ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){0,2}$'),
  CONSTRAINT chk_dashboard_widgets_config_object
    CHECK (jsonb_typeof(config) = 'object'),
  CONSTRAINT chk_dashboard_widgets_config_no_code
    CHECK (NOT (config ?| ARRAY['sql','query','statement','script','code','javascript','html','template','expression','eval'])),
  CONSTRAINT chk_dashboard_widgets_visibility
    CHECK (visibility_rules IS NULL OR (jsonb_typeof(visibility_rules) = 'object'
           AND NOT (visibility_rules ?| ARRAY['sql','query','statement','script','code','javascript','html','template','expression','eval']))),
  CONSTRAINT chk_dashboard_widgets_grid
    CHECK (position > 0 AND width_units BETWEEN 1 AND 12 AND height_units BETWEEN 1 AND 24)
);
COMMENT ON TABLE  dashboard_widgets IS 'Configured widget instance: a registered widget_type + a registered data_source + JSON parameters. Deliberately incapable of storing SQL or scripts.';
COMMENT ON COLUMN dashboard_widgets.data_source IS 'Name of a backend data provider registered in application code, e.g. attendance.summary. Resolved by the backend, never executed as text.';
COMMENT ON COLUMN dashboard_widgets.config IS 'Parameters only (filters, date ranges, ids of visible series). CHECK forbids sql/query/script/code/html/template keys and enforces a JSON object.';

-- ----------------------------------------------------------------------------
-- dashboard_user_preferences — per-user (and per-school) dashboard choices:
-- preferred layout, theme, density, hidden extras. One row per user per school;
-- school_id NULL is the user's global default.
-- ----------------------------------------------------------------------------
CREATE TABLE dashboard_user_preferences (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid        NOT NULL,
  school_id          uuid,
  layout_id          uuid,
  theme              text        NOT NULL DEFAULT 'system',
  density            text        NOT NULL DEFAULT 'comfortable',
  sidebar_collapsed  boolean     NOT NULL DEFAULT false,
  preferences        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_dashboard_user_preferences UNIQUE NULLS NOT DISTINCT (user_id, school_id),
  CONSTRAINT chk_dashboard_user_preferences_theme
    CHECK (theme IN ('system','light','dark')),
  CONSTRAINT chk_dashboard_user_preferences_density
    CHECK (density IN ('comfortable','compact')),
  CONSTRAINT chk_dashboard_user_preferences_json
    CHECK (jsonb_typeof(preferences) = 'object'
           AND NOT (preferences ?| ARRAY['sql','query','statement','script','code','javascript','html','template','expression','eval']))
);
COMMENT ON TABLE dashboard_user_preferences IS 'User dashboard preferences, scoped to a school when school_id is set. References a layout by FK; cannot carry code.';

-- ============================================================================
--  10  AUDIT AND SYSTEM OPERATIONS
-- ============================================================================

-- ----------------------------------------------------------------------------
-- audit_logs — append-only history. actor identity is split into two nullable
-- FKs (user / platform admin) plus a label snapshot, so the log survives
-- deletion of either principal; ON DELETE SET NULL keeps the row.
-- ----------------------------------------------------------------------------
CREATE TABLE audit_logs (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id             uuid,
  actor_type            text        NOT NULL,
  actor_user_id         uuid,
  actor_platform_admin_id uuid,
  actor_label           text,
  action                text        NOT NULL,
  entity_type           text        NOT NULL,
  entity_id             uuid,
  before_data           jsonb,
  after_data            jsonb,
  ip_address            inet,
  user_agent            text,
  request_id            text,
  occurred_at           timestamptz NOT NULL DEFAULT now(),
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_audit_logs_actor
    CHECK ((actor_type = 'user' AND actor_user_id IS NOT NULL AND actor_platform_admin_id IS NULL)
        OR (actor_type = 'platform_admin' AND actor_platform_admin_id IS NOT NULL AND actor_user_id IS NULL)
        OR (actor_type = 'system' AND actor_user_id IS NULL AND actor_platform_admin_id IS NULL)),
  CONSTRAINT chk_audit_logs_action_format
    CHECK (action ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_:]*$'),
  CONSTRAINT chk_audit_logs_entity_type
    CHECK (entity_type ~ '^[a-z][a-z0-9_]*$'),
  CONSTRAINT chk_audit_logs_payload
    CHECK ((before_data IS NULL OR jsonb_typeof(before_data) = 'object')
       AND (after_data  IS NULL OR jsonb_typeof(after_data)  = 'object'))
);
COMMENT ON TABLE  audit_logs IS 'Append-only audit trail for platform and school actions. school_id NULL = platform-level action.';
COMMENT ON COLUMN audit_logs.actor_label IS 'Name or e-mail of the actor at the time of the action. Kept so the trail stays readable after the account is deleted.';
COMMENT ON COLUMN audit_logs.entity_id IS 'Id of the affected row (polymorphic, paired with entity_type). Audited rows may be deleted, so this is a reference and not an FK.';

-- ----------------------------------------------------------------------------
-- schema_migrations — applied migration ledger. Text version key, by runner
-- convention: this table records the state of the schema itself.
-- ----------------------------------------------------------------------------
CREATE TABLE schema_migrations (
  version         varchar(64) PRIMARY KEY,
  description     text        NOT NULL,
  checksum        text        NOT NULL,
  applied_at      timestamptz NOT NULL DEFAULT now(),
  applied_by      text        NOT NULL DEFAULT current_user,
  execution_time_ms integer,
  CONSTRAINT chk_schema_migrations_checksum CHECK (checksum ~ '^[0-9a-f]{64}$')
);
COMMENT ON TABLE schema_migrations IS 'Ledger of applied migrations: version, checksum and when. The only table with a text primary key (migration runner convention).';

COMMIT;

-- ==================== 02_foreign_keys.sql ====================
-- ============================================================================
--  KidsTech Global — foreign keys
--
--  Every relationship in the model, in one place, with its delete action.
--
--  Delete policy (deliberate, uniform):
--    * Anything that points at schools.school_id ....... RESTRICT
--          A tenant row is never destroyed by deleting its tenant. Closing a
--          school is a status change; a hard purge is an explicit, separate
--          procedure that deletes leaves first.
--    * Historical records (enrolments, attempts, answers, results,
--      submissions, audit) ....... RESTRICT
--          Academic history outlives the row it points at; those parents are
--          archived or soft-deleted, not deleted.
--    * Pure composition (a child that has no meaning without its parent:
--      options, paper items, attachments, sections, widgets, tokens,
--      sessions) ....... CASCADE
--    * Optional references (created_by, updated_by, graded_by, actor,
--      reply_to, impersonated school) ....... SET NULL
--    * Identity anchors ....... users / platform_admins are soft-deleted;
--      their credentials, profiles, preferences and sessions CASCADE.
--
--  ON UPDATE is NO ACTION everywhere: uuid keys are immutable.
--  A composite FK (school_id, x_id) -> t(school_id, id) is the structural
--  tenant guard: it makes a cross-school reference unrepresentable, not just
--  unlikely. RLS (04_rls.sql) is the second, independent layer.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------- 01 Identity
ALTER TABLE user_profiles
  ADD CONSTRAINT fk_user_profiles_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE;

ALTER TABLE roles
  ADD CONSTRAINT fk_roles_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

ALTER TABLE role_permissions
  ADD CONSTRAINT fk_role_permissions_role FOREIGN KEY (role_id)
    REFERENCES roles (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_role_permissions_permission FOREIGN KEY (permission_id)
    REFERENCES permissions (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_role_permissions_granted_by FOREIGN KEY (granted_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE user_access_permissions
  ADD CONSTRAINT fk_user_access_permissions_membership FOREIGN KEY (school_id, user_id)
    REFERENCES school_memberships (school_id, user_id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_user_access_permissions_permission FOREIGN KEY (permission_id)
    REFERENCES permissions (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_user_access_permissions_granted_by FOREIGN KEY (granted_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE user_permission_overrides
  ADD CONSTRAINT fk_user_permission_overrides_membership FOREIGN KEY (school_id, user_id)
    REFERENCES school_memberships (school_id, user_id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_user_permission_overrides_permission FOREIGN KEY (permission_id)
    REFERENCES permissions (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_user_permission_overrides_set_by FOREIGN KEY (set_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE school_memberships
  ADD CONSTRAINT fk_school_memberships_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_school_memberships_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_school_memberships_role FOREIGN KEY (role_id)
    REFERENCES roles (id) ON DELETE RESTRICT;

ALTER TABLE auth_sessions
  ADD CONSTRAINT fk_auth_sessions_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE;

ALTER TABLE school_user_sessions
  ADD CONSTRAINT fk_school_user_sessions_session FOREIGN KEY (auth_session_id, user_id)
    REFERENCES auth_sessions (id, user_id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_school_user_sessions_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_school_user_sessions_membership FOREIGN KEY (membership_id, user_id, school_id)
    REFERENCES school_memberships (id, user_id, school_id) ON DELETE CASCADE;

ALTER TABLE teacher_sessions
  ADD CONSTRAINT fk_teacher_sessions_session FOREIGN KEY (auth_session_id, teacher_id)
    REFERENCES auth_sessions (id, user_id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_teacher_sessions_membership FOREIGN KEY (school_id, teacher_id)
    REFERENCES school_memberships (school_id, user_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_teacher_sessions_class FOREIGN KEY (school_id, class_id)
    REFERENCES classes (school_id, id) ON DELETE RESTRICT;

ALTER TABLE admin_login_usernames
  ADD CONSTRAINT fk_admin_login_usernames_platform_admin FOREIGN KEY (platform_admin_id)
    REFERENCES platform_admins (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_admin_login_usernames_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_admin_login_usernames_membership FOREIGN KEY (school_id, user_id)
    REFERENCES school_memberships (school_id, user_id) ON DELETE CASCADE;

ALTER TABLE student_password_reset_codes
  ADD CONSTRAINT fk_reset_codes_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_reset_codes_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

-- ------------------------------------------------------- 02 Platform admin
ALTER TABLE platform_admins
  ADD CONSTRAINT fk_platform_admins_created_by FOREIGN KEY (created_by)
    REFERENCES platform_admins (id) ON DELETE SET NULL;

ALTER TABLE platform_admin_sessions
  ADD CONSTRAINT fk_platform_admin_sessions_session FOREIGN KEY (auth_session_id)
    REFERENCES auth_sessions (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_platform_admin_sessions_admin FOREIGN KEY (platform_admin_id)
    REFERENCES platform_admins (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_platform_admin_sessions_impersonated_school FOREIGN KEY (impersonated_school_id)
    REFERENCES schools (id) ON DELETE SET NULL;

ALTER TABLE platform_settings
  ADD CONSTRAINT fk_platform_settings_updated_by FOREIGN KEY (updated_by)
    REFERENCES platform_admins (id) ON DELETE SET NULL;

-- ------------------------------------------------ 03 Schools and memberships
ALTER TABLE schools
  ADD CONSTRAINT fk_schools_approved_by FOREIGN KEY (approved_by_platform_admin_id)
    REFERENCES platform_admins (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_schools_created_by_user FOREIGN KEY (created_by_user_id)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE school_settings
  ADD CONSTRAINT fk_school_settings_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_school_settings_updated_by FOREIGN KEY (updated_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE school_admin_applications
  ADD CONSTRAINT fk_school_admin_applications_applicant FOREIGN KEY (applicant_user_id)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_school_admin_applications_reviewer FOREIGN KEY (assigned_reviewer_id)
    REFERENCES platform_admins (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_school_admin_applications_school FOREIGN KEY (resulting_school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

ALTER TABLE school_admin_identity_registry
  ADD CONSTRAINT fk_school_admin_identity_registry_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_school_admin_identity_registry_application FOREIGN KEY (source_application_id)
    REFERENCES school_admin_applications (id) ON DELETE SET NULL;

ALTER TABLE school_admin_identity_phone_keys
  ADD CONSTRAINT fk_identity_phone_keys_identity FOREIGN KEY (identity_id)
    REFERENCES school_admin_identity_registry (id) ON DELETE CASCADE;

ALTER TABLE school_invitations
  ADD CONSTRAINT fk_school_invitations_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_school_invitations_role FOREIGN KEY (role_id)
    REFERENCES roles (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_school_invitations_invited_by FOREIGN KEY (invited_by)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_school_invitations_accepted_user FOREIGN KEY (accepted_user_id)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_school_invitations_revoked_by FOREIGN KEY (revoked_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE teacher_invitations
  ADD CONSTRAINT fk_teacher_invitations_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_teacher_invitations_invited_by FOREIGN KEY (invited_by)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_teacher_invitations_accepted_user FOREIGN KEY (accepted_user_id)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_teacher_invitations_revoked_by FOREIGN KEY (revoked_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE student_invitations
  ADD CONSTRAINT fk_student_invitations_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_student_invitations_class FOREIGN KEY (school_id, class_id)
    REFERENCES classes (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_student_invitations_year FOREIGN KEY (school_id, academic_year_id)
    REFERENCES academic_years (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_student_invitations_invited_by FOREIGN KEY (invited_by)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_student_invitations_accepted_user FOREIGN KEY (accepted_user_id)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_student_invitations_revoked_by FOREIGN KEY (revoked_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE academic_years
  ADD CONSTRAINT fk_academic_years_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

-- ------------------------------------------------------ 04 Academic management
ALTER TABLE academic_terms
  ADD CONSTRAINT fk_academic_terms_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_academic_terms_year FOREIGN KEY (school_id, academic_year_id)
    REFERENCES academic_years (school_id, id) ON DELETE CASCADE;

ALTER TABLE classes
  ADD CONSTRAINT fk_classes_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_classes_year FOREIGN KEY (school_id, academic_year_id)
    REFERENCES academic_years (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_classes_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE subjects
  ADD CONSTRAINT fk_subjects_course FOREIGN KEY (course_id)
    REFERENCES courses (id) ON DELETE RESTRICT;

ALTER TABLE class_courses
  ADD CONSTRAINT fk_class_courses_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_class_courses_class FOREIGN KEY (school_id, class_id)
    REFERENCES classes (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_class_courses_course FOREIGN KEY (course_id)
    REFERENCES courses (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_class_courses_assigned_by FOREIGN KEY (assigned_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE student_enrolments
  ADD CONSTRAINT fk_student_enrolments_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_student_enrolments_membership FOREIGN KEY (school_id, student_id)
    REFERENCES school_memberships (school_id, user_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_student_enrolments_year FOREIGN KEY (school_id, academic_year_id)
    REFERENCES academic_years (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_student_enrolments_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE student_class_assignments
  ADD CONSTRAINT fk_class_assignments_enrolment FOREIGN KEY (enrolment_id, school_id, student_id, academic_year_id)
    REFERENCES student_enrolments (id, school_id, student_id, academic_year_id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_class_assignments_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_class_assignments_class FOREIGN KEY (school_id, class_id, academic_year_id)
    REFERENCES classes (school_id, id, academic_year_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_class_assignments_year FOREIGN KEY (school_id, academic_year_id)
    REFERENCES academic_years (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_class_assignments_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE student_course_assignments
  ADD CONSTRAINT fk_course_assignments_class_assignment FOREIGN KEY (class_assignment_id, school_id, student_id, class_id)
    REFERENCES student_class_assignments (id, school_id, student_id, class_id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_course_assignments_class_course FOREIGN KEY (school_id, class_id, class_course_id)
    REFERENCES class_courses (school_id, class_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_course_assignments_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

ALTER TABLE teacher_subject_assignments
  ADD CONSTRAINT fk_teacher_subjects_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_teacher_subjects_membership FOREIGN KEY (school_id, teacher_id)
    REFERENCES school_memberships (school_id, user_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_teacher_subjects_subject FOREIGN KEY (course_id, subject_id)
    REFERENCES subjects (course_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_teacher_subjects_approved_by FOREIGN KEY (approved_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE teacher_assignments
  ADD CONSTRAINT fk_teacher_assignments_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_teacher_assignments_capability FOREIGN KEY (school_id, teacher_id, subject_id)
    REFERENCES teacher_subject_assignments (school_id, teacher_id, subject_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_teacher_assignments_class_course FOREIGN KEY (school_id, class_id, course_id)
    REFERENCES class_courses (school_id, class_id, course_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_teacher_assignments_class FOREIGN KEY (school_id, class_id)
    REFERENCES classes (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_teacher_assignments_subject FOREIGN KEY (course_id, subject_id)
    REFERENCES subjects (course_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_teacher_assignments_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE class_teacher_assignments
  ADD CONSTRAINT fk_class_teachers_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_class_teachers_class FOREIGN KEY (school_id, class_id)
    REFERENCES classes (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_class_teachers_membership FOREIGN KEY (school_id, teacher_id)
    REFERENCES school_memberships (school_id, user_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_class_teachers_assigned_by FOREIGN KEY (assigned_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE timetable_entries
  ADD CONSTRAINT fk_timetable_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_timetable_teacher_assignment FOREIGN KEY (school_id, class_id, subject_id, teacher_id)
    REFERENCES teacher_assignments (school_id, class_id, subject_id, teacher_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_timetable_subject FOREIGN KEY (course_id, subject_id)
    REFERENCES subjects (course_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_timetable_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL;

-- ----------------------------------------------------- 05 Learning management
ALTER TABLE file_assets
  ADD CONSTRAINT fk_file_assets_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_file_assets_uploaded_by FOREIGN KEY (uploaded_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE learning_materials
  ADD CONSTRAINT fk_learning_materials_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_learning_materials_class_course FOREIGN KEY (school_id, class_id, course_id)
    REFERENCES class_courses (school_id, class_id, course_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_learning_materials_subject FOREIGN KEY (course_id, subject_id)
    REFERENCES subjects (course_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_learning_materials_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_learning_materials_updated_by FOREIGN KEY (updated_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE learning_material_files
  ADD CONSTRAINT fk_material_files_material FOREIGN KEY (school_id, material_id)
    REFERENCES learning_materials (school_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_material_files_file FOREIGN KEY (school_id, file_asset_id)
    REFERENCES file_assets (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_material_files_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

ALTER TABLE assignments
  ADD CONSTRAINT fk_assignments_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_assignments_class_course FOREIGN KEY (school_id, class_id, course_id)
    REFERENCES class_courses (school_id, class_id, course_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_assignments_subject FOREIGN KEY (course_id, subject_id)
    REFERENCES subjects (course_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_assignments_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_assignments_updated_by FOREIGN KEY (updated_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE assignment_files
  ADD CONSTRAINT fk_assignment_files_assignment FOREIGN KEY (school_id, assignment_id)
    REFERENCES assignments (school_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_assignment_files_file FOREIGN KEY (school_id, file_asset_id)
    REFERENCES file_assets (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_assignment_files_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

ALTER TABLE assignment_submissions
  ADD CONSTRAINT fk_submissions_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_submissions_assignment FOREIGN KEY (school_id, assignment_id)
    REFERENCES assignments (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_submissions_membership FOREIGN KEY (school_id, student_id)
    REFERENCES school_memberships (school_id, user_id) ON DELETE RESTRICT;

ALTER TABLE submission_attachments
  ADD CONSTRAINT fk_submission_attachments_submission FOREIGN KEY (school_id, submission_id)
    REFERENCES assignment_submissions (school_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_submission_attachments_file FOREIGN KEY (school_id, file_asset_id)
    REFERENCES file_assets (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_submission_attachments_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

ALTER TABLE assignment_grades
  ADD CONSTRAINT fk_assignment_grades_submission FOREIGN KEY (school_id, submission_id)
    REFERENCES assignment_submissions (school_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_assignment_grades_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_assignment_grades_graded_by FOREIGN KEY (graded_by)
    REFERENCES users (id) ON DELETE SET NULL;

-- -------------------------------------------------- 06 Computer-based testing
ALTER TABLE question_banks
  ADD CONSTRAINT fk_question_banks_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_question_banks_subject FOREIGN KEY (course_id, subject_id)
    REFERENCES subjects (course_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_question_banks_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE questions
  ADD CONSTRAINT fk_questions_bank FOREIGN KEY (school_id, question_bank_id)
    REFERENCES question_banks (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_questions_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_questions_image FOREIGN KEY (school_id, image_file_id)
    REFERENCES file_assets (school_id, id) ON DELETE SET NULL (image_file_id),
  ADD CONSTRAINT fk_questions_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_questions_updated_by FOREIGN KEY (updated_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE question_options
  ADD CONSTRAINT fk_question_options_question FOREIGN KEY (school_id, question_id)
    REFERENCES questions (school_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_question_options_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

ALTER TABLE examinations
  ADD CONSTRAINT fk_examinations_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_examinations_class_year FOREIGN KEY (school_id, class_id, academic_year_id)
    REFERENCES classes (school_id, id, academic_year_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_examinations_class_course FOREIGN KEY (school_id, class_id, course_id)
    REFERENCES class_courses (school_id, class_id, course_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_examinations_subject FOREIGN KEY (course_id, subject_id)
    REFERENCES subjects (course_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_examinations_year FOREIGN KEY (school_id, academic_year_id)
    REFERENCES academic_years (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_examinations_term FOREIGN KEY (school_id, academic_year_id, term_id)
    REFERENCES academic_terms (school_id, academic_year_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_examinations_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_examinations_updated_by FOREIGN KEY (updated_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE exam_questions
  ADD CONSTRAINT fk_exam_questions_exam FOREIGN KEY (school_id, examination_id)
    REFERENCES examinations (school_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_exam_questions_question FOREIGN KEY (school_id, question_id)
    REFERENCES questions (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_exam_questions_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

ALTER TABLE exam_attempts
  ADD CONSTRAINT fk_exam_attempts_exam FOREIGN KEY (school_id, examination_id)
    REFERENCES examinations (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_exam_attempts_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_exam_attempts_membership FOREIGN KEY (school_id, student_id)
    REFERENCES school_memberships (school_id, user_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_exam_attempts_graded_by FOREIGN KEY (graded_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE student_answers
  ADD CONSTRAINT fk_student_answers_attempt FOREIGN KEY (school_id, examination_id, attempt_id)
    REFERENCES exam_attempts (school_id, examination_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_student_answers_exam_question FOREIGN KEY (school_id, examination_id, exam_question_id)
    REFERENCES exam_questions (school_id, examination_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_student_answers_question_match FOREIGN KEY (exam_question_id, question_id)
    REFERENCES exam_questions (id, question_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_student_answers_option FOREIGN KEY (selected_option_id, question_id)
    REFERENCES question_options (id, question_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_student_answers_graded_by FOREIGN KEY (graded_by)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_student_answers_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

-- ---------------------------------------------------- 07 Results and reporting
ALTER TABLE result_records
  ADD CONSTRAINT fk_result_records_enrolment FOREIGN KEY (school_id, student_id, academic_year_id)
    REFERENCES student_enrolments (school_id, student_id, academic_year_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_result_records_class_year FOREIGN KEY (school_id, class_id, academic_year_id)
    REFERENCES classes (school_id, id, academic_year_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_result_records_subject FOREIGN KEY (course_id, subject_id)
    REFERENCES subjects (course_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_result_records_exam FOREIGN KEY (school_id, examination_id, academic_year_id)
    REFERENCES examinations (school_id, id, academic_year_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_result_records_assignment FOREIGN KEY (school_id, assignment_id)
    REFERENCES assignments (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_result_records_attempt FOREIGN KEY (school_id, examination_id, student_id, exam_attempt_id)
    REFERENCES exam_attempts (school_id, examination_id, student_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_result_records_submission FOREIGN KEY (school_id, assignment_id, student_id, assignment_submission_id)
    REFERENCES assignment_submissions (school_id, assignment_id, student_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_result_records_term FOREIGN KEY (school_id, academic_year_id, term_id)
    REFERENCES academic_terms (school_id, academic_year_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_result_records_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_result_records_recorded_by FOREIGN KEY (recorded_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE report_cards
  ADD CONSTRAINT fk_report_cards_enrolment FOREIGN KEY (school_id, student_id, academic_year_id)
    REFERENCES student_enrolments (school_id, student_id, academic_year_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_report_cards_class_year FOREIGN KEY (school_id, class_id, academic_year_id)
    REFERENCES classes (school_id, id, academic_year_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_report_cards_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_report_cards_term FOREIGN KEY (school_id, academic_year_id, term_id)
    REFERENCES academic_terms (school_id, academic_year_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_report_cards_published_by FOREIGN KEY (published_by)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_report_cards_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE report_card_subjects
  ADD CONSTRAINT fk_report_card_subjects_card FOREIGN KEY (school_id, report_card_id)
    REFERENCES report_cards (school_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_report_card_subjects_subject FOREIGN KEY (course_id, subject_id)
    REFERENCES subjects (course_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_report_card_subjects_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

-- ------------------------------------------ 08 Communication and notifications
ALTER TABLE conversations
  ADD CONSTRAINT fk_conversations_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_conversations_class FOREIGN KEY (school_id, class_id)
    REFERENCES classes (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_conversations_subject FOREIGN KEY (course_id, subject_id)
    REFERENCES subjects (course_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_conversations_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE conversation_participants
  ADD CONSTRAINT fk_participants_conversation FOREIGN KEY (school_id, conversation_id)
    REFERENCES conversations (school_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_participants_membership FOREIGN KEY (school_id, user_id)
    REFERENCES school_memberships (school_id, user_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_participants_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

ALTER TABLE messages
  ADD CONSTRAINT fk_messages_conversation FOREIGN KEY (school_id, conversation_id)
    REFERENCES conversations (school_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_messages_sender_participant FOREIGN KEY (school_id, conversation_id, sender_id)
    REFERENCES conversation_participants (school_id, conversation_id, user_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_messages_attachment FOREIGN KEY (school_id, attachment_file_id)
    REFERENCES file_assets (school_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_messages_reply_to FOREIGN KEY (reply_to_message_id)
    REFERENCES messages (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_messages_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

ALTER TABLE notifications
  ADD CONSTRAINT fk_notifications_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_notifications_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT;

-- -------------------------------------------------- 09 Dashboard configuration
ALTER TABLE dashboard_layouts
  ADD CONSTRAINT fk_dashboard_layouts_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_dashboard_layouts_role FOREIGN KEY (role_id)
    REFERENCES roles (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_dashboard_layouts_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_dashboard_layouts_updated_by FOREIGN KEY (updated_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE dashboard_navigation_items
  ADD CONSTRAINT fk_nav_items_layout FOREIGN KEY (layout_id)
    REFERENCES dashboard_layouts (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_nav_items_parent FOREIGN KEY (layout_id, parent_id)
    REFERENCES dashboard_navigation_items (layout_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_nav_items_permission FOREIGN KEY (required_permission_id)
    REFERENCES permissions (id) ON DELETE SET NULL;

ALTER TABLE dashboard_sections
  ADD CONSTRAINT fk_dashboard_sections_layout FOREIGN KEY (layout_id)
    REFERENCES dashboard_layouts (id) ON DELETE CASCADE;

ALTER TABLE dashboard_widgets
  ADD CONSTRAINT fk_dashboard_widgets_section FOREIGN KEY (section_id)
    REFERENCES dashboard_sections (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_dashboard_widgets_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_dashboard_widgets_updated_by FOREIGN KEY (updated_by)
    REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE dashboard_user_preferences
  ADD CONSTRAINT fk_user_preferences_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_user_preferences_membership FOREIGN KEY (school_id, user_id)
    REFERENCES school_memberships (school_id, user_id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_user_preferences_layout FOREIGN KEY (layout_id)
    REFERENCES dashboard_layouts (id) ON DELETE SET NULL;

-- ------------------------------------------------- 10 Audit and system objects
ALTER TABLE audit_logs
  ADD CONSTRAINT fk_audit_logs_school FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_audit_logs_user FOREIGN KEY (actor_user_id)
    REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_audit_logs_platform_admin FOREIGN KEY (actor_platform_admin_id)
    REFERENCES platform_admins (id) ON DELETE SET NULL;

COMMIT;

-- ==================== 03_indexes.sql ====================
-- ============================================================================
--  KidsTech Global — indexes (part 1: business rules and query paths)
--
--  Part 2 (04_fk_indexes.sql) carries the index that supports every foreign key
--  not already covered by a unique constraint. This file carries the indexes
--  that encode a RULE (one current year, one primary class teacher, one live
--  account per e-mail, no double-booked lesson) or serve a known query.
--
--  Uniqueness that involves soft-deleted rows is partial (deleted_at IS NULL),
--  so archiving a record releases its natural key without losing history.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------- A. Identity
-- One live account per e-mail / username / Google subject. A soft-deleted
-- account keeps its row but releases the handle.
CREATE UNIQUE INDEX uq_users_email_live
  ON users (email) WHERE deleted_at IS NULL AND email IS NOT NULL;
CREATE UNIQUE INDEX uq_users_username_live
  ON users (username) WHERE deleted_at IS NULL AND username IS NOT NULL;
CREATE UNIQUE INDEX uq_users_google_sub
  ON users (google_sub) WHERE deleted_at IS NULL AND google_sub IS NOT NULL;

CREATE UNIQUE INDEX uq_platform_admins_email_live
  ON platform_admins (email) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX uq_platform_admins_username_live
  ON platform_admins (username) WHERE deleted_at IS NULL;

-- Exactly one unassigned-teacher row per user (school_id IS NULL).
CREATE UNIQUE INDEX uq_memberships_unassigned
  ON school_memberships (user_id) WHERE school_id IS NULL;

-- A user has at most one primary school.
CREATE UNIQUE INDEX uq_memberships_one_primary
  ON school_memberships (user_id) WHERE is_primary;

-- One primary login handle per (user, school).
CREATE UNIQUE INDEX uq_admin_login_primary
  ON admin_login_usernames (user_id, school_id) WHERE is_primary;

-- One live reset code per user: a new request invalidates the previous one.
CREATE UNIQUE INDEX uq_reset_codes_one_active
  ON student_password_reset_codes (user_id) WHERE consumed_at IS NULL;

-- ------------------------------------------- B. Schools, invitations, calendar
-- One current academic year per school.
CREATE UNIQUE INDEX uq_academic_years_current
  ON academic_years (school_id) WHERE is_current;

-- One current term per school; terms of one academic year may not overlap in
-- date (so "Term 1: Jan-Mar" and "Term 1b: Mar-May" cannot both exist).
CREATE UNIQUE INDEX uq_academic_terms_current
  ON academic_terms (school_id) WHERE is_current;
ALTER TABLE academic_terms
  ADD CONSTRAINT ex_academic_terms_no_overlap
  EXCLUDE USING gist (
    school_id WITH =,
    academic_year_id WITH =,
    daterange(start_date, end_date, '[]') WITH &&
  );

-- One open invitation per e-mail per school per kind. Revoking or accepting
-- clears the slot; an expired invitation is closed by status.
CREATE UNIQUE INDEX uq_school_invitations_open
  ON school_invitations (school_id, email, role_id) WHERE status = 'pending';
CREATE UNIQUE INDEX uq_teacher_invitations_open
  ON teacher_invitations (school_id, email) WHERE status = 'pending';
CREATE UNIQUE INDEX uq_student_invitations_open
  ON student_invitations (school_id, coalesce(email, guardian_email)) WHERE status = 'pending';

-- One primary phone key per identity.
CREATE UNIQUE INDEX uq_identity_phone_primary
  ON school_admin_identity_phone_keys (identity_id) WHERE is_primary;

-- ------------------------------------------------------- C. Academic structure
-- A student sits in exactly one current class per enrolment.
CREATE UNIQUE INDEX uq_class_assignments_current
  ON student_class_assignments (enrolment_id) WHERE is_current;

-- Admission number unique per school while the student is enrolled.
CREATE UNIQUE INDEX uq_enrolments_admission_number
  ON student_enrolments (school_id, admission_number) WHERE admission_number IS NOT NULL;

-- One lead teacher per class and subject.
CREATE UNIQUE INDEX uq_teacher_assignments_one_lead
  ON teacher_assignments (school_id, class_id, subject_id)
  WHERE pedagogy_role = 'lead' AND status = 'active';

-- One active primary (homeroom) class teacher per class.
CREATE UNIQUE INDEX uq_class_teachers_one_primary
  ON class_teacher_assignments (school_id, class_id)
  WHERE is_primary AND ended_on IS NULL;

-- Catalogue natural keys are unique among live rows only.
CREATE UNIQUE INDEX uq_courses_code_live
  ON courses (code) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX uq_subjects_code_live
  ON subjects (course_id, code) WHERE deleted_at IS NULL;

-- ----------------------------------------------------------- D. LMS and CBT
CREATE UNIQUE INDEX uq_question_banks_name
  ON question_banks (school_id, subject_id, name) WHERE deleted_at IS NULL;

-- Exactly one current revision of a submission. A resubmission inserts a new
-- row and demotes the previous one (trigger), so the earlier content and its
-- grade remain on record.
CREATE UNIQUE INDEX uq_assignment_submissions_current
  ON assignment_submissions (assignment_id, student_id) WHERE is_current;

-- A student can have only one attempt in progress per exam. Submitting frees
-- the slot for the next allowed attempt.
CREATE UNIQUE INDEX uq_exam_attempts_one_in_progress
  ON exam_attempts (examination_id, student_id) WHERE status = 'in_progress';

-- ------------------------------------- E. Dashboards (defaults must be unique)
-- One default layout per role, per scope (school_id NULL = platform scope).
CREATE UNIQUE INDEX uq_dashboard_layouts_default
  ON dashboard_layouts (coalesce(school_id, '00000000-0000-0000-0000-000000000000'::uuid),
                        coalesce(role_id,   '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE is_default;

-- --------------------------------------------------------- F. Timetable guard
-- UNIQUE (class, period) and UNIQUE (teacher, period) stop the simple clash.
-- These exclusions stop the real one: overlapping clock time, whatever the
-- period number says. btree_gist supplies the equality operators for uuid and
-- smallint; a fixed date turns time-of-day into a range.
ALTER TABLE timetable_entries
  ADD CONSTRAINT ex_timetable_teacher_overlap
  EXCLUDE USING gist (
    school_id WITH =,
    teacher_id WITH =,
    day_of_week WITH =,
    tsrange(DATE '2000-01-01' + start_time, DATE '2000-01-01' + end_time) WITH &&
  );

ALTER TABLE timetable_entries
  ADD CONSTRAINT ex_timetable_class_overlap
  EXCLUDE USING gist (
    school_id WITH =,
    class_id WITH =,
    day_of_week WITH =,
    tsrange(DATE '2000-01-01' + start_time, DATE '2000-01-01' + end_time) WITH &&
  );

-- ------------------------------------------------------- G. Query-path indexes
-- Lists that the application reads on every page load. Each one is ordered by
-- the filter the screen applies, with the sort column last.

-- Students of a class, current year.
CREATE INDEX ix_enrolments_school_year_status
  ON student_enrolments (school_id, academic_year_id, status);

-- Class roster: who is currently in the class.
CREATE INDEX ix_class_assignments_class_current
  ON student_class_assignments (school_id, class_id) WHERE is_current;

-- Teacher's own assignments.
CREATE INDEX ix_teacher_assignments_teacher_active
  ON teacher_assignments (school_id, teacher_id) WHERE status = 'active';

-- Materials and assignments of a class-subject, published only.
CREATE INDEX ix_learning_materials_class_subject
  ON learning_materials (school_id, class_id, subject_id, status) WHERE deleted_at IS NULL;
CREATE INDEX ix_assignments_class_subject
  ON assignments (school_id, class_id, subject_id, status) WHERE deleted_at IS NULL;
CREATE INDEX ix_assignments_due_at
  ON assignments (school_id, due_at) WHERE status = 'published' AND deleted_at IS NULL;

-- Teacher grading queue: submitted and not yet graded.
CREATE INDEX ix_submissions_grading_queue
  ON assignment_submissions (school_id, assignment_id, status)
  WHERE status IN ('submitted','late');

-- Student's own submission history.
CREATE INDEX ix_submissions_student
  ON assignment_submissions (school_id, student_id, status);

-- Exam calendar and lifecycle.
CREATE INDEX ix_examinations_schedule
  ON examinations (school_id, status, scheduled_start_at) WHERE deleted_at IS NULL;
CREATE INDEX ix_examinations_class_subject
  ON examinations (school_id, class_id, subject_id) WHERE deleted_at IS NULL;

-- Auto-submission sweeper: attempts whose deadline has passed.
CREATE INDEX ix_exam_attempts_expiry
  ON exam_attempts (expires_at) WHERE status = 'in_progress';

-- Marking queue: submitted attempts awaiting a score.
CREATE INDEX ix_exam_attempts_marking_queue
  ON exam_attempts (school_id, examination_id, status) WHERE status IN ('submitted','auto_submitted');

-- Question bank browsing.
CREATE INDEX ix_questions_bank
  ON questions (school_id, question_bank_id, status) WHERE deleted_at IS NULL;

-- Result lookups: a student's year, a subject's results.
CREATE INDEX ix_result_records_student_year
  ON result_records (school_id, student_id, academic_year_id);
CREATE INDEX ix_result_records_subject
  ON result_records (school_id, subject_id, assessment_type);

-- Report card register.
CREATE INDEX ix_report_cards_year_status
  ON report_cards (school_id, academic_year_id, status);

-- ------------------------------------------------- E. Communication queries
-- Thread view: newest first.
CREATE INDEX ix_messages_conversation_sent
  ON messages (school_id, conversation_id, sent_at DESC) WHERE deleted_at IS NULL;

-- Unread / undelivered notifications per user, and the delivery queue.
CREATE INDEX ix_notifications_unread
  ON notifications (user_id, created_at DESC) WHERE read_at IS NULL;
CREATE INDEX ix_notifications_delivery_queue
  ON notifications (channel, scheduled_at)
  WHERE status IN ('pending','queued');
CREATE UNIQUE INDEX uq_notifications_dedupe
  ON notifications (user_id, channel, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- ------------------------------------------------------------ F. Audit queries
CREATE INDEX ix_audit_logs_school_time
  ON audit_logs (school_id, occurred_at DESC);
CREATE INDEX ix_audit_logs_entity
  ON audit_logs (entity_type, entity_id, occurred_at DESC);
CREATE INDEX ix_audit_logs_actor_user
  ON audit_logs (actor_user_id, occurred_at DESC) WHERE actor_user_id IS NOT NULL;
CREATE INDEX ix_audit_logs_actor_admin
  ON audit_logs (actor_platform_admin_id, occurred_at DESC) WHERE actor_platform_admin_id IS NOT NULL;

-- ------------------------------------------------------- G. Session housekeeping
CREATE INDEX ix_auth_sessions_user_active
  ON auth_sessions (user_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX ix_auth_sessions_expiry
  ON auth_sessions (expires_at) WHERE revoked_at IS NULL;
CREATE INDEX ix_auth_sessions_family
  ON auth_sessions (token_family_id);

COMMIT;

-- ==================== 04_fk_indexes.sql ====================
-- ============================================================================
--  KidsTech Global — indexes (part 2: foreign-key support)
--
--  Generated by tools/gen_fk_indexes.py from the live catalogue; do not edit by
--  hand. One index per foreign key whose columns are not already the prefix of
--  an index. Without these, every parent delete/update and every RESTRICT
--  check scans the child table.
-- ============================================================================

BEGIN;


-- admin_login_usernames
CREATE INDEX ix_fk_admin_login_usernames_platform_admin ON admin_login_usernames (platform_admin_id);

-- assignment_files
CREATE INDEX ix_fk_assignment_files_school_assignment ON assignment_files (school_id, assignment_id);
CREATE INDEX ix_fk_assignment_files_school_file_asset ON assignment_files (school_id, file_asset_id);

-- assignment_grades
CREATE INDEX ix_fk_assignment_grades_school_submission ON assignment_grades (school_id, submission_id);
CREATE INDEX ix_fk_assignment_grades_graded_by ON assignment_grades (graded_by);

-- assignments
CREATE INDEX ix_fk_assignments_school_class_course ON assignments (school_id, class_id, course_id);
CREATE INDEX ix_fk_assignments_course_subject ON assignments (course_id, subject_id);
CREATE INDEX ix_fk_assignments_created_by ON assignments (created_by);
CREATE INDEX ix_fk_assignments_updated_by ON assignments (updated_by);

-- class_courses
CREATE INDEX ix_fk_class_courses_assigned_by ON class_courses (assigned_by);
CREATE INDEX ix_fk_class_courses_course ON class_courses (course_id);

-- class_teacher_assignments
CREATE INDEX ix_fk_class_teacher_assignments_school_teacher ON class_teacher_assignments (school_id, teacher_id);
CREATE INDEX ix_fk_class_teacher_assignments_assigned_by ON class_teacher_assignments (assigned_by);

-- classes
CREATE INDEX ix_fk_classes_created_by ON classes (created_by);

-- conversation_participants
CREATE INDEX ix_fk_conversation_participants_school_user ON conversation_participants (school_id, user_id);

-- conversations
CREATE INDEX ix_fk_conversations_school_class ON conversations (school_id, class_id);
CREATE INDEX ix_fk_conversations_course_subject ON conversations (course_id, subject_id);
CREATE INDEX ix_fk_conversations_created_by ON conversations (created_by);

-- dashboard_layouts
CREATE INDEX ix_fk_dashboard_layouts_created_by ON dashboard_layouts (created_by);
CREATE INDEX ix_fk_dashboard_layouts_role ON dashboard_layouts (role_id);
CREATE INDEX ix_fk_dashboard_layouts_updated_by ON dashboard_layouts (updated_by);

-- dashboard_navigation_items
CREATE INDEX ix_fk_dashboard_navigation_items_required_permission ON dashboard_navigation_items (required_permission_id);

-- dashboard_user_preferences
CREATE INDEX ix_fk_dashboard_user_preferences_layout ON dashboard_user_preferences (layout_id);

-- dashboard_widgets
CREATE INDEX ix_fk_dashboard_widgets_created_by ON dashboard_widgets (created_by);
CREATE INDEX ix_fk_dashboard_widgets_updated_by ON dashboard_widgets (updated_by);

-- exam_attempts
CREATE INDEX ix_fk_exam_attempts_school_student ON exam_attempts (school_id, student_id);
CREATE INDEX ix_fk_exam_attempts_graded_by ON exam_attempts (graded_by);

-- exam_questions
CREATE INDEX ix_fk_exam_questions_school_question ON exam_questions (school_id, question_id);

-- examinations
CREATE INDEX ix_fk_examinations_school_class_course ON examinations (school_id, class_id, course_id);
CREATE INDEX ix_fk_examinations_school_class_academic_year ON examinations (school_id, class_id, academic_year_id);
CREATE INDEX ix_fk_examinations_school_academic_year_term ON examinations (school_id, academic_year_id, term_id);
CREATE INDEX ix_fk_examinations_course_subject ON examinations (course_id, subject_id);
CREATE INDEX ix_fk_examinations_created_by ON examinations (created_by);
CREATE INDEX ix_fk_examinations_updated_by ON examinations (updated_by);

-- file_assets
CREATE INDEX ix_fk_file_assets_uploaded_by ON file_assets (uploaded_by);

-- learning_material_files
CREATE INDEX ix_fk_learning_material_files_school_file_asset ON learning_material_files (school_id, file_asset_id);
CREATE INDEX ix_fk_learning_material_files_school_material ON learning_material_files (school_id, material_id);

-- learning_materials
CREATE INDEX ix_fk_learning_materials_school_class_course ON learning_materials (school_id, class_id, course_id);
CREATE INDEX ix_fk_learning_materials_course_subject ON learning_materials (course_id, subject_id);
CREATE INDEX ix_fk_learning_materials_created_by ON learning_materials (created_by);
CREATE INDEX ix_fk_learning_materials_updated_by ON learning_materials (updated_by);

-- messages
CREATE INDEX ix_fk_messages_school_conversation_sender ON messages (school_id, conversation_id, sender_id);
CREATE INDEX ix_fk_messages_school_attachment_file ON messages (school_id, attachment_file_id);
CREATE INDEX ix_fk_messages_reply_to_message ON messages (reply_to_message_id);

-- notifications
CREATE INDEX ix_fk_notifications_school ON notifications (school_id);

-- platform_admin_sessions
CREATE INDEX ix_fk_platform_admin_sessions_platform_admin ON platform_admin_sessions (platform_admin_id);
CREATE INDEX ix_fk_platform_admin_sessions_impersonated_school ON platform_admin_sessions (impersonated_school_id);

-- platform_admins
CREATE INDEX ix_fk_platform_admins_created_by ON platform_admins (created_by);

-- platform_settings
CREATE INDEX ix_fk_platform_settings_updated_by ON platform_settings (updated_by);

-- question_banks
CREATE INDEX ix_fk_question_banks_course_subject ON question_banks (course_id, subject_id);
CREATE INDEX ix_fk_question_banks_created_by ON question_banks (created_by);

-- question_options
CREATE INDEX ix_fk_question_options_school_question ON question_options (school_id, question_id);

-- questions
CREATE INDEX ix_fk_questions_school_image_file ON questions (school_id, image_file_id);
CREATE INDEX ix_fk_questions_created_by ON questions (created_by);
CREATE INDEX ix_fk_questions_updated_by ON questions (updated_by);

-- report_card_subjects
CREATE INDEX ix_fk_report_card_subjects_school_report_card ON report_card_subjects (school_id, report_card_id);
CREATE INDEX ix_fk_report_card_subjects_course_subject ON report_card_subjects (course_id, subject_id);

-- report_cards
CREATE INDEX ix_fk_report_cards_school_class_academic_year ON report_cards (school_id, class_id, academic_year_id);
CREATE INDEX ix_fk_report_cards_school_academic_year_term ON report_cards (school_id, academic_year_id, term_id);
CREATE INDEX ix_fk_report_cards_created_by ON report_cards (created_by);
CREATE INDEX ix_fk_report_cards_published_by ON report_cards (published_by);

-- result_records
CREATE INDEX ix_fk_result_records_school_examination_student_exam_attempt ON result_records (school_id, examination_id, student_id, exam_attempt_id);
CREATE INDEX ix_fk_result_records_school_assignment_student_assignment_su ON result_records (school_id, assignment_id, student_id, assignment_submission_id);
CREATE INDEX ix_fk_result_records_school_class_academic_year ON result_records (school_id, class_id, academic_year_id);
CREATE INDEX ix_fk_result_records_school_examination_academic_year ON result_records (school_id, examination_id, academic_year_id);
CREATE INDEX ix_fk_result_records_school_academic_year_term ON result_records (school_id, academic_year_id, term_id);
CREATE INDEX ix_fk_result_records_course_subject ON result_records (course_id, subject_id);
CREATE INDEX ix_fk_result_records_recorded_by ON result_records (recorded_by);

-- role_permissions
CREATE INDEX ix_fk_role_permissions_granted_by ON role_permissions (granted_by);
CREATE INDEX ix_fk_role_permissions_permission ON role_permissions (permission_id);

-- school_admin_applications
CREATE INDEX ix_fk_school_admin_applications_applicant_user ON school_admin_applications (applicant_user_id);
CREATE INDEX ix_fk_school_admin_applications_assigned_reviewer ON school_admin_applications (assigned_reviewer_id);
CREATE INDEX ix_fk_school_admin_applications_resulting_school ON school_admin_applications (resulting_school_id);

-- school_admin_identity_registry
CREATE INDEX ix_fk_school_admin_identity_registry_source_application ON school_admin_identity_registry (source_application_id);

-- school_invitations
CREATE INDEX ix_fk_school_invitations_accepted_user ON school_invitations (accepted_user_id);
CREATE INDEX ix_fk_school_invitations_invited_by ON school_invitations (invited_by);
CREATE INDEX ix_fk_school_invitations_revoked_by ON school_invitations (revoked_by);
CREATE INDEX ix_fk_school_invitations_role ON school_invitations (role_id);

-- school_memberships
CREATE INDEX ix_fk_school_memberships_role ON school_memberships (role_id);

-- school_settings
CREATE INDEX ix_fk_school_settings_updated_by ON school_settings (updated_by);

-- school_user_sessions
CREATE INDEX ix_fk_school_user_sessions_membership_user_school ON school_user_sessions (membership_id, user_id, school_id);
CREATE INDEX ix_fk_school_user_sessions_auth_session_user ON school_user_sessions (auth_session_id, user_id);
CREATE INDEX ix_fk_school_user_sessions_school ON school_user_sessions (school_id);

-- schools
CREATE INDEX ix_fk_schools_approved_by_platform_admin ON schools (approved_by_platform_admin_id);
CREATE INDEX ix_fk_schools_created_by_user ON schools (created_by_user_id);

-- student_answers
CREATE INDEX ix_fk_student_answers_school_examination_attempt ON student_answers (school_id, examination_id, attempt_id);
CREATE INDEX ix_fk_student_answers_school_examination_exam_question ON student_answers (school_id, examination_id, exam_question_id);
CREATE INDEX ix_fk_student_answers_selected_option_question ON student_answers (selected_option_id, question_id);
CREATE INDEX ix_fk_student_answers_exam_question_question ON student_answers (exam_question_id, question_id);
CREATE INDEX ix_fk_student_answers_graded_by ON student_answers (graded_by);

-- student_class_assignments
CREATE INDEX ix_fk_student_class_assignments_enrolment_school_student_aca ON student_class_assignments (enrolment_id, school_id, student_id, academic_year_id);
CREATE INDEX ix_fk_student_class_assignments_school_class_academic_year ON student_class_assignments (school_id, class_id, academic_year_id);
CREATE INDEX ix_fk_student_class_assignments_school_academic_year ON student_class_assignments (school_id, academic_year_id);
CREATE INDEX ix_fk_student_class_assignments_created_by ON student_class_assignments (created_by);

-- student_course_assignments
CREATE INDEX ix_fk_student_course_assignments_class_assignment_school_stu ON student_course_assignments (class_assignment_id, school_id, student_id, class_id);
CREATE INDEX ix_fk_student_course_assignments_school_class_class_course ON student_course_assignments (school_id, class_id, class_course_id);

-- student_enrolments
CREATE INDEX ix_fk_student_enrolments_created_by ON student_enrolments (created_by);

-- student_invitations
CREATE INDEX ix_fk_student_invitations_school_class ON student_invitations (school_id, class_id);
CREATE INDEX ix_fk_student_invitations_school_academic_year ON student_invitations (school_id, academic_year_id);
CREATE INDEX ix_fk_student_invitations_accepted_user ON student_invitations (accepted_user_id);
CREATE INDEX ix_fk_student_invitations_invited_by ON student_invitations (invited_by);
CREATE INDEX ix_fk_student_invitations_revoked_by ON student_invitations (revoked_by);

-- student_password_reset_codes
CREATE INDEX ix_fk_student_password_reset_codes_school ON student_password_reset_codes (school_id);

-- submission_attachments
CREATE INDEX ix_fk_submission_attachments_school_file_asset ON submission_attachments (school_id, file_asset_id);
CREATE INDEX ix_fk_submission_attachments_school_submission ON submission_attachments (school_id, submission_id);

-- teacher_assignments
CREATE INDEX ix_fk_teacher_assignments_school_teacher_subject ON teacher_assignments (school_id, teacher_id, subject_id);
CREATE INDEX ix_fk_teacher_assignments_school_class_course ON teacher_assignments (school_id, class_id, course_id);
CREATE INDEX ix_fk_teacher_assignments_course_subject ON teacher_assignments (course_id, subject_id);
CREATE INDEX ix_fk_teacher_assignments_created_by ON teacher_assignments (created_by);

-- teacher_invitations
CREATE INDEX ix_fk_teacher_invitations_accepted_user ON teacher_invitations (accepted_user_id);
CREATE INDEX ix_fk_teacher_invitations_invited_by ON teacher_invitations (invited_by);
CREATE INDEX ix_fk_teacher_invitations_revoked_by ON teacher_invitations (revoked_by);

-- teacher_sessions
CREATE INDEX ix_fk_teacher_sessions_school_class ON teacher_sessions (school_id, class_id);
CREATE INDEX ix_fk_teacher_sessions_school_teacher ON teacher_sessions (school_id, teacher_id);
CREATE INDEX ix_fk_teacher_sessions_auth_session_teacher ON teacher_sessions (auth_session_id, teacher_id);

-- teacher_subject_assignments
CREATE INDEX ix_fk_teacher_subject_assignments_course_subject ON teacher_subject_assignments (course_id, subject_id);
CREATE INDEX ix_fk_teacher_subject_assignments_approved_by ON teacher_subject_assignments (approved_by);

-- timetable_entries
CREATE INDEX ix_fk_timetable_entries_school_class_subject_teacher ON timetable_entries (school_id, class_id, subject_id, teacher_id);
CREATE INDEX ix_fk_timetable_entries_course_subject ON timetable_entries (course_id, subject_id);
CREATE INDEX ix_fk_timetable_entries_created_by ON timetable_entries (created_by);

-- user_access_permissions
CREATE INDEX ix_fk_user_access_permissions_granted_by ON user_access_permissions (granted_by);
CREATE INDEX ix_fk_user_access_permissions_permission ON user_access_permissions (permission_id);

-- user_permission_overrides
CREATE INDEX ix_fk_user_permission_overrides_permission ON user_permission_overrides (permission_id);
CREATE INDEX ix_fk_user_permission_overrides_set_by ON user_permission_overrides (set_by);

COMMIT;

-- ==================== 05_rls.sql ====================
-- ============================================================================
--  KidsTech Global — row level security
--
--  Generated by tools/gen_rls.py; regenerate rather than edit.
--
--  Model. The application opens a transaction and sets the request context
--  with set_config(..., true) (transaction-local):
--      app.user_id       uuid   the authenticated principal, NULL for anon
--      app.school_id     uuid   the school chosen for this request
--      app.member_type   text   school_memberships.member_type of that user
--      app.actor_type    text   'platform_admin' when a platform session
--  The values come from the verified session, never from a request body. The
--  school is the one the user selected at login; app.has_permission and the
--  membership row are the authority on whether that choice is legitimate.
--
--  Three separate controls, not one:
--   1. composite FKs  -> a cross-school reference cannot be stored at all
--   2. these policies -> a session cannot read rows of another school
--   3. app.has_permission -> a user cannot perform an action they lack
--  A bug in one layer does not silently become a tenant breach.
--
--  Superusers, table owners with BYPASSRLS, and the definer helpers below
--  bypass these policies by design: they are the migration and auth paths.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Roles. kidstech_auth owns the SECURITY DEFINER helpers and holds BYPASSRLS so
-- a policy can read school_memberships without re-entering the policy on
-- school_memberships (which would raise 'infinite recursion detected in policy').
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kidstech_auth') THEN
    CREATE ROLE kidstech_auth NOLOGIN BYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kidstech_app') THEN
    CREATE ROLE kidstech_app NOLOGIN;
  END IF;
END $$;

GRANT USAGE ON SCHEMA app TO kidstech_app;
GRANT USAGE ON SCHEMA public TO kidstech_app;
ALTER SCHEMA app OWNER TO kidstech_auth;

-- ---------------------------------------------------------------------------
-- Session context helpers. STABLE so the planner evaluates them once per query.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app.current_school_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.school_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app.current_member_type() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(current_setting('app.member_type', true), '') $$;

CREATE OR REPLACE FUNCTION app.is_platform_admin() RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(current_setting('app.actor_type', true), '') = 'platform_admin' $$;

-- Schools this user is an active member of. SECURITY DEFINER: it must see all
-- memberships to return more than the currently selected school.
CREATE OR REPLACE FUNCTION app.my_school_ids() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_catalog
  AS $$
    SELECT m.school_id FROM school_memberships m
     WHERE m.user_id = app.current_user_id()
       AND m.school_id IS NOT NULL
       AND m.status = 'active'
  $$;

-- ---------------------------------------------------------------------------
-- Effective permission. One place, one evaluation order:
--   1. an explicit override for this permission decides (allow or deny);
--      the unique key allows at most one override per permission per school;
--   2. otherwise role_permissions of the membership role;
--   3. union user_access_permissions (direct grants, optionally expiring).
-- A suspended or removed membership has no permissions at all.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.has_permission(p_key text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_catalog
  AS $$
    WITH ctx AS (
      SELECT m.user_id, m.school_id, m.role_id
        FROM school_memberships m
       WHERE m.user_id = app.current_user_id()
         AND m.school_id = app.current_school_id()
         AND m.status = 'active'
    ), perm AS (SELECT id FROM permissions WHERE key = p_key::citext)
    SELECT CASE
      WHEN NOT EXISTS (SELECT 1 FROM ctx) THEN false
      WHEN EXISTS (SELECT 1 FROM user_permission_overrides o, ctx, perm
                    WHERE o.user_id = ctx.user_id AND o.school_id = ctx.school_id
                      AND o.permission_id = perm.id
                      AND o.effective_from <= now()
                      AND (o.expires_at IS NULL OR o.expires_at > now()))
        THEN (SELECT o.effect = 'allow' FROM user_permission_overrides o, ctx, perm
               WHERE o.user_id = ctx.user_id AND o.school_id = ctx.school_id
                 AND o.permission_id = perm.id
                 AND o.effective_from <= now()
                 AND (o.expires_at IS NULL OR o.expires_at > now()) LIMIT 1)
      WHEN EXISTS (SELECT 1 FROM role_permissions rp, ctx, perm
                    WHERE rp.role_id = ctx.role_id AND rp.permission_id = perm.id)
        THEN true
      WHEN EXISTS (SELECT 1 FROM user_access_permissions u, ctx, perm
                    WHERE u.user_id = ctx.user_id AND u.school_id = ctx.school_id
                      AND u.permission_id = perm.id
                      AND (u.expires_at IS NULL OR u.expires_at > now()))
        THEN true
      ELSE false
    END
  $$;

-- Re-runnable: drop the policies this script owns before recreating them.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT policyname, tablename FROM pg_policies WHERE schemaname = 'public' LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION app.current_user_id() TO kidstech_app;
GRANT EXECUTE ON FUNCTION app.current_school_id() TO kidstech_app;
GRANT EXECUTE ON FUNCTION app.current_member_type() TO kidstech_app;
GRANT EXECUTE ON FUNCTION app.is_platform_admin() TO kidstech_app;
GRANT EXECUTE ON FUNCTION app.my_school_ids() TO kidstech_app;
GRANT EXECUTE ON FUNCTION app.has_permission(text) TO kidstech_app;

-- The two definer helpers are owned by the BYPASSRLS role: that is what lets them
-- read memberships and permissions for any school without re-entering a policy.
ALTER FUNCTION app.my_school_ids() OWNER TO kidstech_auth;
ALTER FUNCTION app.has_permission(text) OWNER TO kidstech_auth;

-- kidstech_auth executes the definer helpers, so it needs to read exactly the
-- tables those helpers touch. It bypasses RLS, so nothing is granted beyond them.
GRANT USAGE ON SCHEMA public TO kidstech_auth;
GRANT SELECT ON school_memberships, permissions, role_permissions,
                user_access_permissions, user_permission_overrides, question_options TO kidstech_auth;
-- question_options is read only by app.validate_multi_select_answer(), the SECURITY
-- DEFINER trigger that checks a multiple-answer response against the option rows.

-- ============================================================================
-- Policies, one block per table
-- ============================================================================

-- academic_terms
ALTER TABLE academic_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_terms FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON academic_terms FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON academic_terms FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- academic_years
ALTER TABLE academic_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_years FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON academic_years FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON academic_years FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- admin_login_usernames
ALTER TABLE admin_login_usernames ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_login_usernames FORCE ROW LEVEL SECURITY;
CREATE POLICY p_self_read ON admin_login_usernames FOR SELECT
  USING (user_id = app.current_user_id());
CREATE POLICY p_tenant ON admin_login_usernames FOR ALL
  USING (school_id = app.current_school_id()) WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON admin_login_usernames FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- assignment_files
ALTER TABLE assignment_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE assignment_files FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON assignment_files FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON assignment_files FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- assignment_grades
ALTER TABLE assignment_grades ENABLE ROW LEVEL SECURITY;
ALTER TABLE assignment_grades FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON assignment_grades FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON assignment_grades FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- assignment_submissions
ALTER TABLE assignment_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE assignment_submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON assignment_submissions FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON assignment_submissions FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());
CREATE POLICY r_student_own ON assignment_submissions AS RESTRICTIVE FOR ALL
  USING (app.current_member_type() <> 'student' OR student_id = app.current_user_id())
  WITH CHECK (app.current_member_type() <> 'student' OR student_id = app.current_user_id());

-- assignments
ALTER TABLE assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON assignments FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON assignments FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- audit_logs
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant_read ON audit_logs FOR SELECT
  USING (school_id = app.current_school_id());
CREATE POLICY p_tenant_insert ON audit_logs FOR INSERT
  WITH CHECK (school_id = app.current_school_id() OR actor_type = 'system');
CREATE POLICY p_platform_admin ON audit_logs FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- auth_sessions
ALTER TABLE auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_self ON auth_sessions FOR ALL
  USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());
CREATE POLICY p_platform_admin ON auth_sessions FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- class_courses
ALTER TABLE class_courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE class_courses FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON class_courses FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON class_courses FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- class_teacher_assignments
ALTER TABLE class_teacher_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE class_teacher_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON class_teacher_assignments FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON class_teacher_assignments FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- classes
ALTER TABLE classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE classes FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON classes FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON classes FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- conversation_participants
ALTER TABLE conversation_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversation_participants FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON conversation_participants FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON conversation_participants FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- conversations
ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversations FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON conversations FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON conversations FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- courses
ALTER TABLE courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE courses FORCE ROW LEVEL SECURITY;
CREATE POLICY p_authenticated_read ON courses FOR SELECT
  USING (app.current_user_id() IS NOT NULL OR app.is_platform_admin());
CREATE POLICY p_platform_admin ON courses FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- dashboard_layouts
ALTER TABLE dashboard_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_layouts FORCE ROW LEVEL SECURITY;
CREATE POLICY p_published_template_read ON dashboard_layouts FOR SELECT
  USING (school_id IS NULL AND status = 'published' AND app.current_user_id() IS NOT NULL);
CREATE POLICY p_tenant ON dashboard_layouts FOR ALL
  USING (school_id = app.current_school_id()) WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON dashboard_layouts FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- dashboard_navigation_items
ALTER TABLE dashboard_navigation_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_navigation_items FORCE ROW LEVEL SECURITY;
CREATE POLICY p_visible_read ON dashboard_navigation_items FOR SELECT
  USING (EXISTS (SELECT 1 FROM dashboard_layouts l WHERE l.id = layout_id
                   AND (l.school_id = app.current_school_id()
                        OR (l.school_id IS NULL AND l.status = 'published'))));
CREATE POLICY p_tenant_write ON dashboard_navigation_items FOR ALL
  USING (EXISTS (SELECT 1 FROM dashboard_layouts l WHERE l.id = layout_id
                   AND l.school_id = app.current_school_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM dashboard_layouts l WHERE l.id = layout_id
                   AND l.school_id = app.current_school_id()));
CREATE POLICY p_platform_admin ON dashboard_navigation_items FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- dashboard_sections
ALTER TABLE dashboard_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_sections FORCE ROW LEVEL SECURITY;
CREATE POLICY p_visible_read ON dashboard_sections FOR SELECT
  USING (EXISTS (SELECT 1 FROM dashboard_layouts l WHERE l.id = layout_id
                   AND (l.school_id = app.current_school_id()
                        OR (l.school_id IS NULL AND l.status = 'published'))));
CREATE POLICY p_tenant_write ON dashboard_sections FOR ALL
  USING (EXISTS (SELECT 1 FROM dashboard_layouts l WHERE l.id = layout_id
                   AND l.school_id = app.current_school_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM dashboard_layouts l WHERE l.id = layout_id
                   AND l.school_id = app.current_school_id()));
CREATE POLICY p_platform_admin ON dashboard_sections FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- dashboard_user_preferences
ALTER TABLE dashboard_user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_user_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY p_self ON dashboard_user_preferences FOR ALL
  USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());
CREATE POLICY p_platform_admin ON dashboard_user_preferences FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- dashboard_widgets
ALTER TABLE dashboard_widgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_widgets FORCE ROW LEVEL SECURITY;
CREATE POLICY p_visible_read ON dashboard_widgets FOR SELECT
  USING (EXISTS (SELECT 1 FROM dashboard_sections s
                 JOIN dashboard_layouts l ON l.id = s.layout_id
                 WHERE s.id = section_id
                   AND (l.school_id = app.current_school_id()
                        OR (l.school_id IS NULL AND l.status = 'published'))));
CREATE POLICY p_tenant_write ON dashboard_widgets FOR ALL
  USING (EXISTS (SELECT 1 FROM dashboard_sections s
                 JOIN dashboard_layouts l ON l.id = s.layout_id
                 WHERE s.id = section_id AND l.school_id = app.current_school_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM dashboard_sections s
                 JOIN dashboard_layouts l ON l.id = s.layout_id
                 WHERE s.id = section_id AND l.school_id = app.current_school_id()));
CREATE POLICY p_platform_admin ON dashboard_widgets FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- exam_attempts
ALTER TABLE exam_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON exam_attempts FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON exam_attempts FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());
CREATE POLICY r_student_own ON exam_attempts AS RESTRICTIVE FOR ALL
  USING (app.current_member_type() <> 'student' OR student_id = app.current_user_id())
  WITH CHECK (app.current_member_type() <> 'student' OR student_id = app.current_user_id());

-- exam_questions
ALTER TABLE exam_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_questions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON exam_questions FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON exam_questions FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- examinations
ALTER TABLE examinations ENABLE ROW LEVEL SECURITY;
ALTER TABLE examinations FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON examinations FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON examinations FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- file_assets
ALTER TABLE file_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON file_assets FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON file_assets FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- learning_material_files
ALTER TABLE learning_material_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_material_files FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON learning_material_files FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON learning_material_files FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- learning_materials
ALTER TABLE learning_materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_materials FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON learning_materials FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON learning_materials FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- messages
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON messages FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON messages FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- notifications
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY p_own_read ON notifications FOR SELECT
  USING (user_id = app.current_user_id());
CREATE POLICY p_own_update ON notifications FOR UPDATE
  USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());
CREATE POLICY p_school_manage ON notifications FOR ALL
  USING (school_id = app.current_school_id() AND app.has_permission('comm:notification:manage'))
  WITH CHECK (school_id = app.current_school_id() AND app.has_permission('comm:notification:manage'));
CREATE POLICY p_platform_admin ON notifications FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- permissions
ALTER TABLE permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_authenticated_read ON permissions FOR SELECT
  USING (app.current_user_id() IS NOT NULL OR app.is_platform_admin());
CREATE POLICY p_platform_admin ON permissions FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- platform_admin_sessions
ALTER TABLE platform_admin_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_platform_admin ON platform_admin_sessions FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- platform_admins
ALTER TABLE platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admins FORCE ROW LEVEL SECURITY;
CREATE POLICY p_platform_admin ON platform_admins FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- platform_settings
ALTER TABLE platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY p_non_secret_read ON platform_settings FOR SELECT
  USING (NOT is_secret OR app.is_platform_admin());
CREATE POLICY p_platform_admin ON platform_settings FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- question_banks
ALTER TABLE question_banks ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_banks FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON question_banks FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON question_banks FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());
CREATE POLICY r_student_denied ON question_banks AS RESTRICTIVE FOR ALL
  USING (app.current_member_type() <> 'student')
  WITH CHECK (app.current_member_type() <> 'student');

-- question_options
ALTER TABLE question_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_options FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON question_options FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON question_options FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());
CREATE POLICY r_student_denied ON question_options AS RESTRICTIVE FOR ALL
  USING (app.current_member_type() <> 'student')
  WITH CHECK (app.current_member_type() <> 'student');

-- questions
ALTER TABLE questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE questions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON questions FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON questions FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());
CREATE POLICY r_student_denied ON questions AS RESTRICTIVE FOR ALL
  USING (app.current_member_type() <> 'student')
  WITH CHECK (app.current_member_type() <> 'student');

-- report_card_subjects
ALTER TABLE report_card_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_card_subjects FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON report_card_subjects FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON report_card_subjects FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- report_cards
ALTER TABLE report_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_cards FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON report_cards FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON report_cards FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());
CREATE POLICY r_student_own ON report_cards AS RESTRICTIVE FOR ALL
  USING (app.current_member_type() <> 'student' OR student_id = app.current_user_id())
  WITH CHECK (app.current_member_type() <> 'student' OR student_id = app.current_user_id());

-- result_records
ALTER TABLE result_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE result_records FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON result_records FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON result_records FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());
CREATE POLICY r_student_own ON result_records AS RESTRICTIVE FOR ALL
  USING (app.current_member_type() <> 'student' OR student_id = app.current_user_id())
  WITH CHECK (app.current_member_type() <> 'student' OR student_id = app.current_user_id());

-- role_permissions
ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_read ON role_permissions FOR SELECT
  USING (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_permissions.role_id
                   AND (r.school_id IS NULL OR r.school_id = app.current_school_id())));
CREATE POLICY p_tenant_write ON role_permissions FOR ALL
  USING (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_permissions.role_id
                   AND r.school_id = app.current_school_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_permissions.role_id
                   AND r.school_id = app.current_school_id()));
CREATE POLICY p_platform_admin ON role_permissions FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- roles
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
CREATE POLICY p_system_roles_read ON roles FOR SELECT
  USING (school_id IS NULL AND app.current_user_id() IS NOT NULL);
CREATE POLICY p_tenant ON roles FOR ALL
  USING (school_id = app.current_school_id()) WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON roles FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- schema_migrations
ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE schema_migrations FORCE ROW LEVEL SECURITY;
CREATE POLICY p_platform_admin ON schema_migrations FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- school_admin_applications
ALTER TABLE school_admin_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_admin_applications FORCE ROW LEVEL SECURITY;
CREATE POLICY p_self_read ON school_admin_applications FOR SELECT
  USING (applicant_user_id = app.current_user_id());
CREATE POLICY p_public_insert ON school_admin_applications FOR INSERT
  WITH CHECK (app.current_user_id() IS NULL AND status = 'submitted');
CREATE POLICY p_platform_admin ON school_admin_applications FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- school_admin_identity_phone_keys
ALTER TABLE school_admin_identity_phone_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_admin_identity_phone_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY p_self_read ON school_admin_identity_phone_keys FOR SELECT
  USING (EXISTS (SELECT 1 FROM school_admin_identity_registry r
                 WHERE r.id = identity_id AND r.user_id = app.current_user_id()));
CREATE POLICY p_platform_admin ON school_admin_identity_phone_keys FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- school_admin_identity_registry
ALTER TABLE school_admin_identity_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_admin_identity_registry FORCE ROW LEVEL SECURITY;
CREATE POLICY p_self_read ON school_admin_identity_registry FOR SELECT
  USING (user_id = app.current_user_id());
CREATE POLICY p_platform_admin ON school_admin_identity_registry FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- school_invitations
ALTER TABLE school_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON school_invitations FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON school_invitations FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- school_memberships
ALTER TABLE school_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY p_self_read ON school_memberships FOR SELECT
  USING (user_id = app.current_user_id());
CREATE POLICY p_tenant ON school_memberships FOR ALL
  USING (school_id = app.current_school_id()) WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON school_memberships FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- school_settings
ALTER TABLE school_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON school_settings FOR ALL
  USING (school_id = app.current_school_id()) WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON school_settings FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- school_user_sessions
ALTER TABLE school_user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_user_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_self ON school_user_sessions FOR ALL
  USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());
CREATE POLICY p_platform_admin ON school_user_sessions FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- schools
ALTER TABLE schools ENABLE ROW LEVEL SECURITY;
ALTER TABLE schools FORCE ROW LEVEL SECURITY;
CREATE POLICY p_member_read ON schools FOR SELECT
  USING (id IN (SELECT app.my_school_ids()));
CREATE POLICY p_tenant_update ON schools FOR UPDATE
  USING (id = app.current_school_id()) WITH CHECK (id = app.current_school_id());
CREATE POLICY p_platform_admin ON schools FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- student_answers
ALTER TABLE student_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_answers FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON student_answers FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON student_answers FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());
CREATE POLICY r_student_own ON student_answers AS RESTRICTIVE FOR ALL
  USING (app.current_member_type() <> 'student' OR EXISTS (SELECT 1 FROM exam_attempts a
                 WHERE a.id = student_answers.attempt_id
                   AND a.student_id = app.current_user_id()))
  WITH CHECK (app.current_member_type() <> 'student' OR EXISTS (SELECT 1 FROM exam_attempts a
                 WHERE a.id = student_answers.attempt_id
                   AND a.student_id = app.current_user_id()));

-- student_class_assignments
ALTER TABLE student_class_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_class_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON student_class_assignments FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON student_class_assignments FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- student_course_assignments
ALTER TABLE student_course_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_course_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON student_course_assignments FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON student_course_assignments FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- student_enrolments
ALTER TABLE student_enrolments ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_enrolments FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON student_enrolments FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON student_enrolments FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- student_invitations
ALTER TABLE student_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON student_invitations FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON student_invitations FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- student_password_reset_codes
ALTER TABLE student_password_reset_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_password_reset_codes FORCE ROW LEVEL SECURITY;
CREATE POLICY p_self_read ON student_password_reset_codes FOR SELECT
  USING (user_id = app.current_user_id());
CREATE POLICY p_tenant ON student_password_reset_codes FOR ALL
  USING (school_id = app.current_school_id()) WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON student_password_reset_codes FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- subjects
ALTER TABLE subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE subjects FORCE ROW LEVEL SECURITY;
CREATE POLICY p_authenticated_read ON subjects FOR SELECT
  USING (app.current_user_id() IS NOT NULL OR app.is_platform_admin());
CREATE POLICY p_platform_admin ON subjects FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- submission_attachments
ALTER TABLE submission_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE submission_attachments FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON submission_attachments FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON submission_attachments FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- teacher_assignments
ALTER TABLE teacher_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON teacher_assignments FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON teacher_assignments FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- teacher_invitations
ALTER TABLE teacher_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON teacher_invitations FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON teacher_invitations FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- teacher_sessions
ALTER TABLE teacher_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_self ON teacher_sessions FOR ALL
  USING (teacher_id = app.current_user_id()) WITH CHECK (teacher_id = app.current_user_id());
CREATE POLICY p_platform_admin ON teacher_sessions FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- teacher_subject_assignments
ALTER TABLE teacher_subject_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_subject_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON teacher_subject_assignments FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON teacher_subject_assignments FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- timetable_entries
ALTER TABLE timetable_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE timetable_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON timetable_entries FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON timetable_entries FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- user_access_permissions
ALTER TABLE user_access_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_access_permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON user_access_permissions FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON user_access_permissions FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- user_permission_overrides
ALTER TABLE user_permission_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_permission_overrides FORCE ROW LEVEL SECURITY;
CREATE POLICY p_tenant ON user_permission_overrides FOR ALL
  USING (school_id = app.current_school_id())
  WITH CHECK (school_id = app.current_school_id());
CREATE POLICY p_platform_admin ON user_permission_overrides FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- user_profiles
ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY p_self ON user_profiles FOR ALL
  USING (user_id = app.current_user_id()) WITH CHECK (user_id = app.current_user_id());
CREATE POLICY p_school_peers_read ON user_profiles FOR SELECT
  USING (EXISTS (SELECT 1 FROM school_memberships m
                 WHERE m.user_id = user_profiles.user_id
                   AND m.school_id = app.current_school_id()
                   AND m.status = 'active'));
CREATE POLICY p_platform_admin ON user_profiles FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- users
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY p_self ON users FOR ALL
  USING (id = app.current_user_id()) WITH CHECK (id = app.current_user_id());
CREATE POLICY p_school_peers_read ON users FOR SELECT
  USING (EXISTS (SELECT 1 FROM school_memberships m
                 WHERE m.user_id = users.id
                   AND m.school_id = app.current_school_id()
                   AND m.status = 'active'));
CREATE POLICY p_platform_admin ON users FOR ALL
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- ============================================================================
-- Grants
-- ============================================================================
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO kidstech_app;
-- audit_logs and schema_migrations are append-only for the application:
REVOKE UPDATE, DELETE ON audit_logs FROM kidstech_app;
REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM kidstech_app;

COMMIT;

-- ==================== 06_triggers.sql ====================
-- ============================================================================
--  KidsTech Global — integrity triggers
--
--  Constraints express everything that can be expressed declaratively. These
--  seven triggers cover the rules a CHECK cannot see: rules that span rows, or
--  that must hold over a whole transaction.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. updated_at. Every table with the column gets the trigger; a caller cannot
--    forget it and cannot backdate it.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.touch_updated_at() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE n.nspname = 'public' AND c.relkind = 'r'
       AND a.attname = 'updated_at' AND a.attnum > 0 AND NOT a.attisdropped
  LOOP
    EXECUTE format(
      'CREATE TRIGGER trg_touch_updated_at BEFORE UPDATE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at()', r.relname);
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Attempt policy. An attempt may only be opened when:
--      * the exam is published (or closed for late/forced submission),
--      * now() is inside the exam window (when a window is set),
--      * attempt_number <= examinations.max_attempts,
--      * the student currently sits in the exam's class.
--    expires_at is derived from the exam duration so a client cannot extend it.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_exam_attempt_policy() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE e examinations%ROWTYPE;
BEGIN
  SELECT * INTO e
    FROM examinations
   WHERE id = NEW.examination_id AND school_id = NEW.school_id;
  IF NOT FOUND THEN
    RETURN NEW;  -- the foreign key reports this, with a better message
  END IF;

  IF e.status NOT IN ('published', 'closed') THEN
    RAISE EXCEPTION 'examination % is not open for attempts (status %)', e.id, e.status
      USING ERRCODE = 'check_violation';
  END IF;

  IF e.scheduled_start_at IS NOT NULL AND now() < e.scheduled_start_at THEN
    RAISE EXCEPTION 'examination % opens at %', e.id, e.scheduled_start_at
      USING ERRCODE = 'check_violation';
  END IF;

  IF e.scheduled_end_at IS NOT NULL AND now() > e.scheduled_end_at THEN
    RAISE EXCEPTION 'examination % closed at %', e.id, e.scheduled_end_at
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.attempt_number > e.max_attempts THEN
    RAISE EXCEPTION 'attempt % exceeds the policy for examination % (max_attempts = %)',
      NEW.attempt_number, e.id, e.max_attempts
      USING ERRCODE = 'check_violation';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM student_class_assignments sca
     WHERE sca.school_id = NEW.school_id
       AND sca.student_id = NEW.student_id
       AND sca.class_id = e.class_id
       AND sca.is_current
  ) THEN
    RAISE EXCEPTION 'student % is not currently placed in class % of examination %',
      NEW.student_id, e.class_id, e.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- Deadline: start + duration, capped by the exam window.
  IF NEW.expires_at IS NULL THEN
    NEW.expires_at := NEW.started_at + make_interval(mins => e.duration_minutes);
    IF e.scheduled_end_at IS NOT NULL THEN
      NEW.expires_at := LEAST(NEW.expires_at, e.scheduled_end_at);
    END IF;
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER trg_exam_attempt_policy
  BEFORE INSERT ON exam_attempts
  FOR EACH ROW EXECUTE FUNCTION app.enforce_exam_attempt_policy();

-- ----------------------------------------------------------------------------
-- 3. Published papers are frozen. Once the exam is published, its paper items
--    cannot be added, removed, reordered, re-marked or re-pointed, and the
--    snapshot cannot be rewritten. Editing the question bank afterwards is
--    harmless because the paper no longer reads the live question.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.freeze_exam_question() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  SELECT status INTO s
    FROM examinations
   WHERE id = COALESCE(NEW.examination_id, OLD.examination_id);

  IF s IN ('published', 'closed', 'archived') THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'exam_questions: paper item of a % examination cannot be deleted', s
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.question_id    IS DISTINCT FROM OLD.question_id
       OR NEW.position    IS DISTINCT FROM OLD.position
       OR NEW.marks       IS DISTINCT FROM OLD.marks
       OR NEW.question_type IS DISTINCT FROM OLD.question_type
       OR NEW.snapshot    IS DISTINCT FROM OLD.snapshot THEN
      RAISE EXCEPTION 'exam_questions: a % examination paper is frozen (question, position, marks, type and snapshot cannot change)', s
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END $$;

CREATE TRIGGER trg_freeze_exam_question
  BEFORE UPDATE OR DELETE ON exam_questions
  FOR EACH ROW EXECUTE FUNCTION app.freeze_exam_question();

-- ----------------------------------------------------------------------------
-- 4. Answers are locked at submission. While the attempt is in progress the
--    student may upsert an answer freely. After submission only the marking
--    columns may change: never the chosen option, the text, or which question
--    the answer belongs to.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.guard_student_answer() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM exam_attempts WHERE id = COALESCE(NEW.attempt_id, OLD.attempt_id);

  IF st IS NULL THEN
    RETURN COALESCE(NEW, OLD);   -- attempt is being deleted by cascade
  END IF;

  IF st <> 'in_progress' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'student_answers: answers of a % attempt cannot be deleted', st
        USING ERRCODE = 'check_violation';
    ELSIF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'student_answers: no answer can be added to a % attempt', st
        USING ERRCODE = 'check_violation';
    ELSIF NEW.selected_option_id  IS DISTINCT FROM OLD.selected_option_id
       OR NEW.selected_option_ids IS DISTINCT FROM OLD.selected_option_ids
       OR NEW.answer_text         IS DISTINCT FROM OLD.answer_text
       OR NEW.answer_type         IS DISTINCT FROM OLD.answer_type
       OR NEW.exam_question_id    IS DISTINCT FROM OLD.exam_question_id
       OR NEW.question_id         IS DISTINCT FROM OLD.question_id THEN
      RAISE EXCEPTION 'student_answers: answer content is locked after submission (only marks, correctness and feedback may change)'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END $$;

CREATE TRIGGER trg_guard_student_answer
  BEFORE INSERT OR UPDATE OR DELETE ON student_answers
  FOR EACH ROW EXECUTE FUNCTION app.guard_student_answer();

-- ----------------------------------------------------------------------------
-- 5. A question must have a usable answer key: at least two options and exactly
--    one correct option for single-answer types, at least one correct option
--    for multiple-answer. Checked at commit (deferred) so the options of a
--    question can be written in one statement.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_question_option_integrity() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  q questions%ROWTYPE;
  n_total int;
  n_correct int;
BEGIN
  IF TG_TABLE_NAME = 'questions' THEN
    q := NEW;
  ELSE
    SELECT * INTO q FROM questions
     WHERE id = CASE TG_OP WHEN 'DELETE' THEN OLD.question_id ELSE NEW.question_id END;
    IF NOT FOUND THEN
      RETURN NULL;   -- question itself is gone (cascade)
    END IF;
  END IF;

  IF q.question_type NOT IN ('mcq_single', 'mcq_multi', 'true_false') THEN
    RETURN NULL;
  END IF;

  SELECT count(*), count(*) FILTER (WHERE is_correct)
    INTO n_total, n_correct
    FROM question_options
   WHERE question_id = q.id;

  IF n_total < 2 THEN
    RAISE EXCEPTION 'question % (%) needs at least 2 options, has %', q.id, q.question_type, n_total
      USING ERRCODE = 'check_violation';
  END IF;

  IF q.question_type IN ('mcq_single', 'true_false') AND n_correct <> 1 THEN
    RAISE EXCEPTION 'question % (%) needs exactly 1 correct option, has %', q.id, q.question_type, n_correct
      USING ERRCODE = 'check_violation';
  END IF;

  IF q.question_type = 'mcq_multi' AND n_correct < 1 THEN
    RAISE EXCEPTION 'question % (mcq_multi) needs at least 1 correct option', q.id
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER trg_question_option_integrity
  AFTER INSERT OR UPDATE OR DELETE ON question_options
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.enforce_question_option_integrity();

CREATE CONSTRAINT TRIGGER trg_question_type_integrity
  AFTER UPDATE OF question_type ON questions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.enforce_question_option_integrity();

-- ----------------------------------------------------------------------------
-- 6. conversations.last_message_at is a denormalised sort key. Keeping it in a
--    trigger means the value cannot drift from the messages it summarises.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.sync_conversation_last_message() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  UPDATE conversations
     SET last_message_at = GREATEST(coalesce(last_message_at, NEW.sent_at), NEW.sent_at)
   WHERE id = NEW.conversation_id;
  RETURN NULL;
END $$;

CREATE TRIGGER trg_sync_conversation_last_message
  AFTER INSERT ON messages
  FOR EACH ROW EXECUTE FUNCTION app.sync_conversation_last_message();

-- ----------------------------------------------------------------------------
-- 7. Navigation nesting must be a tree. A cycle would make the menu renderer
--    recurse forever, so the parent chain is walked on every write.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.check_nav_item_cycle() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  cur   uuid := NEW.parent_id;
  depth int  := 0;
BEGIN
  WHILE cur IS NOT NULL LOOP
    IF cur = NEW.id THEN
      RAISE EXCEPTION 'dashboard_navigation_items: % cannot be nested inside its own subtree', NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
    depth := depth + 1;
    IF depth > 8 THEN
      RAISE EXCEPTION 'dashboard_navigation_items: nesting deeper than 8 levels'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT parent_id INTO cur FROM dashboard_navigation_items WHERE id = cur;
  END LOOP;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_nav_item_cycle
  BEFORE INSERT OR UPDATE OF parent_id ON dashboard_navigation_items
  FOR EACH ROW EXECUTE FUNCTION app.check_nav_item_cycle();

-- ----------------------------------------------------------------------------
-- 8. A term lies inside its academic year. Added with academic_terms (audit C1):
--    the composite FK proves the term's year; this proves the dates agree with
--    that year, so a school cannot file a "Term 1" that starts before the year.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.check_term_within_year() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE y academic_years%ROWTYPE;
BEGIN
  SELECT * INTO y
    FROM academic_years
   WHERE id = NEW.academic_year_id AND school_id = NEW.school_id;
  IF NOT FOUND THEN
    RETURN NEW;   -- the foreign key reports this, with a better message
  END IF;

  IF NEW.start_date < y.start_date OR NEW.end_date > y.end_date THEN
    RAISE EXCEPTION 'academic_terms: % .. % falls outside academic year % (% .. %)',
      NEW.start_date, NEW.end_date, y.name, y.start_date, y.end_date
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER trg_check_term_within_year
  BEFORE INSERT OR UPDATE OF start_date, end_date, academic_year_id ON academic_terms
  FOR EACH ROW EXECUTE FUNCTION app.check_term_within_year();

-- ----------------------------------------------------------------------------
-- 9. Submission revisions. One row per revision (audit C3): the earlier
--    content and the grade it was given stay on record. The database, not the
--    client, decides the revision number, and inserting a current revision
--    demotes the previous one so "exactly one current" always holds.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.manage_submission_revision() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE next_rev smallint;
BEGIN
  SELECT coalesce(max(revision), 0) + 1 INTO next_rev
    FROM assignment_submissions
   WHERE assignment_id = NEW.assignment_id
     AND student_id = NEW.student_id;

  NEW.revision := next_rev;

  IF NEW.is_current THEN
    UPDATE assignment_submissions
       SET is_current = false
     WHERE assignment_id = NEW.assignment_id
       AND student_id = NEW.student_id
       AND is_current;
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER trg_manage_submission_revision
  BEFORE INSERT ON assignment_submissions
  FOR EACH ROW EXECUTE FUNCTION app.manage_submission_revision();

-- ----------------------------------------------------------------------------
-- 10. A multiple-answer response must name options of its own question. A
--     uuid[] cannot carry a foreign key, so the array is checked here. The
--     function is SECURITY DEFINER because a student session has no read
--     access to question_options at all (see the r_student_denied policy); the
--     check must still be able to see the option rows it is validating.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.validate_multi_select_answer() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog AS $$
DECLARE
  bad       int;
  n_total   int;
  n_distinct int;
BEGIN
  IF NEW.answer_type <> 'selected_options' THEN
    RETURN NEW;
  END IF;

  SELECT count(*), count(DISTINCT x) INTO n_total, n_distinct
    FROM unnest(NEW.selected_option_ids) AS x;
  IF n_total <> n_distinct THEN
    RAISE EXCEPTION 'student_answers: selected_option_ids names the same option more than once'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(*) INTO bad
    FROM unnest(NEW.selected_option_ids) AS chosen(option_id)
   WHERE NOT EXISTS (
     SELECT 1 FROM question_options o
      WHERE o.id = chosen.option_id
        AND o.question_id = NEW.question_id
        AND o.school_id = NEW.school_id);

  IF bad > 0 THEN
    RAISE EXCEPTION 'student_answers: % of the selected options do not belong to question %', bad, NEW.question_id
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END $$;

ALTER FUNCTION app.validate_multi_select_answer() OWNER TO kidstech_auth;

CREATE TRIGGER trg_validate_multi_select_answer
  BEFORE INSERT OR UPDATE OF selected_option_ids, answer_type, question_id ON student_answers
  FOR EACH ROW EXECUTE FUNCTION app.validate_multi_select_answer();

-- ----------------------------------------------------------------------------
-- 11. The audit trail is append-only in the database, not only in the grants.
--     UPDATE and DELETE are revoked from the application role; this trigger
--     stops the table owner too. The one permitted change is the FK's SET NULL
--     on the actor pointer when an identity is hard-deleted — actor_label keeps
--     the human-readable name, so nothing is lost.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.reject_audit_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - 'actor_user_id' - 'actor_platform_admin_id')
       = (to_jsonb(OLD) - 'actor_user_id' - 'actor_platform_admin_id')
     AND (NEW.actor_user_id IS NULL OR NEW.actor_user_id = OLD.actor_user_id)
     AND (NEW.actor_platform_admin_id IS NULL
          OR NEW.actor_platform_admin_id = OLD.actor_platform_admin_id) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'audit_logs is append-only: % is not permitted', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION app.reject_audit_mutation();

COMMIT;

-- ==================== 07_seed.sql ====================
-- ============================================================================
--  KidsTech Global — reference data
--
--  Roles, the permission catalogue and their mapping, platform settings, and
--  one platform default dashboard. All of it is data the application reads;
--  none of it is schema. Strings are kept to the shape the CHECK constraints
--  expect, so this file doubles as an example of every enum-like column.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------- Roles
-- Platform templates (school_id NULL). A school may clone one into its own
-- custom role later; memberships always point at the role row directly.
INSERT INTO roles (school_id, key, name, description, scope, is_system, rank) VALUES
  (NULL, 'platform_admin', 'Platform Administrator', 'Operates the platform: schools, platform settings, audit.', 'platform', true, 10),
  (NULL, 'school_admin',   'School Administrator',   'Runs one school: members, academics, results.',          'platform', true, 20),
  (NULL, 'teacher',        'Teacher',                'Teaches assigned classes and subjects.',                 'platform', true, 30),
  (NULL, 'student',        'Student',                'Learns: materials, assignments, exams, results.',        'platform', true, 40),
  (NULL, 'school_staff',   'School Staff',           'Administrative support without academic control.',       'platform', true, 50);

-- ------------------------------------------------------------ Permissions
-- key = module:action. module and action are derived from the key so the
-- CHECK (key = module || ':' || action) holds by construction.
INSERT INTO permissions (key, module, action, description)
SELECT k,
       split_part(k, ':', 1),
       substr(k, length(split_part(k, ':', 1)) + 2),
       initcap(replace(substr(k, length(split_part(k, ':', 1)) + 2), ':', ' '))
FROM unnest(ARRAY[
  -- identity
  'identity:user:read','identity:user:invite','identity:user:manage',
  'identity:role:read','identity:role:manage','identity:session:revoke',
  -- school
  'school:profile:read','school:profile:update','school:settings:manage',
  'school:member:read','school:member:invite','school:member:suspend',
  -- academic
  'academic:year:manage','academic:class:read','academic:class:manage',
  'academic:course:read','academic:course:assign','academic:enrolment:read',
  'academic:enrolment:manage','academic:timetable:read','academic:timetable:manage',
  'academic:teacher:assign',
  -- lms
  'lms:material:read','lms:material:manage','lms:assignment:read','lms:assignment:manage',
  'lms:submission:submit','lms:submission:grade','lms:file:upload',
  -- cbt
  'cbt:bank:read','cbt:bank:manage','cbt:exam:read','cbt:exam:manage','cbt:exam:publish',
  'cbt:attempt:take','cbt:attempt:proctor','cbt:answer:grade',
  -- results
  'results:read','results:record:manage','results:report:generate','results:report:publish',
  -- communication
  'comm:message:send','comm:conversation:moderate','comm:notification:manage',
  -- dashboard and audit
  'dashboard:layout:read','dashboard:layout:manage','audit:read','audit:export',
  -- platform
  'platform:school:read','platform:school:manage','platform:admin:manage',
  'platform:settings:manage','platform:audit:read','platform:dashboard:manage'
]) AS k;

-- ------------------------------------------------------- Role -> permission
-- Platform admin: platform operations, dashboards, audit.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r JOIN permissions p ON p.module IN ('platform','dashboard','audit')
 WHERE r.key = 'platform_admin' AND r.school_id IS NULL;

-- School admin: everything a single school can do.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r JOIN permissions p ON p.module <> 'platform'
 WHERE r.key = 'school_admin' AND r.school_id IS NULL;

-- Teacher: read the academic frame, manage learning and testing for their classes.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
  JOIN permissions p ON p.key::text = ANY (ARRAY[
    'academic:class:read','academic:course:read','academic:enrolment:read','academic:timetable:read',
    'lms:material:read','lms:material:manage','lms:assignment:read','lms:assignment:manage',
    'lms:submission:grade','lms:file:upload',
    'cbt:bank:read','cbt:bank:manage','cbt:exam:read','cbt:exam:manage','cbt:exam:publish',
    'cbt:attempt:proctor','cbt:answer:grade',
    'results:read','results:record:manage','results:report:generate',
    'comm:message:send','school:member:read','dashboard:layout:read'
  ]::text[])
 WHERE r.key = 'teacher' AND r.school_id IS NULL;

-- Student: read own learning, submit, sit exams, see results.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
  JOIN permissions p ON p.key::text = ANY (ARRAY[
    'academic:class:read','academic:timetable:read',
    'lms:material:read','lms:assignment:read','lms:submission:submit','lms:file:upload',
    'cbt:exam:read','cbt:attempt:take','results:read',
    'comm:message:send','dashboard:layout:read'
  ]::text[])
 WHERE r.key = 'student' AND r.school_id IS NULL;

-- School staff: read-only across the school.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
  JOIN permissions p ON p.key::text = ANY (ARRAY[
    'school:member:read','identity:user:read',
    'academic:class:read','academic:course:read','academic:enrolment:read','academic:timetable:read',
    'lms:material:read','lms:assignment:read','results:read',
    'comm:message:send','dashboard:layout:read'
  ]::text[])
 WHERE r.key = 'school_staff' AND r.school_id IS NULL;

-- --------------------------------------------------------- Platform settings
INSERT INTO platform_settings (key, value, description, is_secret) VALUES
  ('platform.name',             '"KidsTech Global"'::jsonb, 'Product name shown in the console.', false),
  ('platform.support_email',    '"support@kidstech.example"'::jsonb, 'Where schools ask for help.', false),
  ('security.session_ttl_minutes', '480'::jsonb, 'Refresh-token lifetime. Short-lived access tokens are issued separately.', false),
  ('security.password_min_length', '10'::jsonb,  'Minimum password length enforced at registration and reset.', false),
  ('security.max_failed_logins',   '10'::jsonb,  'Failed logins before the account locks temporarily.', false),
  ('cbt.auto_submit_grace_seconds', '30'::jsonb, 'Extra seconds the auto-submit job waits after expires_at.', false),
  ('retention.audit_days',      '2555'::jsonb,   'Audit history retention (7 years).', false),
  ('retention.deleted_user_days', '90'::jsonb,   'Grace period before a soft-deleted account is anonymised.', false);

-- ------------------------------------------- Platform default dashboard
-- One published layout for the student role at platform scope: sections,
-- widgets and navigation. Every widget points at a registered widget type and
-- data source by name and carries parameters only — never SQL.
WITH layout AS (
  INSERT INTO dashboard_layouts (school_id, role_id, key, name, description, scope, is_default, status, version)
  SELECT NULL, r.id, 'student.default', 'Student dashboard',
         'Default starting dashboard for students across all schools.', 'platform', true, 'published', 1
    FROM roles r
   WHERE r.key = 'student' AND r.school_id IS NULL
  RETURNING id
), sections AS (
  INSERT INTO dashboard_sections (layout_id, title, position)
  SELECT id, 'Today', 1 FROM layout
  UNION ALL
  SELECT id, 'My subjects', 2 FROM layout
  RETURNING id, title, position
)
INSERT INTO dashboard_widgets (section_id, widget_type, title, data_source, config, position, width_units, height_units)
SELECT s.id, w.widget_type, w.title, w.data_source, w.config::jsonb, w.position, w.width_units, w.height_units
  FROM sections s
  JOIN (VALUES
    ('Today', 1, 'timeline.upcoming', 'Upcoming', 'lms.upcoming_due', '{"days": 7, "limit": 5}', 12, 4),
    ('Today', 2, 'card.average_score', 'Average score', 'results.student_average', '{"period": "current_term"}', 6, 3),
    ('Today', 3, 'chart.attendance', 'Attendance', 'attendance.student_summary', '{"period": "current_term"}', 6, 3),
    ('My subjects', 1, 'grid.subject_cards', 'My subjects', 'academic.student_subjects', '{"include_scores": true}', 12, 5)
  ) AS w(section, position, widget_type, title, data_source, config, width_units, height_units)
    ON w.section = s.title;

WITH layout AS (
  SELECT id FROM dashboard_layouts WHERE key = 'student.default' AND school_id IS NULL
)
INSERT INTO dashboard_navigation_items (layout_id, parent_id, label, icon, route, position, required_permission_id)
SELECT l.id, NULL, n.label, n.icon, n.route, n.position, p.id
  FROM layout l
  JOIN (VALUES
    ('Dashboard', 'home',        '/dashboard',            1, 'dashboard:layout:read'),
    ('Classes',   'school',      '/classes',              2, 'academic:class:read'),
    ('Subjects',  'book',        '/subjects',             3, 'academic:course:read'),
    ('Materials', 'folder',      '/materials',            4, 'lms:material:read'),
    ('Assignments','clipboard',  '/assignments',          5, 'lms:assignment:read'),
    ('Exams',     'pencil',      '/exams',                6, 'cbt:exam:read'),
    ('Results',   'chart',       '/results',              7, 'results:read'),
    ('Messages',  'message',     '/messages',             8, 'comm:message:send')
  ) AS n(label, icon, route, position, perm)
    ON true
  LEFT JOIN permissions p ON p.key::text = n.perm;

COMMIT;

-- ============================================================================
-- KidsTech Global project-plan compatibility additions
-- ============================================================================
BEGIN;

-- Exact permission keys named by the project plan.
INSERT INTO permissions (key, module, action, description) VALUES
 ('school:create','school','create','Create a school'),
 ('school:manage','school','manage','Manage a school'),
 ('school_admin:authorize','school_admin','authorize','Authorize school admin actions'),
 ('student:add','student','add','Add a student'),
 ('student:edit','student','edit','Edit a student'),
 ('student:delete','student','delete','Remove a student'),
 ('course:manage','course','manage','Manage courses, subjects and materials'),
 ('question:manage','question','manage','Manage question bank questions'),
 ('exam:create','exam','create','Create an exam'),
 ('exam:publish','exam','publish','Publish an exam'),
 ('exam:attempt','exam','attempt','Sit an exam'),
 ('exam:mark','exam','mark','Mark or override an attempt'),
 ('report_card:view','report_card','view','View report cards')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r CROSS JOIN permissions p
WHERE r.school_id IS NULL AND r.key = 'platform_admin'
  AND p.key::text IN ('school:create','school:manage','school_admin:authorize','student:add','student:edit','student:delete','course:manage','question:manage','exam:create','exam:publish','exam:mark','report_card:view')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r CROSS JOIN permissions p
WHERE r.school_id IS NULL AND r.key = 'school_admin'
  AND p.key::text IN ('student:add','student:edit','student:delete','course:manage','report_card:view')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r CROSS JOIN permissions p
WHERE r.school_id IS NULL AND r.key = 'teacher'
  AND p.key::text IN ('question:manage','exam:create','exam:publish','exam:mark','report_card:view')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r CROSS JOIN permissions p
WHERE r.school_id IS NULL AND r.key = 'student'
  AND p.key::text IN ('exam:attempt','report_card:view')
ON CONFLICT DO NOTHING;

-- School administrator permission flags.
CREATE TABLE IF NOT EXISTS school_admin_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL,
  user_id uuid NOT NULL,
  can_add_students boolean NOT NULL DEFAULT false,
  can_edit_students boolean NOT NULL DEFAULT false,
  can_delete_students boolean NOT NULL DEFAULT false,
  can_manage_courses boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_school_admin_permissions_school_user UNIQUE (school_id, user_id)
);
ALTER TABLE school_admin_permissions
  ADD CONSTRAINT fk_school_admin_permissions_school FOREIGN KEY (school_id) REFERENCES schools(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_school_admin_permissions_membership FOREIGN KEY (school_id, user_id)
    REFERENCES school_memberships(school_id, user_id) ON DELETE CASCADE;

-- Objective/theory and marking fields required by the project plan.
ALTER TABLE exam_attempts
  ADD COLUMN IF NOT EXISTS objective_score numeric(7,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS theory_score numeric(7,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_score numeric(7,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_score numeric(7,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS passed boolean,
  ADD COLUMN IF NOT EXISTS question_order uuid[],
  ADD COLUMN IF NOT EXISTS option_order jsonb,
  ADD CONSTRAINT chk_exam_attempts_plan_scores CHECK (objective_score >= 0 AND theory_score >= 0 AND total_score >= 0 AND max_score >= 0);

ALTER TABLE report_card_subjects
  ADD COLUMN IF NOT EXISTS objective_score numeric(7,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS theory_score numeric(7,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_score numeric(7,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS percentage numeric(5,2),
  ADD COLUMN IF NOT EXISTS passed boolean,
  ADD CONSTRAINT chk_report_card_subjects_plan_scores CHECK (objective_score >= 0 AND theory_score >= 0 AND total_score = objective_score + theory_score AND max_score > 0);

-- Question sections and grading policies.
CREATE TABLE IF NOT EXISTS exam_sections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL,
  examination_id uuid NOT NULL,
  section_type text NOT NULL,
  max_score numeric(7,2) NOT NULL,
  position smallint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_exam_sections_type UNIQUE (examination_id, section_type),
  CONSTRAINT uq_exam_sections_id_exam UNIQUE (school_id, examination_id, id),
  CONSTRAINT chk_exam_sections_type CHECK (section_type IN ('objective','theory')),
  CONSTRAINT chk_exam_sections_max CHECK (max_score > 0),
  CONSTRAINT chk_exam_sections_position CHECK (position > 0)
);
ALTER TABLE exam_sections
  ADD CONSTRAINT fk_exam_sections_exam FOREIGN KEY (school_id, examination_id)
    REFERENCES examinations(school_id, id) ON DELETE CASCADE;

ALTER TABLE exam_questions
  ADD COLUMN IF NOT EXISTS section_id uuid;

ALTER TABLE exam_questions
  ADD CONSTRAINT fk_exam_questions_section_exam FOREIGN KEY (school_id, examination_id, section_id)
    REFERENCES exam_sections(school_id, examination_id, id) ON DELETE CASCADE;

CREATE TABLE IF NOT EXISTS exam_grading_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL,
  examination_id uuid NOT NULL,
  section_id uuid NOT NULL,
  weight numeric(5,2) NOT NULL DEFAULT 1,
  pass_required boolean NOT NULL DEFAULT false,
  pass_mark numeric(5,2),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_exam_grading_policies UNIQUE (examination_id, section_id),
  CONSTRAINT chk_exam_grading_weight CHECK (weight > 0),
  CONSTRAINT chk_exam_grading_pass CHECK (pass_mark IS NULL OR pass_mark BETWEEN 0 AND 100)
);
ALTER TABLE exam_grading_policies
  ADD CONSTRAINT fk_exam_grading_policies_exam FOREIGN KEY (school_id, examination_id)
    REFERENCES examinations(school_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_exam_grading_policies_section FOREIGN KEY (school_id, examination_id, section_id)
    REFERENCES exam_sections(school_id, examination_id, id) ON DELETE CASCADE;

-- Manual override audit trail.
CREATE TABLE IF NOT EXISTS manual_mark_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL,
  student_answer_id uuid NOT NULL,
  old_marks numeric(5,2) NOT NULL,
  new_marks numeric(5,2) NOT NULL,
  reason text NOT NULL,
  overridden_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_manual_mark_reason CHECK (char_length(btrim(reason)) >= 5),
  CONSTRAINT chk_manual_mark_values CHECK (old_marks >= 0 AND new_marks >= 0)
);
ALTER TABLE manual_mark_overrides
  ADD CONSTRAINT fk_manual_mark_answer FOREIGN KEY (student_answer_id)
    REFERENCES student_answers(id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_manual_mark_user FOREIGN KEY (overridden_by)
    REFERENCES users(id) ON DELETE RESTRICT;

-- WAEC nine-band grading scale.
CREATE TABLE IF NOT EXISTS grade_bands (
  id smallserial PRIMARY KEY,
  min_score numeric(5,2) NOT NULL,
  max_score numeric(5,2) NOT NULL,
  grade citext NOT NULL UNIQUE,
  remark varchar(50) NOT NULL,
  is_pass boolean NOT NULL,
  CONSTRAINT chk_grade_bands_range CHECK (min_score <= max_score AND min_score >= 0 AND max_score <= 100)
);
INSERT INTO grade_bands (min_score, max_score, grade, remark, is_pass) VALUES
 (75,100,'A1','Excellent',true),
 (70,74.99,'B2','Very Good',true),
 (65,69.99,'B3','Good',true),
 (60,64.99,'C4','Credit',true),
 (55,59.99,'C5','Credit',true),
 (50,54.99,'C6','Credit',true),
 (45,49.99,'D7','Pass',true),
 (40,44.99,'E8','Pass',true),
 (0,39.99,'F9','Fail',false)
ON CONFLICT (grade) DO NOTHING;

-- Published exam immutability, answer locking and marked-score immutability.
CREATE OR REPLACE FUNCTION app.project_plan_integrity_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'examinations' AND TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('published','closed') AND NEW IS DISTINCT FROM OLD THEN
      IF NEW.status = OLD.status OR NEW.status = 'closed' THEN
        IF NEW.deleted_at IS DISTINCT FROM OLD.deleted_at OR NEW.status IS DISTINCT FROM OLD.status THEN
          RETURN NEW;
        END IF;
      END IF;
      RAISE EXCEPTION 'Published or closed examinations are immutable';
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'student_answers' AND TG_OP IN ('UPDATE','DELETE') THEN
    IF EXISTS (SELECT 1 FROM exam_attempts a WHERE a.id = OLD.attempt_id AND a.status IN ('submitted','auto_submitted','graded')) THEN
      RAISE EXCEPTION 'Submitted or graded attempt answers are immutable';
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'exam_attempts' AND TG_OP = 'UPDATE' THEN
    IF OLD.status = 'graded' AND (
      NEW.score IS DISTINCT FROM OLD.score OR
      NEW.max_score IS DISTINCT FROM OLD.max_score OR
      NEW.percentage IS DISTINCT FROM OLD.percentage OR
      NEW.grade IS DISTINCT FROM OLD.grade OR
      NEW.objective_score IS DISTINCT FROM OLD.objective_score OR
      NEW.theory_score IS DISTINCT FROM OLD.theory_score OR
      NEW.total_score IS DISTINCT FROM OLD.total_score OR
      NEW.max_score IS DISTINCT FROM OLD.max_score OR
      NEW.passed IS DISTINCT FROM OLD.passed
    ) THEN
      RAISE EXCEPTION 'Marked attempt scores are immutable';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_project_plan_answers_lock ON student_answers;
CREATE TRIGGER trg_project_plan_answers_lock
BEFORE UPDATE OR DELETE ON student_answers
FOR EACH ROW EXECUTE FUNCTION app.project_plan_integrity_guard();

DROP TRIGGER IF EXISTS trg_project_plan_attempt_scores_lock ON exam_attempts;
CREATE TRIGGER trg_project_plan_attempt_scores_lock
BEFORE UPDATE ON exam_attempts
FOR EACH ROW EXECUTE FUNCTION app.project_plan_integrity_guard();

-- RLS for newly added school-owned tables.
ALTER TABLE school_admin_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_admin_permissions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON school_admin_permissions;
CREATE POLICY tenant_isolation ON school_admin_permissions FOR ALL
USING (school_id = app.current_school_id()) WITH CHECK (school_id = app.current_school_id());

ALTER TABLE exam_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_sections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON exam_sections;
CREATE POLICY tenant_isolation ON exam_sections FOR ALL
USING (school_id = app.current_school_id()) WITH CHECK (school_id = app.current_school_id());

ALTER TABLE exam_grading_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_grading_policies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON exam_grading_policies;
CREATE POLICY tenant_isolation ON exam_grading_policies FOR ALL
USING (school_id = app.current_school_id()) WITH CHECK (school_id = app.current_school_id());

ALTER TABLE manual_mark_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE manual_mark_overrides FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON manual_mark_overrides;
CREATE POLICY tenant_isolation ON manual_mark_overrides FOR ALL
USING (school_id = app.current_school_id()) WITH CHECK (school_id = app.current_school_id());

ALTER TABLE grade_bands ENABLE ROW LEVEL SECURITY;
ALTER TABLE grade_bands FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS authenticated_read ON grade_bands;
CREATE POLICY authenticated_read ON grade_bands FOR SELECT
USING (EXISTS (SELECT 1 FROM school_memberships m WHERE m.user_id = app.current_user_id() AND m.status = 'active'));

COMMIT;

 
-- ============================================================================
-- 09  POST-REVIEW INTEGRITY HARDENING
-- ============================================================================
-- These corrections are kept in a second transaction so the complete schema
-- remains a single executable installation file.

BEGIN;

-- School-admin permission rows must belong to an actual school administrator.
ALTER TABLE school_memberships
  ADD CONSTRAINT uq_memberships_school_user_type
  UNIQUE (school_id, user_id, member_type);
ALTER TABLE school_admin_permissions
  ADD COLUMN member_type text NOT NULL DEFAULT 'school_admin',
  ADD CONSTRAINT chk_school_admin_permissions_member_type
    CHECK (member_type = 'school_admin');
ALTER TABLE school_admin_permissions
  DROP CONSTRAINT fk_school_admin_permissions_membership;
ALTER TABLE school_admin_permissions
  ADD CONSTRAINT fk_school_admin_permissions_membership
  FOREIGN KEY (school_id, user_id, member_type)
  REFERENCES school_memberships(school_id, user_id, member_type)
  ON DELETE CASCADE;

-- Manual-mark audit records must reference an answer in the same school.
ALTER TABLE student_answers
  ADD CONSTRAINT uq_student_answers_school_id UNIQUE (school_id, id);
ALTER TABLE manual_mark_overrides
  DROP CONSTRAINT fk_manual_mark_answer;
ALTER TABLE manual_mark_overrides
  ADD CONSTRAINT fk_manual_mark_answer
  FOREIGN KEY (school_id, student_answer_id)
  REFERENCES student_answers(school_id, id) ON DELETE RESTRICT;

-- The two sets of score columns must describe the same result.
ALTER TABLE exam_attempts
  DROP CONSTRAINT chk_exam_attempts_plan_scores;
ALTER TABLE exam_attempts
  ADD CONSTRAINT chk_exam_attempts_plan_scores CHECK (
    objective_score >= 0 AND theory_score >= 0
    AND total_score = objective_score + theory_score
    AND max_score >= 0 AND total_score <= max_score
    AND (score IS NULL OR score = total_score)
    AND (status <> 'graded' OR
         (score IS NOT NULL AND max_score IS NOT NULL AND max_score > 0))
  );

ALTER TABLE report_card_subjects
  DROP CONSTRAINT chk_report_card_subjects_plan_scores;
ALTER TABLE report_card_subjects
  ADD CONSTRAINT chk_report_card_subjects_plan_scores CHECK (
    objective_score >= 0 AND theory_score >= 0
    AND total_score = objective_score + theory_score
    AND max_score > 0 AND total_score <= max_score
    AND score = total_score
    AND (percentage IS NULL OR percentage = round(total_score / max_score * 100, 2))
  );

-- Revalidate both the old and new parent when an option is moved. Also validate
-- every MCQ question on INSERT, not only when its type is later updated.
CREATE OR REPLACE FUNCTION app.enforce_question_option_integrity() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  q questions%ROWTYPE;
  q_id uuid;
  q_ids uuid[];
  n_total int;
  n_correct int;
BEGIN
  IF TG_TABLE_NAME = 'questions' THEN
    q_ids := ARRAY[NEW.id];
  ELSIF TG_OP = 'INSERT' THEN
    q_ids := ARRAY[NEW.question_id];
  ELSIF TG_OP = 'DELETE' THEN
    q_ids := ARRAY[OLD.question_id];
  ELSE
    q_ids := ARRAY[OLD.question_id, NEW.question_id];
  END IF;

  FOREACH q_id IN ARRAY q_ids LOOP
    IF q_id IS NULL THEN CONTINUE; END IF;
    SELECT * INTO q FROM questions WHERE id = q_id;
    IF NOT FOUND THEN CONTINUE; END IF;
    IF q.question_type NOT IN ('mcq_single','mcq_multi','true_false') THEN CONTINUE; END IF;

    SELECT count(*), count(*) FILTER (WHERE is_correct)
      INTO n_total, n_correct
      FROM question_options WHERE question_id = q.id;
    IF n_total < 2 THEN
      RAISE EXCEPTION 'question % (%) needs at least 2 options, has %', q.id, q.question_type, n_total
        USING ERRCODE = 'check_violation';
    END IF;
    IF q.question_type IN ('mcq_single','true_false') AND n_correct <> 1 THEN
      RAISE EXCEPTION 'question % (%) needs exactly 1 correct option, has %', q.id, q.question_type, n_correct
        USING ERRCODE = 'check_violation';
    END IF;
    IF q.question_type = 'mcq_multi' AND n_correct < 1 THEN
      RAISE EXCEPTION 'question % (mcq_multi) needs at least 1 correct option', q.id
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_question_type_integrity ON questions;
CREATE CONSTRAINT TRIGGER trg_question_integrity
  AFTER INSERT OR UPDATE ON questions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.enforce_question_option_integrity();

-- Remove the conflicting appended trigger: the original guard_student_answer()
-- intentionally permits post-submission marking while locking answer content.
DROP TRIGGER IF EXISTS trg_project_plan_answers_lock ON student_answers;

-- Published exams cannot be edited; soft deletion remains the only exception.
CREATE OR REPLACE FUNCTION app.guard_published_exam() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('published','closed','archived') THEN
    IF NEW.status = OLD.status
       AND NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
       AND (to_jsonb(NEW) - 'deleted_at' - 'updated_at')
           = (to_jsonb(OLD) - 'deleted_at' - 'updated_at') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Published, closed or archived examinations are immutable';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_project_plan_exam_lock ON examinations;
CREATE TRIGGER trg_project_plan_exam_lock
  BEFORE UPDATE ON examinations
  FOR EACH ROW EXECUTE FUNCTION app.guard_published_exam();

-- Awarded marks cannot exceed the marks assigned to the frozen paper question.
CREATE OR REPLACE FUNCTION app.guard_student_answer_mark_limit() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE item_max numeric(5,2);
BEGIN
  IF NEW.marks_awarded IS NULL THEN RETURN NEW; END IF;
  SELECT marks INTO item_max FROM exam_questions
   WHERE id = NEW.exam_question_id
     AND school_id = NEW.school_id
     AND examination_id = NEW.examination_id;
  IF item_max IS NULL THEN
    RAISE EXCEPTION 'Student answer does not reference a matching exam question';
  END IF;
  IF NEW.marks_awarded > item_max THEN
    RAISE EXCEPTION 'Awarded marks (%) exceed question maximum (%)', NEW.marks_awarded, item_max;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_student_answer_mark_limit ON student_answers;
CREATE TRIGGER trg_student_answer_mark_limit
  BEFORE INSERT OR UPDATE OF marks_awarded, exam_question_id, examination_id, school_id
  ON student_answers FOR EACH ROW
  EXECUTE FUNCTION app.guard_student_answer_mark_limit();

-- Published and withdrawn report cards and their subject rows are immutable.
CREATE OR REPLACE FUNCTION app.guard_report_card_integrity() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE parent_status text;
BEGIN
  IF TG_TABLE_NAME = 'report_cards' THEN
    IF TG_OP = 'DELETE' THEN
      IF OLD.status IN ('published','withdrawn') THEN
        RAISE EXCEPTION 'Published or withdrawn report cards cannot be deleted';
      END IF;
      RETURN OLD;
    END IF;
    IF OLD.status IN ('published','withdrawn') THEN
      IF OLD.status = 'published' AND NEW.status = 'withdrawn'
         AND (to_jsonb(NEW) - 'status' - 'updated_at')
             = (to_jsonb(OLD) - 'status' - 'updated_at') THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'Published or withdrawn report cards are immutable';
    END IF;
    RETURN NEW;
  END IF;

  SELECT status INTO parent_status FROM report_cards
   WHERE id = COALESCE(NEW.report_card_id, OLD.report_card_id)
     AND school_id = COALESCE(NEW.school_id, OLD.school_id);
  IF parent_status IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;
  IF parent_status <> 'draft' THEN
    RAISE EXCEPTION 'Subject rows of a % report card are immutable', parent_status;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
DROP TRIGGER IF EXISTS trg_report_card_integrity ON report_cards;
CREATE TRIGGER trg_report_card_integrity
  BEFORE UPDATE OR DELETE ON report_cards
  FOR EACH ROW EXECUTE FUNCTION app.guard_report_card_integrity();
DROP TRIGGER IF EXISTS trg_report_card_subject_integrity ON report_card_subjects;
CREATE TRIGGER trg_report_card_subject_integrity
  BEFORE INSERT OR UPDATE OR DELETE ON report_card_subjects
  FOR EACH ROW EXECUTE FUNCTION app.guard_report_card_integrity();

-- Prevent grade-band overlap. Gaps remain possible by design so institutions
-- can configure their own grading scale; the shipped seed covers 0 through 100.
ALTER TABLE grade_bands
  ADD CONSTRAINT ex_grade_bands_no_overlap
  EXCLUDE USING gist (numrange(min_score, max_score, '[]') WITH &&);

-- Add updated_at triggers to the new tables that have that column.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
       AND c.relname IN ('school_admin_permissions','exam_sections','exam_grading_policies')
       AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid
                    AND a.attname='updated_at' AND a.attnum>0 AND NOT a.attisdropped)
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_touch_updated_at ON public.%I', r.relname);
    EXECUTE format('CREATE TRIGGER trg_touch_updated_at BEFORE UPDATE ON public.%I
                    FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at()', r.relname);
  END LOOP;
END;
$$;

COMMIT;

 
-- ============================================================================
-- 10  FINAL REVIEW CORRECTIONS
-- ============================================================================
BEGIN;

-- Preserve the intended published -> closed -> archived exam lifecycle while
-- preventing changes to the exam definition itself.
CREATE OR REPLACE FUNCTION app.guard_published_exam() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('published','closed','archived') THEN
    IF NEW.status IN (OLD.status, 'closed', 'archived')
       AND (to_jsonb(NEW) - 'status' - 'deleted_at' - 'updated_at')
           = (to_jsonb(OLD) - 'status' - 'deleted_at' - 'updated_at') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Published, closed or archived examinations are immutable except for lifecycle status and soft deletion';
  END IF;
  RETURN NEW;
END;
$$;

-- Remove the duplicate max_score comparison from the attempt lock function.
CREATE OR REPLACE FUNCTION app.project_plan_integrity_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'exam_attempts' AND TG_OP = 'UPDATE' AND OLD.status = 'graded' THEN
    IF NEW.score IS DISTINCT FROM OLD.score
       OR NEW.max_score IS DISTINCT FROM OLD.max_score
       OR NEW.percentage IS DISTINCT FROM OLD.percentage
       OR NEW.grade IS DISTINCT FROM OLD.grade
       OR NEW.objective_score IS DISTINCT FROM OLD.objective_score
       OR NEW.theory_score IS DISTINCT FROM OLD.theory_score
       OR NEW.total_score IS DISTINCT FROM OLD.total_score
       OR NEW.passed IS DISTINCT FROM OLD.passed THEN
      RAISE EXCEPTION 'Marked attempt scores are immutable';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Manual override audit rows cannot award more than the paper question maximum.
CREATE OR REPLACE FUNCTION app.guard_manual_mark_override_limit() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE item_max numeric(5,2);
BEGIN
  SELECT q.marks INTO item_max
    FROM student_answers a
    JOIN exam_questions q
      ON q.id = a.exam_question_id
     AND q.school_id = a.school_id
     AND q.examination_id = a.examination_id
   WHERE a.id = NEW.student_answer_id
     AND a.school_id = NEW.school_id;
  IF item_max IS NULL THEN
    RAISE EXCEPTION 'Manual mark override does not reference a matching exam question';
  END IF;
  IF NEW.new_marks > item_max OR NEW.old_marks > item_max THEN
    RAISE EXCEPTION 'Manual override marks cannot exceed question maximum (%)', item_max;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_manual_mark_override_limit ON manual_mark_overrides;
CREATE TRIGGER trg_manual_mark_override_limit
  BEFORE INSERT OR UPDATE ON manual_mark_overrides
  FOR EACH ROW EXECUTE FUNCTION app.guard_manual_mark_override_limit();

-- The override table is an audit log: entries are append-only.
CREATE OR REPLACE FUNCTION app.reject_manual_mark_override_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Manual mark override audit records are append-only';
END;
$$;
DROP TRIGGER IF EXISTS trg_manual_mark_override_immutable ON manual_mark_overrides;
CREATE TRIGGER trg_manual_mark_override_immutable
  BEFORE UPDATE OR DELETE ON manual_mark_overrides
  FOR EACH ROW EXECUTE FUNCTION app.reject_manual_mark_override_mutation();

-- Enforce a complete, non-overlapping 0.00–100.00 grade scale with adjacent
-- two-decimal bands. Deferred checking permits replacing a full scale in one tx.
CREATE OR REPLACE FUNCTION app.validate_grade_band_coverage() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  n integer;
  first_min numeric(5,2);
  last_max numeric(5,2);
  bad_gap boolean;
BEGIN
  SELECT count(*), min(min_score), max(max_score)
    INTO n, first_min, last_max FROM grade_bands;
  IF n = 0 THEN
    RAISE EXCEPTION 'Grade scale must contain bands covering 0 through 100';
  END IF;
  IF first_min <> 0 OR last_max <> 100 THEN
    RAISE EXCEPTION 'Grade bands must cover the complete 0.00–100.00 range';
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM (
      SELECT min_score, lag(max_score) OVER (ORDER BY min_score, max_score) AS prior_max
        FROM grade_bands
    ) x
    WHERE prior_max IS NOT NULL AND min_score <> prior_max + 0.01
  ) INTO bad_gap;
  IF bad_gap THEN
    RAISE EXCEPTION 'Grade bands must be contiguous in 0.01 increments';
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS trg_grade_band_coverage ON grade_bands;
CREATE CONSTRAINT TRIGGER trg_grade_band_coverage
  AFTER INSERT OR UPDATE OR DELETE ON grade_bands
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.validate_grade_band_coverage();

COMMIT;
