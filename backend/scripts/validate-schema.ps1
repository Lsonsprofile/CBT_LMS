[CmdletBinding()]
param(
    [string]$HostName = '127.0.0.1',
    [ValidateRange(1,65535)][int]$Port = 55432,
    [string]$Database = 'schema_validation',
    [string]$Username = 'postgres',
    [switch]$AllowNonValidationTarget
)
$ErrorActionPreference = 'Stop'
$ExpectedTables = 71
$Failures = [System.Collections.Generic.List[string]]::new()
$Checks = [System.Collections.Generic.List[object]]::new()
function Add-Check {
    param([string]$Name, [bool]$Passed, [string]$Details)
    $status = if ($Passed) { 'PASS' } else { 'FAIL' }
    $Checks.Add([pscustomobject]@{ check = $Name; status = $status; details = $Details })
    Write-Host "[$status] $Name - $Details" -ForegroundColor $(if ($Passed) { 'Green' } else { 'Red' })
    if (-not $Passed) { $Failures.Add($Name) }
}
Write-Host 'KidsTech Global - read-only PostgreSQL schema validation' -ForegroundColor Cyan
Write-Host ('Target: ' + $HostName + ':' + $Port + '/' + $Database + ' as ' + $Username)
Write-Host 'This script performs SELECT queries only. It does not install or modify schema objects.'
if ($HostName -ne '127.0.0.1') { throw 'Safety stop: only 127.0.0.1 is permitted.' }
if (($Port -ne 55432 -or $Database -ne 'schema_validation') -and -not $AllowNonValidationTarget) {
    throw 'Safety stop: default target is 127.0.0.1:55432/schema_validation. Pass -AllowNonValidationTarget explicitly for another local database.'
}
if (-not (Get-Command psql -ErrorAction SilentlyContinue)) { throw 'psql was not found on PATH.' }
$sql = @'
SELECT json_build_object(
  'database', current_database(),
  'server_address', inet_server_addr()::text,
  'server_port', inet_server_port(),
  'server_version', current_setting('server_version'),
  'tables', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'),
  'primary_keys', (SELECT count(*) FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND c.contype='p'),
  'foreign_keys', (SELECT count(*) FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND c.contype='f'),
  'indexes', (SELECT count(*) FROM pg_indexes WHERE schemaname='public'),
  'rls_tables', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity),
  'rls_policies', (SELECT count(*) FROM pg_policies WHERE schemaname='public'),
  'unvalidated_constraints', (SELECT count(*) FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND NOT c.convalidated),
  'user_triggers', (SELECT count(*) FROM pg_trigger tr JOIN pg_class t ON t.oid=tr.tgrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND NOT tr.tgisinternal),
  'extensions', (SELECT coalesce(json_agg(extname ORDER BY extname), '[]'::json) FROM pg_extension),
  'auth_role_exists', (SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='kidstech_auth')),
  'auth_role_bypassrls', (SELECT coalesce((SELECT rolbypassrls FROM pg_roles WHERE rolname='kidstech_auth'), false)),
  'app_role_exists', (SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='kidstech_app')),
  'app_schema_owner', (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname='app')
)::text;
'@
$args = @('-X','-qAt','-v','ON_ERROR_STOP=1','-h',$HostName,'-p',"$Port",'-U',$Username,'-d',$Database,'-c',$sql)
try {
    $raw = & psql @args 2>&1
    if ($LASTEXITCODE -ne 0) { throw "psql failed (exit $LASTEXITCODE): $(($raw | Out-String).Trim())" }
    $jsonLine = @($raw | ForEach-Object { "$_".Trim() } | Where-Object { $_ -match '^\{' } | Select-Object -Last 1)
    if ($jsonLine.Count -ne 1) { throw "No JSON result returned: $(($raw | Out-String).Trim())" }
    $data = $jsonLine[0] | ConvertFrom-Json
} catch {
    Write-Host "[FAIL] Database connection or audit - $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
Add-Check 'Connected to requested database' ($data.database -eq $Database -and ($data.server_address -replace '/\d+ -and [int]$data.server_port -eq $Port) "$($data.database) | $($data.server_address):$($data.server_port) | PostgreSQL $($data.server_version)"
Add-Check 'Expected table count' ([int]$data.tables -eq $ExpectedTables) "$($data.tables) public tables; expected $ExpectedTables"
Add-Check 'Primary keys' ([int]$data.primary_keys -eq $ExpectedTables) "$($data.primary_keys) primary keys; expected $ExpectedTables"
Add-Check 'Foreign keys present' ([int]$data.foreign_keys -gt 0) "$($data.foreign_keys) foreign keys"
Add-Check 'Indexes present' ([int]$data.indexes -gt 0) "$($data.indexes) indexes"
Add-Check 'RLS enabled on every table' ([int]$data.rls_tables -eq $ExpectedTables) "$($data.rls_tables)/$ExpectedTables tables have RLS enabled"
Add-Check 'RLS policies present' ([int]$data.rls_policies -gt 0) "$($data.rls_policies) policies"
Add-Check 'All constraints validated' ([int]$data.unvalidated_constraints -eq 0) "$($data.unvalidated_constraints) unvalidated constraints"
Add-Check 'User triggers present' ([int]$data.user_triggers -gt 0) "$($data.user_triggers) user-defined triggers"
$extensions = @($data.extensions)
$requiredExtensions = @('btree_gist','citext','plpgsql')
$missingExtensions = @($requiredExtensions | Where-Object { $_ -notin $extensions })
Add-Check 'Required extensions' ($missingExtensions.Count -eq 0) "Installed: $($extensions -join ', '); missing: $($missingExtensions -join ', ')"
Add-Check 'kidstech_auth role' ([bool]$data.auth_role_exists -and [bool]$data.auth_role_bypassrls) "Exists: $($data.auth_role_exists); BYPASSRLS: $($data.auth_role_bypassrls)"
Add-Check 'kidstech_app role' ([bool]$data.app_role_exists) "Exists: $($data.app_role_exists)"
Add-Check 'app schema ownership' ($data.app_schema_owner -eq 'kidstech_auth') "Owner: $($data.app_schema_owner)"
$passed = @($Checks | Where-Object status -eq 'PASS').Count
$failed = @($Checks | Where-Object status -eq 'FAIL').Count
Write-Host ''
Write-Host "RESULT: $passed passed; $failed failed." -ForegroundColor $(if ($failed -eq 0) { 'Green' } else { 'Red' })
if ($failed -gt 0) { Write-Host "Failed checks: $($Failures -join ', ')" -ForegroundColor Red; exit 1 }
exit 0
,'') -eq '127.0.0.1' -and [int]$data.server_port -eq $Port) "$($data.database) | $($data.server_address):$($data.server_port) | PostgreSQL $($data.server_version)"
Add-Check 'Expected table count' ([int]$data.tables -eq $ExpectedTables) "$($data.tables) public tables; expected $ExpectedTables"
Add-Check 'Primary keys' ([int]$data.primary_keys -eq $ExpectedTables) "$($data.primary_keys) primary keys; expected $ExpectedTables"
Add-Check 'Foreign keys present' ([int]$data.foreign_keys -gt 0) "$($data.foreign_keys) foreign keys"
Add-Check 'Indexes present' ([int]$data.indexes -gt 0) "$($data.indexes) indexes"
Add-Check 'RLS enabled on every table' ([int]$data.rls_tables -eq $ExpectedTables) "$($data.rls_tables)/$ExpectedTables tables have RLS enabled"
Add-Check 'RLS policies present' ([int]$data.rls_policies -gt 0) "$($data.rls_policies) policies"
Add-Check 'All constraints validated' ([int]$data.unvalidated_constraints -eq 0) "$($data.unvalidated_constraints) unvalidated constraints"
Add-Check 'User triggers present' ([int]$data.user_triggers -gt 0) "$($data.user_triggers) user-defined triggers"
$extensions = @($data.extensions)
$requiredExtensions = @('btree_gist','citext','plpgsql')
$missingExtensions = @($requiredExtensions | Where-Object { $_ -notin $extensions })
Add-Check 'Required extensions' ($missingExtensions.Count -eq 0) "Installed: $($extensions -join ', '); missing: $($missingExtensions -join ', ')"
Add-Check 'kidstech_auth role' ([bool]$data.auth_role_exists -and [bool]$data.auth_role_bypassrls) "Exists: $($data.auth_role_exists); BYPASSRLS: $($data.auth_role_bypassrls)"
Add-Check 'kidstech_app role' ([bool]$data.app_role_exists) "Exists: $($data.app_role_exists)"
Add-Check 'app schema ownership' ($data.app_schema_owner -eq 'kidstech_auth') "Owner: $($data.app_schema_owner)"
$passed = @($Checks | Where-Object status -eq 'PASS').Count
$failed = @($Checks | Where-Object status -eq 'FAIL').Count
Write-Host ''
Write-Host "RESULT: $passed passed; $failed failed." -ForegroundColor $(if ($failed -eq 0) { 'Green' } else { 'Red' })
if ($failed -gt 0) { Write-Host "Failed checks: $($Failures -join ', ')" -ForegroundColor Red; exit 1 }
exit 0
