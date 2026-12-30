# KidsTech Global — proposed 30-table database design

> **Repository audit status (30 December 2026): NOT APPROVED FOR MIGRATION.** This is a proposed target model, not a verified replacement for the current KidsTech database. The repository's migration chain and application contracts still depend on several structures omitted below. Do not run this design against an existing database. See §9 for the required corrections and migration gates.

**Proposed reduction from the previously reported 43-table model to 30 tables.** The 43-table baseline has not been reconciled with the current repository. The reduction must not be described as duplication removal until every removed table, function, policy, API contract and data relationship has a tested replacement.

| | Now (yours) | **This** |
|---|---|---|
| Tables | 43 | **30** |
| Foreign keys | — | **72**, all indexed, all with explicit delete action |
| Unique constraints | — | 40 (incl. composite `(school_id, id)` carriers) |
| Check constraints | — | 90 |
| Exclusion constraints | — | 2 (timetable: no class or teacher double-booked) |
| Triggers | — | 31 |
| RLS | — | **30 of 30 forced**, 124 policies (57 of them restrictive) |
| Views | — | 1 (`v_student_results`) |

**Do not use the load command as a migration.** It creates a fresh database and does not transfer existing records. The referenced `kidstech-global-30-schema.sql` and `kidstech-global-30/tests/01_checks.sql` were not present in the inspected `development` branch when this document was audited. Therefore the PostgreSQL 18.7 execution and assertion results in §7 are claims in this document, not independently reproducible repository evidence. Restore and commit the exact SQL and test files before treating those results as verified.

---

## 1. The 30 tables

| Module | N | Tables |
|---|---|---|
| Identity and access | 6 | `users`, `platform_admins`, `permissions`, `role_permissions`, `school_memberships`, `auth_sessions` |
| Tenant and onboarding | 3 | `schools`, `school_admin_applications`, `school_invitations` |
| Academic structure | 7 | `academic_years`, `courses`, `classes`, `class_courses`, `student_enrolments`, `teacher_assignments`, `timetable_entries` |
| Learning | 3 | `learning_materials`, `assignments`, `assignment_submissions` |
| Computer-based testing | 6 | `questions`, `question_options`, `examinations`, `exam_questions`, `exam_attempts`, `student_answers` |
| Results | 1 | `report_cards` (+ view `v_student_results`) |
| Communication | 3 | `conversations`, `messages`, `notifications` |
| Audit | 1 | `audit_logs` |
| **Total** | **30** | |

## 2. Where each of your 43 went

Read this as "the UI/API name → the table to use now".

