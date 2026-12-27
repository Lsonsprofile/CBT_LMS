# KidsTech data storage

PostgreSQL is the single authoritative store for application data.

## Database-owned records

- Schools, school registration codes, activation status and registration settings are stored in `public.schools`.
- Student, teacher and School Admin user accounts are stored in the relevant PostgreSQL account tables.
- Student profile attributes are stored in PostgreSQL `users.profile_data` (JSONB); this is a database column, not a JSON file.
- School Admin applications, review decisions, school assignments and permissions are stored in `public.school_admin_applications`.
- School classes, courses, subjects, teacher assignments and student class/course links are stored in school-scoped PostgreSQL academic tables.
- Sessions, invitations, verification challenges and trusted devices are stored in PostgreSQL tables.

## Migration

Run the database migrations from the backend directory:

```bash
npm run migrate
```

Migration `20261226_database_only_school_data.sql` adds school registration codes, preserves the existing KidsTech Global code (`482716`), and creates the School Admin applications table.
Migration `20261226_zzz_academic_management.sql` adds tenant-isolated academic records and assignment tables.

No application runtime workflow reads or writes school or School Admin application data from files in this directory.

The `package.json`, lockfiles and TypeScript JSON configuration files elsewhere in the repository are build-tool configuration and must remain in place.