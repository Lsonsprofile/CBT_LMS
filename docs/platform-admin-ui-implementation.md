# Platform Admin UI implementation status

Branch: `development`

## Production database constraint

The live application database is `kidstech_global_1` on PostgreSQL port `5432`. The frontend must use existing authenticated API routes. Do not add frontend database connections, run tests against production, or change the production schema as part of UI work.

## Implemented in this pass

- Added a Platform Users directory at `frontend/src/pages/platform-admin/PlatformUsers.tsx`.
- The directory reads School Admin, Teacher, and Student records from the existing `GET /api/platform/access-control/users?role=...` endpoint.
- Added client-side search across name, username, email, and account ID, role selection, loading/error states, and refresh.
- The endpoint is protected by `requirePlatformAdmin` and `requireSuperAdmin`; therefore the Users navigation item is shown only to Super Admin accounts.
- The directory is read-only. Permission changes remain in the existing Access Control workspace.
- No database schema, migrations, or production data were changed.

## Existing UI/API areas to extend

The current Platform Admin dashboard already has working frontend/API integrations for:
- Dashboard statistics
- School listing, creation, and status changes
- School Admin application review and assignment
- Teacher management
- Course catalogue and school/class course assignments
- Audit logs
- Access Control
- Messages and profile

## Database-to-UI alignment audit

The checked-in production schema snapshot at `backend/database/current_schema.sql` contains 57 public tables. Relevant domain tables include:
- School and identity: `schools`, `users`, `roles`, `school_memberships`, `school_admin_applications`, `platform_admins`, `platform_admin_sessions`.
- Academics: `academic_years`, `classes`, `courses`, `subjects`, `class_courses`, `student_class_assignments`, `student_course_assignments`, `teacher_assignments`, `teacher_subject_assignments`, `class_teacher_assignments`.
- Assessment: `question_banks`, `questions`, `question_options`, `examinations`, `exam_questions`, `exam_attempts`, `student_answers`.
- Communication and configuration: `conversations`, `conversation_participants`, `messages`, `notifications`, `platform_settings`, `school_settings`.
- Reporting and traceability: `assignment_submissions`, `assignment_grades`, `result_records`, `report_cards`, `report_card_subjects`, `audit_logs`.

Having a table in the schema does not by itself make a screen operational. The backend must expose an authenticated, authorized API for the intended role and action.

The Platform Admin navigation was reduced to modules with verified backend integrations:
- Dashboard statistics — `GET /api/platform/statistics`
- Schools — `/api/platform/schools`
- School Admin applications — `/api/platform/school-admin-applications`
- Teachers — `/api/platform/teachers`
- Users and Access Control — `/api/platform/access-control` (Super Admin only)
- Courses and school/class assignments — `/api/platform/academic`
- Audit logs — `/api/platform/audit-logs`
- Messages — `/api/messages`
- My Profile — authenticated platform identity

Removed from Platform Admin navigation because there is no verified Platform Admin API contract: Subscriptions, Payments, Question Bank, CBT & Examinations, Notifications, Support, and Platform Settings. Subscription, payment, and support domain tables were not found in the checked-in schema snapshot. Question banks, examinations, notifications, and platform settings do exist as tables, but no corresponding Platform Admin route is mounted in `backend/src/app.ts`; these are not exposed as working Platform Admin screens.

The School Admin CBT & Exams page is currently a read-only examination monitoring view backed by `GET /api/school-admin/reports`. It must not imply that it can create exams, build question banks, or publish assessments. Its note explicitly states that those write operations are not implemented. School Admin reports also read report-card data from the same API.

No database schema, migrations, or production data were changed.

## Validation status

- The user previously confirmed a successful frontend build before this navigation-alignment pass.
- The navigation-alignment changes in this pass still require a fresh local frontend build.
- The sitemap-generation notice remains expected until the production domain is configured.
- No test database or production test execution was used.