| Your table | Now | Why |
|---|---|---|
| `users` + `user_profiles` | **`users`** | profile columns inline (phone, avatar, dob, locale, timezone); a 1:1 table at this size is a join on every screen |
| `users.role`, `users.school_id` | **`school_memberships`** | a user has one row per school, with a role; switching membership is switching the active row |
| `roles` | **`role_permissions.role`** (text, CHECK in 4 roles) | the four roles are fixed; a lookup table adds joins and no value |
| `permissions`, `role_permissions` | same names | `permissions.key` is a generated column (`module:action`), so it cannot drift |
| `platform_admins` | **same** | kept separate: operator identity, own credentials, own sessions |
| `platform_admin_sessions`, `school_user_sessions`, `teacher_sessions`, `auth_sessions` | **`auth_sessions`** one table | `session_type`, `school_id`, `platform_admin_id`/`user_id`; the detail tables carried one column each |
| `admin_login_usernames` | `users.username` / `platform_admins.username` | one case-insensitive namespace each, UNIQUE |
| `student_password_reset_codes` | **`users.password_reset_*`** columns | one live token per user; platform admins have the same columns |
| `school_admin_applications` + `school_admin_identity_registry` + `..._phone_keys` | **`school_admin_applications`** | the application *is* the identity record until approval: normalized e-mail/phone for duplicate detection, auth method, google_sub |
| `school_invitations`, `teacher_invitations`, `student_invitations` | **`school_invitations`** | one table, `member_type` = school_admin / teacher / student, student-only columns nullable |
| `schools` + `school_settings` | **`schools.settings jsonb`** | key/value → one JSON document, validated as an object |
| `academic_years` | same | |
| `courses`, `subjects` | **`courses`** | a course *is* the taught subject; "subject" was a second level between course and class with no table between |
| `classes`, `class_courses` | same | `class_courses` still proves a class is offered a course |
| `student_enrolments` + `student_class_assignments` | **`student_enrolments.class_id`** | placement is a column of the enrolment; a mid-year move updates it and is recorded in `audit_logs` |
| `teacher_assignments` + `teacher_subject_assignments` + `class_teacher_assignments` | **`teacher_assignments`** (+ `classes.homeroom_teacher_id`) | the capability table was derivable; homeroom is one column on the class |
| `student_course_assignments` | — | every course a class is offered is available to its students; an elective list would be one more table for a feature you have not built |
| `timetable_entries` | same | still keyed to the teaching assignment; two exclusion constraints stop double-booking |
| `learning_materials` | same + `attachments jsonb` | the join tables became a JSON array of object-store references |
| `assignments` | same + `attachments jsonb` | |
| `assignment_submissions` + `assignment_grades` | **`assignment_submissions`** | a submission is graded once; score/grade/feedback/grader are columns on the same row |
| `questions` + `question_banks` | **`questions`** | the bank was a folder; questions are filtered by `school_id, course_id, question_type` |
| `question_options` | same | `is_correct` stays here; students are denied at RLS |
| `examinations`, `exam_questions`, `exam_attempts`, `student_answers` | same | snapshot freeze, attempt policy, answer lock kept |
| `result_records` | **`v_student_results` view** | a result is either an attempt or a graded submission; storing it again is the one place where two versions of a mark can exist |
| `report_cards` + `report_card_subjects` | **`report_cards.subjects jsonb`** | a published report card is a document; the subject lines are its frozen snapshot |
| `conversations` + (participants) | **`conversations.participant_ids uuid[]`** | the participant list is an array; a trigger proves every id is a member of the school, RLS limits a thread to its participants |
| `messages`, `notifications`, `audit_logs` | same | |

Two things you did **not** have that I did **not** add: an `academic_terms` table (your exams are
scheduled by `examinations.starts_at` / `scheduled_*` and report cards key on a term *string* —
keeping `report_cards.term` text at this table budget), and per-user permission overrides
(`user_permission_overrides`): role grants cover everything you described. Say the word and terms is
a one-table addition later.

---

## 3. The rules that make it hard to break

1. **Tenant key inside every foreign key.** 20 tenant tables carry `school_id NOT NULL` and
   `UNIQUE (school_id, id)`; references are `(school_id, x) → (school_id, id)`. A class of school B can
   not reference school A's year; a student of school A cannot be enrolled in school B's class — the
   database refuses the row (tests 1a–1d).
2. **Membership is the parent of people.** Enrolments, teaching assignments, submissions, attempts,
   answers, report cards reference `school_memberships (school_id, user_id)`, not `users`. A person
   outside the school cannot hold a row in it.
3. **History is frozen, not journaled.** A published paper's items refuse UPDATE/DELETE
   (`exam_questions`), a submitted answer keeps its response and only accepts marks, `audit_logs`
   refuses UPDATE/DELETE even from the table owner.
4. **Policy is data.** `examinations.max_attempts`, `duration_minutes`, `scheduled_start_at/end_at`,
   `shuffle_*`, `release_results` are columns; the attempt trigger enforces all of them and derives
   `expires_at` so a client cannot extend its own time.
5. **Derived values are generated.** `exam_attempts.percentage` and `report_cards.percentage` are
   generated columns; `conversations.last_message_at` is trigger-maintained.
