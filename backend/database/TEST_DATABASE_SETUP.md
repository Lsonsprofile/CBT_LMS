# Backend Test Database: Local Setup Notes

Last verified: 2026-12-29
Branch: `development`

This document records confirmed local database facts and the current test-blocking issue. Update it when a check changes the known state. Never put passwords, API keys, HMAC secrets, or full connection strings in this file.

## Confirmed local environment

- PostgreSQL Windows service: `postgresql-x64-18`.
- Service status when checked: `Running`.
- PostgreSQL 18 responds on `127.0.0.1:5432`.
- `SHOW port;` on that instance returned `5432`.
- The databases listed on that instance were:
  - `kidstech_global_1`
  - `kidstech_v2_test`
  - `postgres`
  - `template0`
  - `template1`
- A TCP check to `127.0.0.1:5433` returned `TcpTestSucceeded: False`.
- Therefore, the local PostgreSQL instance currently verified is listening on port 5432, not 5433.

## Test configuration and failure

The backend test bootstrap is `tests/test-env.setup.ts`. The approved local arrangement uses the existing PostgreSQL 18 instance on port `5432`, but restricts all test connections to the separate database `kidstech_v2_test` at:

```text
127.0.0.1:5432/kidstech_v2_test
```

This is database-level isolation within the existing PostgreSQL cluster, not a second PostgreSQL server. The main application database `kidstech_global_1` remains a different database and is not an allowed test target.

The test command is:

```powershell
npm test
```

On 2026-12-29, all 11 test files failed during module setup because the test bootstrap required port `5433`, where no PostgreSQL listener existed.

No test cases ran (`pass 0`, `fail 11`). This output is a test-environment configuration failure, not evidence that all 11 application features are broken.

The local `.env` test variables were set to port 5433:

- `TEST_DATABASE_URL`
- `TEST_APP_DATABASE_URL`
- `TEST_PLATFORM_DATABASE_URL`

The main application URLs use port 5432 and database `kidstech_global_1`. Keep the main application URLs separate from test URLs.

## Approved configuration decision (2026-12-29)

Use the existing PostgreSQL 18 instance on port `5432`; do not create a second cluster solely for tests. Keep the test database name fixed as `kidstech_v2_test` and keep the main application database `kidstech_global_1` out of all test URLs.

The test bootstrap, read-only audit, schema snapshot exporter, and guarded M0016 test migration utility have been aligned to require the exact test target `127.0.0.1:5432/kidstech_v2_test`. The guards remain in place; only the expected port changed. The audit still requires the `postgres` setup identity and the non-superuser `kidstech_app` and `kidstech_platform` runtime identities.

This provides database-level separation, not a separate PostgreSQL cluster. Before running tests, confirm that `kidstech_v2_test` contains no data that must be preserved. Never point test URLs at `kidstech_global_1`, and do not run tests or test migrations against the main application database.

## Next investigation

Before changing configuration or starting another PostgreSQL instance:

1. Inspect `tests/test-env.setup.ts` and the database audit script to understand the intended port and isolation checks.
2. Verify whether a second PostgreSQL cluster/instance is intended to listen on 5433, and whether it is currently installed or configured.
3. Verify the owner and CONNECT privileges for `kidstech_v2_test` and the `kidstech_app` / `kidstech_platform` roles on the correct isolated test instance.
4. Only after confirming the intended isolated instance, align local configuration and rerun `npm test`.
5. Record the final verified port, database identity, role permissions, and test result here.

Useful read-only checks:

```powershell
Get-Service *postgres* | Format-Table Name, Status, DisplayName -AutoSize

Get-NetTCPConnection -State Listen |
  Where-Object { $_.LocalPort -in 5432,5433 } |
  Select-Object LocalAddress, LocalPort, OwningProcess

& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -d postgres -c "SHOW port;"

& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -d postgres -c "SELECT datname, pg_get_userbyid(datdba) AS owner, datallowconn FROM pg_database WHERE datname IN ('kidstech_global_1', 'kidstech_v2_test') ORDER BY datname;"
```

## Credential hygiene

Connection strings and secrets must stay in the local, ignored `.env` file. Do not commit `.env` or paste secret values into project documentation, issues, or chat. HMAC secrets exposed outside the local environment should be rotated and replaced in the relevant environment configuration.


## Source-code verification (2026-12-29)

- `tests/test-env.setup.ts` explicitly enforces PostgreSQL URL protocol, host `127.0.0.1`, port `5432`, and database path `/kidstech_v2_test` for each configured test URL.
- `scripts/audit-test-db.cjs` uses the same exact endpoint and checks three distinct database identities: `postgres` for setup, `kidstech_app` for application runtime tests, and `kidstech_platform` for platform runtime tests.
- The audit wraps its checks in read-only transactions and checks migration records, required schema objects, and selected privileges. It does not modify database data.
- The approved port `5432` requirement is consistent across the test bootstrap, audit script, schema snapshot exporter, and guarded M0016 test migration utility. All continue to enforce the exact database name `kidstech_v2_test`.


