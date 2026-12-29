# Database reference

## Authoritative reference

`current_schema.sql` is a generated, schema-only snapshot of the isolated
`kidstech_v2_test` database. It is a review and audit reference, not a
replacement for the live PostgreSQL database.

The snapshot includes PostgreSQL schema objects represented by `pg_dump`,
including tables, columns, constraints, indexes, sequences, views, functions,
triggers, schemas, and row-level security policies.

It intentionally excludes table data, object ownership, and GRANT/REVOKE
privilege statements. Database roles and effective grants therefore require
separate security audits.

## Generate or refresh the snapshot

From the `backend` directory:

```powershell
npm run db:snapshot
```

Requirements:
- `TEST_DATABASE_URL` in the local backend `.env` file.
- It must point to `127.0.0.1:5433/kidstech_v2_test`.
- PostgreSQL command-line tools must be installed and `pg_dump` must be on PATH.

The exporter validates the target before connecting. It writes to a temporary
file and replaces the snapshot only after a successful export.

## Automatic refresh after migrations

When `npm run migrate:apply` successfully applies migrations to
`kidstech_v2_test`, the migration runner refreshes this snapshot
automatically. Dry runs do not refresh it. Other database targets are never
exported by this test-database snapshot workflow.

## Change workflow

1. Inspect `current_schema.sql` and the migration history before proposing a
   database change.
2. Make database changes only in a reviewed migration file.
3. Run the migration using the guarded migration workflow.
4. The test database snapshot is regenerated after successful application.
5. Review and commit the updated snapshot with the migration.

Do not edit `current_schema.sql` manually. If someone changes the test
database outside migrations, run the snapshot command to capture that drift,
then investigate and reconcile it before treating it as approved.

## Safety

- This workflow exports schema only; it does not export student or user records.
- Never commit `.env`, database URLs, passwords, tokens, or production dumps.
- The live database remains the operational source of truth.
- The snapshot is only current as of its last successful export.