6. **Uniqueness is tenant-scoped and partial where it should be**: one current year per school, one
   enquiry per student/term report card, one submission per student/assignment, one in-progress
   attempt per exam, one open application per e-mail, one open invitation per addressee.

---

## 4. RLS and the session contract

```sql
-- at the start of every transaction, from the verified session
SELECT set_config('app.user_id',     '<user uuid>',          true),
       set_config('app.school_id',   '<selected school uuid>', true),
       set_config('app.member_type', 'student',              true);
-- platform administrators instead: set_config('app.platform_admin_id', '<id>', true)
```

| Actor | Sees | May write |
|---|---|---|
| Platform admin (`app.platform_admin_id`) | everything | everything |
| School user | rows where `school_id = app.school_id` | same, minus what restricts below |
| Student | school rows **plus**: own enrolments, submissions, attempts, answers, results, report cards; **no** question bank, **no** answer key | only own submissions / attempts / answers / messages; staff-authored tables are read-only (restrictive policies) |
| Unauthenticated | nothing | `users` insert (status active/invited) and `school_admin_applications` insert only |

`app.has_permission('cbt:exam:take')` is the single permission check: role → `role_permissions` →
`permissions`. It is evaluated for the active membership; a suspended membership has nothing.
Authorisation stays in the route guard; RLS is the tenant and own-row boundary.

---

## 5. How the built screens map

| Screen | Tables |
|---|---|
| Login, Google auth | `users`, `platform_admins`, `auth_sessions`, `school_memberships` |
| Student registration | `users`, `student_enrolments` |
| School-admin application | `school_admin_applications` (+ `platform_admins` as reviewer) |
| Teacher invitation | `school_invitations` (member_type = teacher) → `users` + `school_memberships` |
| Forgot password | `users.password_reset_*` / `platform_admins.password_reset_*` |
| `/dashboard` (shared shell, membership switch) | `school_memberships`, `role_permissions`, `permissions`, `auth_sessions` |
| Platform — schools, users, applications, courses, exam monitoring, audit, access control, messages | `schools`, `users`, `school_admin_applications`, `courses`, `examinations`, `exam_attempts`, `audit_logs`, `permissions`, `role_permissions`, `conversations`, `messages` |
| School admin — teachers, students, academic, classes, courses, timetable, CBT, reports, settings | `school_memberships`, `student_enrolments`, `academic_years`, `classes`, `class_courses`, `teacher_assignments`, `timetable_entries`, `examinations`, `exam_attempts`, `report_cards`, `schools.settings` |
| Teacher — subjects, class, question bank, exams, marking | `teacher_assignments`, `classes`, `questions`, `question_options`, `examinations`, `exam_questions`, `exam_attempts`, `student_answers` |
| Student — courses, materials, assignments, CBT, results, timetable, notifications, messages | `student_enrolments`, `learning_materials`, `assignments`, `assignment_submissions`, `examinations`, `exam_attempts`, `student_answers`, `v_student_results`, `report_cards`, `timetable_entries`, `notifications`, `conversations`, `messages` |

---

## 6. Operation notes

- **Question with options** must be written in one transaction: the answer-key check is a deferred
  constraint trigger (≥2 options; exactly one correct for single answer / true-false; ≥1 for
  multi-select).
- **Opening an attempt** is one `INSERT INTO exam_attempts (school_id, examination_id, student_id)`:
  the trigger sets `attempt_number`, `started_at`, `expires_at` and refuses when the exam is not
  published, outside its window, out of attempts, or the student is not enrolled in the exam's class.
- **Resubmission** is `UPDATE assignment_submissions SET content=…, revision=revision+1, status='submitted', submitted_at=now(), score=NULL, grade=NULL, graded_at=NULL, graded_by=NULL`.
- **Publishing a paper** = `UPDATE examinations SET status='published', published_at=now()`; after
  that `exam_questions` is frozen.
