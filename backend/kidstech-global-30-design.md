# KidsTech Global — 30-table database design

**From your 43-table schema to 30 tables.** Every feature in the report you sent still has a home;
what disappears is duplication (three invitation tables, three session tables, a second identity
store, three results-ish tables, two "assignment grade" tables). Nothing new was invented beyond the
columns needed to fold those in.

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

Load: `createdb kidstech && psql -v ON_ERROR_STOP=1 -d kidstech -f kidstech-global-30-schema.sql`.
Verified on PostgreSQL 18.7: fresh load, 15 assertion groups pass (see §7).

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