## PostgreSQL service and port check (2026-12-29)

- Windows reports only one registered PostgreSQL service: `postgresql-x64-18`, running.
- The service's active PostgreSQL instance reports data directory `C:/Program Files/PostgreSQL/18/data`, config file `C:/Program Files/PostgreSQL/18/data/postgresql.conf`, and port `5432`.
- A listener check for TCP port `5433` returned no rows; no process is currently listening there.
- Therefore, the expected isolated test endpoint is currently unavailable. No database or service configuration has been changed.


## PostgreSQL service startup parameters (2026-12-29)

- The registered service command is `pg_ctl.exe runservice -N "postgresql-x64-18" -D "C:\\Program Files\\PostgreSQL\\18\\data" -w`.
- This confirms the service's cluster data directory. It does not establish whether a separate test cluster has been initialized elsewhere.
- Preserve the existing service and data directory. Do not run `initdb` against this directory or alter its service parameters.


## Separate test-cluster feasibility checks (2026-12-29)

The following additional local checks were reported:

- The only registered PostgreSQL Windows service remains `postgresql-x64-18`; its service account is `NT AUTHORITY\\NetworkService`.
- Its full startup command is:
  `"C:\\Program Files\\PostgreSQL\\18\\bin\\pg_ctl.exe" runservice -N "postgresql-x64-18" -D "C:\\Program Files\\PostgreSQL\\18\\data" -w`.
- PostgreSQL 18 installation includes both `initdb.exe` and `pg_ctl.exe`.
- TCP port `5433` has no listening process.
- The proposed separate test-cluster directory `C:\\PostgreSQL\\18-test\\data` does not currently exist.
- The C: volume has approximately 27.75 GB free of 118.14 GB.

### Proposed approach — not yet approved or executed

A separate PostgreSQL 18 cluster at `C:\\PostgreSQL\\18-test\\data`, configured to listen on port `5433`, is a possible way to satisfy the existing test bootstrap without changing the main cluster on port `5432`.

This is a proposal only. No directory has been created, no cluster has been initialized, no service has been registered, and no database, role, permission, or configuration has been changed.

Before initialization, verify the intended service-management approach and ensure the PostgreSQL service account (`NT AUTHORITY\\NetworkService`) has the required access to the new data directory. Do not assume the proposed directory's permissions will be correct by default.

The user's explicit approval is required before creating or initializing the separate cluster. Keep the existing cluster at `C:\\Program Files\\PostgreSQL\\18\\data` and the main database `kidstech_global_1` untouched.


## Reconfiguration implementation (2026-12-29)

- Updated `tests/test-env.setup.ts` to require `127.0.0.1:5432/kidstech_v2_test`.
- Updated `scripts/audit-test-db.cjs` to audit that same exact endpoint.
- Updated `scripts/export-test-schema.ts` to allow schema snapshots only from that exact endpoint.
- Updated `scripts/apply-m0016-test.cjs` to allow its guarded test-only migration only against that exact endpoint.
- The local `.env` file is not tracked and has not been changed by these repository updates. Its three `TEST_*_DATABASE_URL` values still need their port changed from `5433` to `5432` locally.
- No database, role, privilege, or PostgreSQL server configuration was changed by these code/documentation updates.
- The code changes have not yet been validated by running the local read-only audit or test suite.


## Production database policy (2026-12-29) — supersedes the proposed 5432 test reconfiguration

The user has explicitly directed that the application use the production database directly and that no test database be used going forward.

- The production application database is `kidstech_global_1` on the existing PostgreSQL 18 instance at port `5432`.
- Production application connections belong in the normal runtime variables (`DATABASE_URL` and `PLATFORM_DATABASE_URL`), using their intended restricted runtime roles.
- Automated tests, test migrations, schema snapshot exports, reset/cleanup utilities, and test audit scripts must NOT be redirected to `kidstech_global_1`. They can write or delete data and are not safe to run against production.
- The previous repository change that relaxed test tooling to port 5432 was reverted. Test-only safeguards again require the separate test database endpoint on port 5433. This prevents accidental use of production.
- No local `.env` values, production database records, PostgreSQL roles, privileges, or server settings were changed as part of this policy update.
- Do not create, connect to, or run test-database workflows unless the user explicitly changes this policy.
- Keep the test-related source and guards for now: they are protective and their deletion is not required to run the application against production. Remove obsolete test tooling only after confirming it has no active references and that removal does not weaken production safeguards.
- Automated test execution is intentionally not part of the production workflow under this policy. Validate production changes using non-destructive review and explicitly approved, production-safe checks only.