- **Grading** is `UPDATE student_answers SET marks_awarded=…, is_correct=…, feedback=…, graded_by=…, graded_at=now()`; the guard trigger allows exactly these columns once the attempt is submitted.
- **Soft delete** only on `users`, `assignments`, `messages`. Everything else is status or history.

---

## 7. Verification (executed, not asserted)

`kidstech-global-30/tests/01_checks.sql` — 15 groups, 18 assertions, run in a rolled-back transaction
on a fresh load:

```
PASS 1a–1d  composite tenant FKs reject cross-school class, enrolment, non-member enrolment, cross-school teacher assignment
PASS 2      published paper item is frozen
PASS 3      attempt deadline derived from exam duration (45 min → expires_at ≈ now+45m)
PASS 4      attempt limit follows examinations.max_attempts
PASS 5/6    submitted answer cannot be rewritten; marking still allowed
PASS 7      student session sees only its school; reads no question and no option
PASS 8      has_permission follows the role's grants
PASS 9/11   student cannot create a class or update the school row
PASS 10     attempt cannot be filed against another school
PASS 12/13  audit_logs refuses UPDATE and DELETE
PASS 14     one report card per student and term; percentage generated (80/100 → 80.00)
PASS 15     multiple-answer option must belong to its own question
```

Structural checks on the same build: 30 tables, 72 FKs, 0 FKs without a supporting index, 0 tables
without PK, 30/30 RLS enabled and forced, 0 tables without a policy.

---

## 8. Two honest limits

1. **No per-user permission overrides.** If "school-admin permission management for individual users"
   (from your platform-admin section) must be per person rather than per role, that is one table
   (`user_permissions`) and one line in `has_permission` — deliberately left out to hold 30.
2. **Term is text on report cards.** `report_cards.term` is a validated non-empty string, unique per
   student, year and term. If exams must be attributed to a term, `academic_terms` is one table; I
   left it out because your current schema and screens schedule exams by date, not by term.

---

## 9. Repository reconciliation audit — 30 December 2026

This section supersedes any implication in §§1–8 that the 30-table design is already a safe replacement for the current application database.

### 9.1 The stated starting point is not the repository baseline

The inspected `development` branch contains:

- `backend/database/current_schema.sql`: a 57-table schema snapshot.
- 51 top-level `.sql` files in `backend/migrations`, which are the files discovered by `migrate.ts`; two additional `.sql` files are under `backend/migrations/manual/` and are deliberately excluded from the automated runner. Six `.bak` artifacts are also present but are not selected by the runner.
- Migration `20261231_v2_m0017_dashboard_configuration.sql`, which creates five dashboard tables not present in the schema snapshot: `dashboard_layouts`, `dashboard_navigation_items`, `dashboard_sections`, `dashboard_widgets`, and `dashboard_user_preferences`.

The schema snapshot and migration chain are not yet reconciled into one authoritative current schema. Consequently, “43 tables → 30 tables” is not a proven comparison. First generate the authoritative schema by applying and validating the complete migration chain against a clean database, then compare that result with the target.

### 9.2 Existing migration dependencies omitted by the 30-table proposal

The current migration chain explicitly creates, references, secures or migrates data through structures that this proposal removes or absorbs:

