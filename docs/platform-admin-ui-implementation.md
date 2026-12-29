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

## Blocked modules — do not fake functionality

The following dashboard sections do not currently have a verified dedicated Platform Admin API contract in the inspected backend routes:
- Subscriptions
- Payments
- Question Bank
- CBT and Examinations
- Notifications
- Support
- Platform Settings

Do not fabricate records, status values, or write actions for these screens. Before implementing them as operational modules, inspect the live production schema and define the required authorization, validation, audit, and API contracts. Any schema change requires explicit approval. Until then, keep these sections clearly marked as unavailable rather than presenting mock data as live data.

## Validation status

- Frontend source changes committed to `development`.
- The user pulled the latest `development` changes and confirmed that `npm run build` completed successfully in `frontend`.
- The sitemap-generation notice remains expected until the production domain is configured.
- No test database or production test execution was used.
