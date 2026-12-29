[CmdletBinding()]
param(
    [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
$script:Report = New-Object System.Collections.Generic.List[string]
$timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$reportDirectory = Join-Path $PSScriptRoot '..\diagnostics'
$reportPath = Join-Path $reportDirectory "kidstech-diagnostic-$timestamp.txt"
New-Item -ItemType Directory -Path $reportDirectory -Force | Out-Null

function Add-Report {
    param([string]$Text = '')
    $script:Report.Add($Text)
    Write-Host $Text
}

function Add-Section {
    param([string]$Title)
    Add-Report ''
    Add-Report ('=' * 78)
    Add-Report $Title
    Add-Report ('=' * 78)
}

function Invoke-PsqlReadOnly {
    param(
        [string]$ConnectionString,
        [string]$Sql,
        [string]$Label
    )

    Add-Report ""
    Add-Report "--- $Label ---"
    $output = $Sql | & psql --no-psqlrc --quiet --set ON_ERROR_STOP=1 --dbname $ConnectionString 2>&1
    $exitCode = $LASTEXITCODE
    foreach ($line in $output) { Add-Report ([string]$line) }
    if ($exitCode -ne 0) {
        Add-Report "RESULT: ERROR (psql exit code $exitCode)"
        return $false
    }
    return $true
}

function Test-LocalTestDatabaseUrl {
    param([string]$Name, [string]$Value)

    if ([string]::IsNullOrWhiteSpace($Value)) {
        Add-Report "$Name : MISSING"
        return $false
    }

    try {
        $uri = [System.Uri]::new($Value)
        $databaseName = [System.Uri]::UnescapeDataString($uri.AbsolutePath.TrimStart('/'))
        $safe = ($uri.Host -in @('localhost', '127.0.0.1', '::1')) -and
                ($uri.Port -eq 5433) -and
                ($databaseName -eq 'kidstech_v2_test')
        Add-Report ("{0} : {1} (host={2}; port={3}; database={4})" -f $Name, $(if ($safe) { 'SAFE TEST TARGET' } else { 'UNSAFE TARGET' }), $uri.Host, $uri.Port, $databaseName)
        return $safe
    }
    catch {
        Add-Report "$Name : INVALID URL FORMAT"
        return $false
    }
}

Add-Section 'KIDSTECH BACKEND DIAGNOSTIC'
Add-Report "Generated: $(Get-Date -Format o)"
Add-Report "Computer: $env:COMPUTERNAME"
Add-Report "Backend: $PSScriptRoot"

$psql = Get-Command psql -ErrorAction SilentlyContinue
if (-not $psql) {
    Add-Report 'BLOCKER: psql was not found on PATH. Install PostgreSQL command-line tools or add psql.exe to PATH.'
    $script:Report | Set-Content -Path $reportPath -Encoding UTF8
    throw "Diagnostic stopped. Report: $reportPath"
}

Add-Section '1. DATABASE TARGET SAFETY'
$databaseUrlSafe = Test-LocalTestDatabaseUrl 'TEST_DATABASE_URL' $env:TEST_DATABASE_URL
$appUrlSafe = Test-LocalTestDatabaseUrl 'TEST_APP_DATABASE_URL' $env:TEST_APP_DATABASE_URL
$platformUrlSafe = Test-LocalTestDatabaseUrl 'TEST_PLATFORM_DATABASE_URL' $env:TEST_PLATFORM_DATABASE_URL

if (-not $databaseUrlSafe) {
    Add-Report 'SAFETY STOP: Database audit will not run. TEST_DATABASE_URL must target 127.0.0.1:5433/kidstech_v2_test.'
    $script:Report | Set-Content -Path $reportPath -Encoding UTF8
    throw "Unsafe or missing test database URL. Report: $reportPath"
}

Add-Section '2. DATABASE IDENTITY'
$identitySql = @'
SELECT current_database() AS database_name,
       current_user AS connected_role,
       inet_server_addr() AS server_address,
       inet_server_port() AS server_port,
       current_setting('server_version') AS server_version,
       rolsuper AS connected_role_is_superuser,
       rolbypassrls AS connected_role_bypasses_rls
FROM pg_roles
WHERE rolname = current_user;
'@
Invoke-PsqlReadOnly -ConnectionString $env:TEST_DATABASE_URL -Sql $identitySql -Label 'Connection identity' | Out-Null

Add-Section '3. ROLE SECURITY'
$roleSql = @'
SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb
FROM pg_roles
WHERE rolname IN ('kidstech_app', 'kidstech_platform', 'app_internal', 'postgres')
ORDER BY rolname;

SELECT member_role.rolname AS member_role,
       granted_role.rolname AS granted_role,
       membership.admin_option
FROM pg_auth_members AS membership
JOIN pg_roles AS member_role ON member_role.oid = membership.member
JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
WHERE member_role.rolname IN ('kidstech_app', 'kidstech_platform')
   OR granted_role.rolname IN ('kidstech_app', 'kidstech_platform')
ORDER BY member_role.rolname, granted_role.rolname;
'@
Invoke-PsqlReadOnly -ConnectionString $env:TEST_DATABASE_URL -Sql $roleSql -Label 'Role attributes and memberships' | Out-Null

Add-Section '4. TABLE PRIVILEGES AND RLS'
$tableSql = @'
SELECT table_schema, table_name,
       has_table_privilege('kidstech_app', format('%I.%I', table_schema, table_name), 'SELECT') AS app_select,
       has_table_privilege('kidstech_app', format('%I.%I', table_schema, table_name), 'INSERT') AS app_insert,
       has_table_privilege('kidstech_app', format('%I.%I', table_schema, table_name), 'UPDATE') AS app_update,
       has_table_privilege('kidstech_app', format('%I.%I', table_schema, table_name), 'DELETE') AS app_delete,
       has_table_privilege('kidstech_platform', format('%I.%I', table_schema, table_name), 'SELECT') AS platform_select,
       has_table_privilege('kidstech_platform', format('%I.%I', table_schema, table_name), 'UPDATE') AS platform_update,
       relation.relrowsecurity AS rls_enabled,
       relation.relforcerowsecurity AS rls_forced
FROM information_schema.tables AS tables
JOIN pg_class AS relation ON relation.relname = tables.table_name
JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
                              AND namespace.nspname = tables.table_schema
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY table_name;

SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname IN ('public', 'app')
ORDER BY schemaname, tablename, policyname;

SELECT table_schema, table_name, column_name, grantee, privilege_type
FROM information_schema.column_privileges
WHERE table_schema IN ('public', 'app')
  AND grantee IN ('kidstech_app', 'kidstech_platform')
ORDER BY table_schema, table_name, grantee, column_name, privilege_type;
'@
Invoke-PsqlReadOnly -ConnectionString $env:TEST_DATABASE_URL -Sql $tableSql -Label 'Table/column privileges, RLS flags, and policies' | Out-Null

Add-Section '5. FUNCTION SECURITY'
$functionSql = @'
SELECT namespace.nspname AS schema_name,
       procedure.proname AS function_name,
       pg_get_function_identity_arguments(procedure.oid) AS arguments,
       owner.rolname AS owner,
       procedure.prosecdef AS security_definer,
       procedure.proconfig AS function_settings,
       has_function_privilege('kidstech_app', procedure.oid, 'EXECUTE') AS app_can_execute,
       has_function_privilege('kidstech_platform', procedure.oid, 'EXECUTE') AS platform_can_execute
FROM pg_proc AS procedure
JOIN pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
JOIN pg_roles AS owner ON owner.oid = procedure.proowner
WHERE namespace.nspname IN ('public', 'app')
ORDER BY namespace.nspname, procedure.proname, arguments;

SELECT n.nspname AS schema_name, c.relname AS sequence_name,
       has_sequence_privilege('kidstech_app', c.oid, 'USAGE') AS app_usage,
       has_sequence_privilege('kidstech_app', c.oid, 'SELECT') AS app_select,
       has_sequence_privilege('kidstech_platform', c.oid, 'USAGE') AS platform_usage
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'S' AND n.nspname IN ('public', 'app')
ORDER BY n.nspname, c.relname;
'@
Invoke-PsqlReadOnly -ConnectionString $env:TEST_DATABASE_URL -Sql $functionSql -Label 'Function ownership, SECURITY DEFINER, search_path, execute rights, sequences' | Out-Null

Add-Section '6. MIGRATION INVENTORY'
$migrationsDirectory = Join-Path $PSScriptRoot '..\migrations'
if (Test-Path $migrationsDirectory) {
    $migrationFiles = @(Get-ChildItem -Path $migrationsDirectory -Filter '*.sql' -File | Sort-Object Name)
    Add-Report "Repository migration files found: $($migrationFiles.Count)"
    foreach ($file in $migrationFiles) { Add-Report $file.Name }
    $migrationTableSql = @'
SELECT to_regclass('public.schema_migrations') AS migration_tracking_table;
'@
    Invoke-PsqlReadOnly -ConnectionString $env:TEST_DATABASE_URL -Sql $migrationTableSql -Label 'Migration tracking table' | Out-Null
    $trackingSql = @'
SELECT filename, applied_at
FROM public.schema_migrations
ORDER BY filename;
'@
    # Only query the tracking table when it exists.
    $trackingExists = (psql --no-psqlrc --tuples-only --no-align --set ON_ERROR_STOP=1 --dbname $env:TEST_DATABASE_URL --command "SELECT to_regclass('public.schema_migrations') IS NOT NULL;" 2>$null)
    if ($LASTEXITCODE -eq 0 -and "$trackingExists".Trim() -eq 't') {
        Invoke-PsqlReadOnly -ConnectionString $env:TEST_DATABASE_URL -Sql $trackingSql -Label 'Applied migrations' | Out-Null
    }
    else {
        Add-Report 'MIGRATION ISSUE: public.schema_migrations does not exist.'
    }
}
else {
    Add-Report "MIGRATION ISSUE: migrations directory not found at $migrationsDirectory"
}

Add-Section '7. CONFIGURATION PRESENCE (VALUES NEVER PRINTED)'
$requiredVariables = @(
    'DATABASE_URL',
    'PLATFORM_DATABASE_URL',
    'MIGRATION_DATABASE_URL',
    'TEST_DATABASE_URL',
    'TEST_APP_DATABASE_URL',
    'TEST_PLATFORM_DATABASE_URL',
    'NODE_ENV'
)
foreach ($name in $requiredVariables) {
    $value = [Environment]::GetEnvironmentVariable($name, 'Process')
    Add-Report ("{0} : {1}" -f $name, $(if ([string]::IsNullOrWhiteSpace($value)) { 'MISSING' } else { 'PRESENT' }))
}

Add-Section '8. AUTOMATED TEST SUITE'
if ($SkipTests) {
    Add-Report 'SKIPPED: -SkipTests was supplied.'
}
elseif (-not $appUrlSafe -or -not $platformUrlSafe) {
    Add-Report 'SKIPPED: Both TEST_APP_DATABASE_URL and TEST_PLATFORM_DATABASE_URL must target the isolated local test database.'
}
else {
    $originalDatabaseUrl = $env:DATABASE_URL
    $originalPlatformUrl = $env:PLATFORM_DATABASE_URL
    $originalMigrationUrl = $env:MIGRATION_DATABASE_URL
    try {
        # Force child test processes onto validated local test credentials.
        $env:DATABASE_URL = $env:TEST_APP_DATABASE_URL
        $env:PLATFORM_DATABASE_URL = $env:TEST_PLATFORM_DATABASE_URL
        $env:MIGRATION_DATABASE_URL = $env:TEST_DATABASE_URL
        Add-Report 'Running npm test with validated isolated test database URLs.'
        Push-Location $PSScriptRoot
        $testOutput = & npm test 2>&1
        $testExitCode = $LASTEXITCODE
        foreach ($line in $testOutput) { Add-Report ([string]$line) }
        Add-Report "TEST EXIT CODE: $testExitCode"
        if ($testExitCode -ne 0) { Add-Report 'TEST RESULT: FAILURES DETECTED' } else { Add-Report 'TEST RESULT: PASSED' }
    }
    catch {
        Add-Report "TEST EXECUTION ERROR: $($_.Exception.Message)"
    }
    finally {
        Pop-Location
        $env:DATABASE_URL = $originalDatabaseUrl
        $env:PLATFORM_DATABASE_URL = $originalPlatformUrl
        $env:MIGRATION_DATABASE_URL = $originalMigrationUrl
    }
}

Add-Section '9. SUMMARY'
Add-Report 'This diagnostic performs read-only SQL inspection. It does not apply migrations, grant privileges, alter roles, or modify application data.'
Add-Report 'Review ERROR, ISSUE, FAIL, and missing-privilege output above. Test failures include their original test output.'
New-Item -ItemType Directory -Path $reportDirectory -Force | Out-Null
$script:Report | Set-Content -Path $reportPath -Encoding UTF8
Add-Report ''
Add-Report "REPORT SAVED: $reportPath"
$script:Report | Set-Content -Path $reportPath -Encoding UTF8