| Existing structure | Repository evidence / dependency | Required correction before removal |
|---|---|---|
| `roles` | `v2_m0002_identity.sql` creates roles; `role_permissions` references `roles.id`; dashboard configuration references role IDs and role keys. | Keep a role entity or replace every role FK, seed, permission lookup, dashboard FK and API contract with an equivalent tested model. A text role column alone is not a drop-in replacement. |
| `user_permission_overrides` | `v2_m0004_permissions.sql` creates and migrates overrides; `v2_m0020_platform_permission_evaluation.sql` reads them when evaluating permissions. | Preserve per-user allow/deny overrides or explicitly remove the individual permission-management feature and rewrite its UI, API, function, tests and documentation. The current repository already implements this capability. |
| `subjects` and `courses` | `v2_m0006_academic_delivery.sql` and `20261229_class_course_relationship.sql` maintain separate subject/course relationships. Teacher assignments, learning materials, assignments, examinations, question banks and report-card subject rows reference these concepts. | Do not merge them on the assumption that one is redundant. Map every subject/course ID and catalogue operation, then update all dependent FKs and API handlers. |
| `question_banks` | `v2_m0007_learning_and_cbt.sql` creates banks and links questions to them. | Preserve bank ownership, grouping, subject association and question references, or prove that no current UI/API/data depends on them. Filtering questions by course/type is not automatically equivalent to bank management. |
| `assignment_grades` | `v2_m0007_learning_and_cbt.sql` creates a separate grading relation with its own constraints and grader membership reference. | Prove that embedding grade fields in submissions preserves grading history, regrading rules, authorization and all existing records. A single mutable grade row is not equivalent if the old model stores multiple grading events. |
| `result_records` | `v2_m0008_results_comms_ops.sql` creates a persisted result record linked to an exam or assignment and to school memberships. | Define and test the exact result semantics before replacing it with a view. A view is not equivalent to persisted, frozen or independently audited result records unless all consumers and historical requirements are addressed. |
| `report_card_subjects` | `v2_m0008_results_comms_ops.sql` stores subject-level report-card rows with subject references. | If converted to `report_cards.subjects JSONB`, provide a lossless migration, validate every subject line and preserve the published snapshot, ordering, marks, comments and historical subject identity. |
| `conversation_participants` | `v2_m0008_results_comms_ops.sql` uses participant rows with composite membership and conversation FKs; messages reference participant membership. | Do not replace with `uuid[]` without equivalent referential integrity, membership validation, participant-level access control, concurrency handling and efficient inbox queries. Prefer normalized participant rows unless a tested alternative proves equivalent. |
| `file_assets` | `v2_m0008_results_comms_ops.sql` creates file-asset records and attaches file references through FKs. | JSONB attachment arrays must preserve asset ownership, lifecycle, authorization, deletion behaviour, metadata and referential integrity. Keep the asset relation unless all those guarantees are reproduced. |
| `school_settings` and `platform_settings` | Created by `v2_m0008_results_comms_ops.sql`; school settings also have an owner/membership relationship. | Define a versioned JSON schema and migration for every setting key. Preserve platform-wide settings separately from per-school settings and retain authorization for each setting. |
| `dashboard_layouts`, `dashboard_navigation_items`, `dashboard_sections`, `dashboard_widgets`, `dashboard_user_preferences` | Created and secured by `v2_m0017_dashboard_configuration.sql`; includes role/layout relationships, permission keys and user preferences. | The 30-table model currently has no equivalent dashboard-configuration storage. Preserve these capabilities or deliberately redesign the dashboard as static code and remove the configuration API and data only after a complete dependency audit. |
| `school_admin_identity_registry` and `school_admin_identity_phone_keys` | The existing identity-uniqueness migration creates normalized identity records; `v2_m0021_platform_school_admin_write_permissions.sql` explicitly handles registry access. | Do not treat an application row as a permanent identity registry without preserving post-approval identity uniqueness, normalized phone/email keys, Google subject uniqueness, reassignment history and platform-admin review workflows. |
| `teacher_invitations`, `student_invitations`, legacy session tables | Existing functions and compatibility paths refer to invitation/session-specific records, including teacher, school-user and platform-admin sessions. | Consolidation requires replacement of every acceptance, lookup, expiry, revocation, login, refresh, logout and session-revocation function. Copying columns into a common table is insufficient. |

### 9.3 Security corrections required in the proposed session contract

The sample `set_config('app.platform_admin_id', ...)` statement must not be treated as proof that the caller is a Platform Admin. A transaction-local custom setting is context, not authentication. If the ordinary application database role can set an arbitrary value and policies trust that value directly, a caller may be able to forge privileged context.

