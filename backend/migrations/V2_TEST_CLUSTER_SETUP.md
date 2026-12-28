# KidsTech v2 — isolated PostgreSQL test cluster

This procedure keeps the existing PostgreSQL cluster (port 5432) and production
database untouched. It creates a second PostgreSQL 18 cluster on port 5433.

Do not run the v2 migrations against the existing shared cluster. PostgreSQL
roles are cluster-wide, and Stage 10 requires the isolated `app_internal`
BYPASSRLS helper role plus a superuser migration connection.

## 1. Create and start the isolated cluster (PowerShell)

Adjust the PostgreSQL installation path if needed.

```powershell
$PgBin = "C:\Program Files\PostgreSQL\18\bin"
$Cluster = "C:\PostgreSQL\data\kidstech-v2-test-cluster"
New-Item -ItemType Directory -Force -Path $Cluster | Out-Null

& "$PgBin\initdb.exe" -D $Cluster -U postgres -A scram-sha-256 -W
& "$PgBin\pg_ctl.exe" -D $Cluster -l "$Cluster\server.log" -o "-p 5433 -h 127.0.0.1" start
```

The `initdb` command prompts for a new test-cluster superuser password.
This is a separate cluster; it does not reuse or modify the port-5432 cluster.

## 2. Create the isolated runtime and helper roles

Connect to the new cluster:

```powershell
& "$PgBin\psql.exe" -h 127.0.0.1 -p 5433 -U postgres -d postgres
```

Run these SQL statements in the psql prompt:

```sql
CREATE ROLE kidstech_app LOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE kidstech_platform LOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE app_internal NOLOGIN NOSUPERUSER BYPASSRLS;
\password kidstech_app
\password kidstech_platform
CREATE DATABASE kidstech_v2_test;
\q
```

The two LOGIN roles are for the test application connections. `app_internal`
is NOLOGIN and exists only in this isolated cluster. Stage 1 creates
`app_api` as NOLOGIN. Never grant BYPASSRLS or CREATEROLE to either runtime
role.

## 3. Restore a verified backup into the isolated test database

Use a verified backup of the current database. If creating a fresh backup,
keep the dump on the local machine and protect it because it contains
application data.

```powershell
$Dump = "C:\PostgreSQL\backups\kidstech-v2-test.dump"
& "$PgBin\pg_dump.exe" -Fc -h 127.0.0.1 -p 5432 -U postgres -d kidstech_global_1 -f $Dump
& "$PgBin\pg_restore.exe" --no-owner -h 127.0.0.1 -p 5433 -U postgres -d kidstech_v2_test $Dump
```

This reads from port 5432 and writes only to port 5433. Do not reverse these
ports. Restoring the database backup gives the v2 migration stages the legacy
tables and migration ledger they are designed to upgrade; an empty database
is not a valid migration source.

## 4. Run the migrations against port 5433 only

From the backend directory, set a migration-only connection string for this
PowerShell session. URL-encode any special characters in the password.

```powershell
$env:MIGRATION_DATABASE_URL = "postgresql://postgres:<URL_ENCODED_TEST_PASSWORD>@127.0.0.1:5433/kidstech_v2_test"
npm run migrate
```

After migration completes, run the read-only verification queries:

```powershell
& "$PgBin\psql.exe" -h 127.0.0.1 -p 5433 -U postgres -d kidstech_v2_test -f .\scripts\verify_v2.psql
```

Confirm all 40 expected tables are present, all 30 tenant tables and the identity
users table have RLS enabled and forced, the four roles have the expected login/BYPASSRLS
attributes, the active legacy-session-missing counts are zero, and every active account has its primary membership.

The migration runner applies unapplied SQL files in filename order. Run it as
the isolated cluster's PostgreSQL superuser because Stage 10 transfers helper
function ownership and enables FORCE RLS.

Do not set the production `DATABASE_URL` or `PLATFORM_DATABASE_URL` to port
5433 as part of the migration command. The migration runner uses
`MIGRATION_DATABASE_URL`.

## 5. Configure test application connections

Tests use a superuser connection only for fixture setup and cleanup.
The application itself must connect through the restricted runtime roles:

```powershell
$env:TEST_DATABASE_URL = "postgresql://postgres:<URL_ENCODED_TEST_PASSWORD>@127.0.0.1:5433/kidstech_v2_test"
$env:TEST_APP_DATABASE_URL = "postgresql://kidstech_app:<URL_ENCODED_APP_PASSWORD>@127.0.0.1:5433/kidstech_v2_test"
$env:TEST_PLATFORM_DATABASE_URL = "postgresql://kidstech_platform:<URL_ENCODED_PLATFORM_PASSWORD>@127.0.0.1:5433/kidstech_v2_test"
```

Test files use `TEST_DATABASE_URL` for fixture setup and the two restricted
URLs for API execution. Keep production `.env` values unchanged; these are
session-scoped PowerShell variables for the isolated test cluster.

## Safety boundary

- Port 5432 and `kidstech_global_1` are not migration targets.
- Do not create `app_internal` or `app_api` on the shared port-5432 cluster.
- Do not run production migrations until the isolated migration, data-integrity
  checks, login tests for all four account types, RLS tests, backend tests and
  frontend build have passed.
- Keep legacy tables and session stores until the canonical replacement has
  been verified and their retirement is separately approved.
