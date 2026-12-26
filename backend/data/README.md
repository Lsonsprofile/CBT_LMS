# KidsTech data directory

PostgreSQL is the authoritative store for student accounts. The JSON files in this directory are retained only for school-code configuration and one-time migration of existing local student accounts.

## Data files

- `schools.json`: local school registration-code lookup used by the registration form. The school ID must also exist and be active in PostgreSQL.
- `students.json`: optional legacy student export from the former prototype. It is ignored by Git because it contains personal information and bcrypt password hashes. New registrations are never written to this file.
- `students.example.json`: empty legacy example only; it is no longer used to initialize an account store.

## Importing existing student accounts

After pulling the A01 changes and confirming that the local `students.json` file exists, run this from the `backend` directory:

```bash
npm run import-prototype-students
```

Run `npm run migrate` from the backend directory to create the baseline school-account schema, seed the configured KidsTech Global school record, and add the `users.profile_data` JSONB column. The baseline migration creates the school, user, session, student password-reset and invitation tables, applies school-level row security, and adds the session lookup function. Then run the importer. It preserves each legacy student ID and bcrypt password hash, transfers the student profile fields into `users.profile_data`, checks for existing school/username accounts, skips duplicates, and does not delete or modify the JSON source file.

## Remaining JSON data

School Admin application workflow data is still stored in its own JSON file and is outside the A01 student-account storage change.