Before accepting the proposed RLS model:

1. Authenticate the principal outside the database using the server-side session/token verification path.
2. Establish database identity through a trusted, non-user-callable mechanism. A user-supplied UUID or custom GUC must not independently grant platform-wide access.
3. Revalidate active Platform Admin status and required platform permission inside privileged database functions.
4. Keep ordinary application roles separate from privileged platform access; do not grant them superuser or `BYPASSRLS`.
5. Test policies as the actual runtime roles, including attempts to forge `app.user_id`, `app.school_id`, `app.member_type` and `app.platform_admin_id`.
6. Test both permissive and restrictive policy composition. A policy count alone does not establish correct isolation.

The existing migrations already use helper functions and separate roles to validate canonical principals. Any replacement must preserve or strengthen those guarantees; it must not downgrade them to trusting caller-controlled session settings.

### 9.4 Additional modelling decisions that are not yet proven safe

- **Membership and username uniqueness:** specify the exact uniqueness scope for student, teacher, School Admin and Platform Admin usernames. Do not accidentally turn school-scoped student usernames into a global namespace.
- **Teacher assignments:** preserve class, subject, course, homeroom and multi-school assignment semantics. A single `homeroom_teacher_id` column cannot replace a many-to-many assignment capability by itself.
- **Invitations:** enforce different required fields and acceptance rules for each `member_type`; enforce token hashing, expiry, revocation, one-time use, usage limits and school scope.
- **Password resets:** hashed tokens, expiry, one-time use, rate limiting and concurrent reset behaviour must be enforced. A single nullable token column is not automatically equivalent to the existing reset-code workflow.
- **Attachments:** object-store references in JSONB do not enforce that the referenced asset exists or belongs to the same school.
- **Results and report cards:** define whether corrections create history, whether published results are immutable, and how old results remain readable after course/subject changes.
- **Timetable exclusions:** prove that both exclusion constraints cover every required resource and all relevant time-zone, date, recurrence and status cases.
- **Audit immutability:** test privileges and trigger behaviour under the actual owner and runtime roles. A trigger alone does not prove tamper-proof audit storage against a database owner or superuser.

### 9.5 Required migration gates

The 30-table design must not replace the current schema until all gates below pass:

1. **Baseline freeze:** create a fresh database from the complete ordered migration chain; record the exact migration ledger, PostgreSQL version, schemas, tables, views, functions, triggers, indexes, constraints, grants and RLS policies.
2. **Target DDL committed:** add the complete target SQL file and the exact test SQL file referenced in §7 to the repository. The design Markdown alone is not executable schema.
3. **Dependency inventory:** search backend source, frontend API calls, SQL functions, triggers, jobs and tests for every removed table/column/function. Document each replacement.
4. **Data mapping:** provide explicit source-to-target mapping for every removed or merged table, including collision handling, null handling, generated IDs, JSON conversion and rejected/orphan rows. No silent data deletion.
5. **Migration implementation:** use additive expand-and-migrate steps first. Copy and validate data before switching application reads/writes. Do not drop legacy tables until compatibility and rollback windows have passed.
6. **Data-preservation assertions:** compare source and target row counts, primary-key coverage, relationship counts, normalized identity uniqueness, totals/marks, attachment references, invitation/session state and audit history. Use deterministic checksums where suitable.
7. **Security tests:** run cross-school, cross-membership, student-own-row, staff-write, platform-admin-forgery, privilege-escalation and direct-SQL tests under actual non-owner runtime roles.
8. **Application regression:** test every existing registration, login, invitation, membership switch, permission editor, teacher assignment, catalogue, dashboard configuration, messaging, CBT, marking, results and report-card workflow against the target.
9. **Operational rehearsal:** restore a backup into an isolated environment, run the migration, verify rollback/recovery and measure lock duration before any production cutover.
10. **Approval:** only after all gates pass, publish the final table count and mark the schema migration-ready. A successful fresh install alone is not sufficient.

