# Pre-install schema hardening review

This folder contains a proposed SQL hardening patch for the authoritative 66-table baseline.

## Apply order

1. Install `backend/kidstech-global-schema.sql` into a disposable PostgreSQL database.
2. Run `2026-12-31-preinstall-hardening.sql` in the same database.
3. Run the SQL verification and application integration tests.
4. Only after those pass, decide whether to fold the changes into the authoritative baseline.

Do not run this patch against production before the disposable-database test.

## Changes covered

- Server-derived, immutable exam attempt start/deadline values.
- Deferred question-option validation on question creation.
- Coherent report-card total constraints.
- Assignment grade and exam-answer mark bounds.
- Transaction-level serialization for assignment revision numbers.
- Membership role/school/member-type validation.
- Immutability guards for published report cards and subject rows.

## Explicitly unresolved security gates

The SQL patch does not claim to solve these architecture-dependent issues:

- Session identity and platform-admin context currently use custom PostgreSQL settings. Confirm that untrusted clients cannot connect with a database role that can set these values and execute application queries.
- The self-service RLS policy on `users` does not by itself restrict which columns a user can update. Confirm backend update paths and implement column-level grants or controlled database functions.
- School invitation role ownership and role-type semantics need a deliberate policy decision.

## Test status

The patch has passed the automated disposable PostgreSQL 18 validation in
`.github/workflows/schema-hardening-validation.yml`. The workflow creates a
fresh PostgreSQL service, installs the authoritative baseline, applies this
patch, and checks that the expected trigger functions, triggers, and report-card
constraint exist.

This is a schema-application and structural smoke test, not a full application
integration test or exhaustive behavioral test. No production database is used.
The architecture-dependent security gates above and full application
integration testing remain required before production installation.