### 9.6 Current decision

**The 30-table proposal is a useful consolidation draft, but it is not currently proven compatible with the repository.** The existing migration chain contains active dependencies on several omitted tables and capabilities. The claimed 72-FK/124-policy/31-trigger counts and 15 test groups cannot be independently checked until the exact DDL and test files are committed.

Keep the current database and migration chain unchanged while the target is reconciled. Do not drop, rename or merge production tables based only on the table-mapping table in §2. If preserving every existing application capability is mandatory, allow the target table count to increase where a safe equivalent cannot be represented without loss.


### 9.7 Migration-runner and manual-prerequisite inventory

A follow-up inspection of the current branch confirms the migration execution boundary:

- `backend/src/scripts/migrate.ts` reads only the immediate contents of `backend/migrations/`, filters filenames ending in `.sql`, and sorts them lexicographically. It does not recurse into subdirectories.
- The current directory contains 51 top-level SQL files. Six backup artifacts have names ending in `.bak_...` and are excluded by the `.endsWith('.sql')` filter.
- `backend/migrations/manual/` contains two additional SQL files. They are not applied by `npm run migrate` and must be treated as separately controlled DBA/manual operations.
- The manual DBA bootstrap is a prerequisite for M0010, which explicitly checks for the `app_internal` role and requires a superuser to apply the RLS stage. A clean-database build procedure must document the manual prerequisite and its order; the automated migration count alone is not the full setup sequence.
- The other manual file contains environment-specific identity/school preconditions. It must not be treated as a portable schema migration or blindly replayed in a fresh environment.

### 9.8 Schema snapshot and test-endpoint drift

The current `backend/database/current_schema.sql` contains 57 distinct `CREATE TABLE` definitions. It does not contain the five tables created by `20261231_v2_m0017_dashboard_configuration.sql`:

- `dashboard_layouts`
- `dashboard_navigation_items`
- `dashboard_sections`
- `dashboard_widgets`
- `dashboard_user_preferences`

The repository README says the snapshot is generated from `kidstech_v2_test` and refreshed after a successful test-database migration. The checked-in snapshot therefore does not currently demonstrate that M0017 is present in the test database. Inspect the live test database migration ledger and catalog before deciding whether M0017 is unapplied, the snapshot is stale, or the database has drifted. Do not infer the live ledger from the SQL file alone.

There is also a concrete port contradiction:

- `backend/database/TEST_DATABASE_SETUP.md` records the approved endpoint as `127.0.0.1:5432/kidstech_v2_test` and says no listener was found on 5433 when checked.
- `backend/tests/test-env.setup.ts` still rejects any test URL not using port 5433.
- `backend/scripts/audit-test-db.cjs`, `backend/scripts/audit-test-database.ps1`, and `backend/scripts/reconcile-test-migrations.ps1` also require port 5433.
- `backend/scripts/export-test-schema.ts` requires port 5433. The migration runner invokes this exporter after successfully applying migrations to `kidstech_v2_test`.

As a result, the documented 5432 configuration cannot pass the checked-in test bootstrap/audit/export guards. If migrations are applied to the test database through the guarded runner while `TEST_DATABASE_URL` points to 5432, the migration transaction may complete but the subsequent snapshot export will fail its endpoint guard and the command will report a non-zero result. Align the documentation and every guard to one verified isolated endpoint only after confirming the actual local listener and database identity. Do not change the main application database URL.

### 9.9 Verification-script coverage

`backend/scripts/verify_v2.psql` has a fixed expected-table list and does not include the five M0017 dashboard tables. It is therefore not a complete structural verifier for the current migration set. Update its expected objects only after the migration ledger and target baseline have been verified; include tables, functions, policies, triggers, constraints, indexes, grants and RLS state rather than relying on table presence alone.
