[CmdletBinding()]
param([switch]$RunTests)

$ErrorActionPreference = 'Stop'
$BackendDir = Split-Path -Parent $PSScriptRoot
$RepoRoot = Split-Path -Parent $BackendDir
$SqlFile = Join-Path $RepoRoot 'frontend\kidstech-global-complete.sql'
$EnvFile = Join-Path $BackendDir '.env'
$ReportDir = Join-Path $RepoRoot 'verification-reports'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$ReportFile = Join-Path $ReportDir "verify-all-$Stamp.json"
New-Item -ItemType Directory -Force -Path $ReportDir | Out-Null
$Results = [System.Collections.Generic.List[object]]::new()
$script:FailureCount = 0

function Add-Result {
    param([string]$Name,[ValidateSet('PASS','WARN','FAIL','SKIP')][string]$Status,[string]$Details)
    $Results.Add([pscustomobject]@{check=$Name;status=$Status;details=$Details})
    $colour = switch ($Status) {'PASS' {'Green'} 'WARN' {'Yellow'} 'SKIP' {'DarkYellow'} default {'Red'}}
    Write-Host "[$Status] $Name - $Details" -ForegroundColor $colour
    if ($Status -eq 'FAIL') {$script:FailureCount++}
}
function Read-DotEnv([string]$Path) {
    $values=@{}
    if (Test-Path $Path) {
        foreach ($line in Get-Content $Path) {
            if ($line -match '^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') {
                $v=$Matches[2].Trim()
                if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) {$v=$v.Substring(1,$v.Length-2)}
                $values[$Matches[1]]=$v
            }
        }
    }
    return $values
}
function Invoke-NativeCheck([string]$Name,[string]$Exe,[string[]]$Arguments,[string]$Directory) {
    if (-not (Get-Command $Exe -ErrorAction SilentlyContinue)) {Add-Result $Name 'FAIL' "$Exe is unavailable.";return}
    Push-Location $Directory
    try {
        $output=& $Exe @Arguments 2>&1
        $code=$LASTEXITCODE
        $tail=(($output | Select-Object -Last 10) -join [Environment]::NewLine).Trim()
        if ($code -eq 0) {Add-Result $Name 'PASS' $tail} else {Add-Result $Name 'FAIL' "Exit code $code. $tail"}
    } catch {Add-Result $Name 'FAIL' $_.Exception.Message} finally {Pop-Location}
}

Write-Host 'KidsTech Global - automated read-only verification' -ForegroundColor Cyan
Write-Host 'Target policy: 127.0.0.1:5432/kidstech_global_1. No schema changes or migrations.'
$expectedTables=@()
if (Test-Path $SqlFile) {
    $sql=Get-Content $SqlFile -Raw
    $hash=(Get-FileHash $SqlFile -Algorithm SHA256).Hash
    $expectedTables=@([regex]::Matches($sql,'(?im)^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.|"public"\.)?"?([a-z_][a-z0-9_$]*)"?\s*(?:\(|
    Add-Result 'Authoritative SQL schema' 'PASS' "Found; SHA256 $hash; parsed $($expectedTables.Count) table names."
    if ($expectedTables.Count -eq 71) {Add-Result 'Expected schema table count' 'PASS' '71 table definitions parsed.'}
    else {Add-Result 'Expected schema table count' 'WARN' "Parser found $($expectedTables.Count); SQL header declares 71."}
} else {Add-Result 'Authoritative SQL schema' 'FAIL' "Missing $SqlFile"}

foreach ($tool in @('git','npm','psql','squawk','atlas')) {
    if (Get-Command $tool -ErrorAction SilentlyContinue) {Add-Result "Tool: $tool" 'PASS' 'Available on PATH.'}
    else {Add-Result "Tool: $tool" 'WARN' 'Not installed or not on PATH.'}
}

if ((Test-Path $SqlFile) -and (Get-Command squawk -ErrorAction SilentlyContinue)) {
    $lintReport=Join-Path $ReportDir "squawk-$Stamp.json"
    Push-Location $RepoRoot
    try {
        $out=& squawk --reporter json $SqlFile 2>&1
        $code=$LASTEXITCODE
        $text=($out | Out-String).Trim()
        Set-Content -Path $lintReport -Value $text -Encoding utf8
        $errors=0;$warnings=0
        try {
            $items=@($text | ConvertFrom-Json)
            foreach ($item in $items) {
                if ([string]$item.severity -match 'error') {$errors++}
                elseif ([string]$item.severity -match 'warning') {$warnings++}
            }
        } catch {Add-Result 'Squawk report parsing' 'WARN' "Could not parse JSON; report saved at $lintReport."}
        if ($errors -gt 0) {Add-Result 'Squawk SQL lint' 'FAIL' "$errors errors; $warnings warnings. Report: $lintReport"}
        elseif ($warnings -gt 0) {Add-Result 'Squawk SQL lint' 'WARN' "$warnings warnings and zero errors. Report: $lintReport"}
        elseif ($code -eq 0) {Add-Result 'Squawk SQL lint' 'PASS' 'No findings.'}
        else {Add-Result 'Squawk SQL lint' 'WARN' "Exit code $code; inspect $lintReport"}
    } catch {Add-Result 'Squawk SQL lint' 'FAIL' $_.Exception.Message} finally {Pop-Location}
} else {Add-Result 'Squawk SQL lint' 'SKIP' 'SQL file or Squawk unavailable.'}

$MigrationDir=Join-Path $BackendDir 'migrations'
if ((Test-Path (Join-Path $MigrationDir 'atlas.sum')) -and (Get-Command atlas -ErrorAction SilentlyContinue)) {
    Invoke-NativeCheck 'Atlas migration validation' 'atlas' @('migrate','validate','--dir',"file://$($MigrationDir -replace '\\','/')") $RepoRoot
} else {Add-Result 'Atlas migration validation' 'SKIP' 'No atlas.sum manifest; no migration was applied.'}

if (Test-Path (Join-Path $BackendDir 'package.json')) {
    Invoke-NativeCheck 'Backend ESLint' 'npm' @('run','lint') $BackendDir
    Invoke-NativeCheck 'Backend TypeScript build' 'npm' @('run','build') $BackendDir
} else {Add-Result 'Backend package.json' 'FAIL' 'backend/package.json not found.'}

$envValues=Read-DotEnv $EnvFile
$dbUrlText=$env:VERIFY_DATABASE_URL
if (-not $dbUrlText) {$dbUrlText=$envValues['VERIFY_DATABASE_URL']}
if (-not $dbUrlText) {$dbUrlText=$env:MIGRATION_DATABASE_URL}
if (-not $dbUrlText) {$dbUrlText=$envValues['MIGRATION_DATABASE_URL']}
if (-not $dbUrlText) {$dbUrlText=$env:DATABASE_URL}
if (-not $dbUrlText) {$dbUrlText=$envValues['DATABASE_URL']}

if (-not $dbUrlText) {Add-Result 'PostgreSQL read-only audit' 'FAIL' 'No VERIFY_DATABASE_URL, MIGRATION_DATABASE_URL or DATABASE_URL found.'}
elseif (-not (Get-Command psql -ErrorAction SilentlyContinue)) {Add-Result 'PostgreSQL read-only audit' 'FAIL' 'psql is required.'}
else {
    try {
        $uri=[Uri]$dbUrlText
        $dbName=[Uri]::UnescapeDataString($uri.AbsolutePath.TrimStart('/'))
        $dbUser=[Uri]::UnescapeDataString($uri.UserInfo.Split(':')[0])
        $dbPassword=''
        if ($uri.UserInfo.Contains(':')) {$dbPassword=[Uri]::UnescapeDataString($uri.UserInfo.Substring($uri.UserInfo.IndexOf(':')+1))}
        if ($uri.Scheme -notin @('postgres','postgresql') -or $uri.Host -ne '127.0.0.1' -or $uri.Port -ne 5432 -or $dbName -ne 'kidstech_global_1') {
            Add-Result 'PostgreSQL target safety' 'FAIL' 'Refusing connection: target must be exactly 127.0.0.1:5432/kidstech_global_1.'
        } else {
            $oldPassword=$env:PGPASSWORD
            try {
                $env:PGPASSWORD=$dbPassword
                $identity=& psql -X -qAt -h $uri.Host -p $uri.Port -U $dbUser -d $dbName -v ON_ERROR_STOP=1 -c "SELECT current_database() || '|' || inet_server_addr() || '|' || inet_server_port() || '|' || current_user;" 2>&1
                if ($LASTEXITCODE -ne 0) {throw (($identity | Out-String).Trim())}
                Add-Result 'PostgreSQL connection' 'PASS' "Connected to $($identity.Trim()); credentials hidden."
                $actualRaw=& psql -X -qAt -h $uri.Host -p $uri.Port -U $dbUser -d $dbName -v ON_ERROR_STOP=1 -c "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename;" 2>&1
                if ($LASTEXITCODE -ne 0) {throw (($actualRaw | Out-String).Trim())}
                $actual=@($actualRaw | ForEach-Object {"$_".Trim().ToLowerInvariant()} | Where-Object {$_})
                if ($expectedTables.Count -gt 0) {
                    $missing=@($expectedTables | Where-Object {$_ -notin $actual})
                    $extra=@($actual | Where-Object {$_ -notin $expectedTables})
                    if ($missing.Count -eq 0 -and $extra.Count -eq 0) {Add-Result 'Database table comparison' 'PASS' "$($actual.Count) public tables match SQL definitions."}
                    else {Add-Result 'Database table comparison' 'WARN' "$($actual.Count) tables; missing=[$($missing -join ', ')]; extra=[$($extra -join ', ')]."}
                } else {Add-Result 'Database table comparison' 'SKIP' 'Could not parse expected table names.'}
                $rls=& psql -X -qAt -F '|' -h $uri.Host -p $uri.Port -U $dbUser -d $dbName -v ON_ERROR_STOP=1 -c "SELECT count(*) FILTER (WHERE c.relrowsecurity),count(*) FILTER (WHERE c.relforcerowsecurity),count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r';" 2>&1
                if ($LASTEXITCODE -eq 0) {Add-Result 'RLS inventory' 'PASS' "Enabled | forced | base tables: $($rls.Trim())."}
                else {Add-Result 'RLS inventory' 'WARN' (($rls | Out-String).Trim())}
                $roles=& psql -X -qAt -F '|' -h $uri.Host -p $uri.Port -U $dbUser -d $dbName -v ON_ERROR_STOP=1 -c "SELECT rolname,rolcanlogin,rolsuper,rolbypassrls FROM pg_roles WHERE rolname IN ('kidstech_app','kidstech_platform','app_internal','app_api') ORDER BY rolname;" 2>&1
                if ($LASTEXITCODE -eq 0 -and @($roles).Count -gt 0) {Add-Result 'Database role inventory' 'PASS' (($roles -join '; ') -replace '\|',' / ')}
                elseif ($LASTEXITCODE -eq 0) {Add-Result 'Database role inventory' 'WARN' 'Named KidsTech roles were not found; no roles were created.'}
                else {Add-Result 'Database role inventory' 'WARN' (($roles | Out-String).Trim())}
            } finally {$env:PGPASSWORD=$oldPassword}
        }
    } catch {Add-Result 'PostgreSQL read-only audit' 'FAIL' $_.Exception.Message}
}

if ($RunTests) {Add-Result 'Backend automated tests' 'SKIP' 'Refused: test harness is hard-wired to 127.0.0.1:5433/kidstech_v2_test. Tests may mutate fixtures; they will not be redirected to kidstech_global_1.'}
else {Add-Result 'Backend automated tests' 'SKIP' 'Safe default. Test fixtures use the separate 5433 database; no tests run against kidstech_global_1.'}

if (Get-Command git -ErrorAction SilentlyContinue) {
    Push-Location $RepoRoot
    try {
        $branch=(& git branch --show-current 2>&1 | Out-String).Trim()
        $gitStatus=(& git status --short 2>&1 | Out-String).Trim()
        if ($LASTEXITCODE -eq 0) {Add-Result 'Git repository status' 'PASS' "Branch: $branch; working tree: $(if ($gitStatus) {'has changes'} else {'clean'})."}
        else {Add-Result 'Git repository status' 'WARN' $gitStatus}
    } finally {Pop-Location}
}

$summary=[pscustomobject]@{
    generatedAt=(Get-Date).ToString('o')
    target='127.0.0.1:5432/kidstech_global_1'
    mode='read-only; no migrations, schema writes, role changes or test fixture execution'
    passed=@($Results | Where-Object status -eq 'PASS').Count
    warnings=@($Results | Where-Object status -eq 'WARN').Count
    failed=@($Results | Where-Object status -eq 'FAIL').Count
    skipped=@($Results | Where-Object status -eq 'SKIP').Count
    results=$Results
}
$summary | ConvertTo-Json -Depth 6 | Set-Content -Path $ReportFile -Encoding utf8
Write-Host "Summary: $($summary.passed) passed, $($summary.warnings) warnings, $($summary.failed) failed, $($summary.skipped) skipped" -ForegroundColor Cyan
Write-Host "Report: $ReportFile"
if ($summary.failed -gt 0) {exit 1}
exit 0
) | ForEach-Object {$_.Groups[1].Value.ToLowerInvariant()} | Sort-Object -Unique)
    Add-Result 'Authoritative SQL schema' 'PASS' "Found; SHA256 $hash; parsed $($expectedTables.Count) table names."
    if ($expectedTables.Count -eq 71) {Add-Result 'Expected schema table count' 'PASS' '71 table definitions parsed.'}
    else {Add-Result 'Expected schema table count' 'WARN' "Parser found $($expectedTables.Count); SQL header declares 71."}
} else {Add-Result 'Authoritative SQL schema' 'FAIL' "Missing $SqlFile"}

foreach ($tool in @('git','npm','psql','squawk','atlas')) {
    if (Get-Command $tool -ErrorAction SilentlyContinue) {Add-Result "Tool: $tool" 'PASS' 'Available on PATH.'}
    else {Add-Result "Tool: $tool" 'WARN' 'Not installed or not on PATH.'}
}

if ((Test-Path $SqlFile) -and (Get-Command squawk -ErrorAction SilentlyContinue)) {
    $lintReport=Join-Path $ReportDir "squawk-$Stamp.json"
    Push-Location $RepoRoot
    try {
        $out=& squawk --reporter json $SqlFile 2>&1
        $code=$LASTEXITCODE
        $text=($out | Out-String).Trim()
        Set-Content -Path $lintReport -Value $text -Encoding utf8
        $errors=0;$warnings=0
        try {
            $items=@($text | ConvertFrom-Json)
            foreach ($item in $items) {
                if ([string]$item.severity -match 'error') {$errors++}
                elseif ([string]$item.severity -match 'warning') {$warnings++}
            }
        } catch {Add-Result 'Squawk report parsing' 'WARN' "Could not parse JSON; report saved at $lintReport."}
        if ($errors -gt 0) {Add-Result 'Squawk SQL lint' 'FAIL' "$errors errors; $warnings warnings. Report: $lintReport"}
        elseif ($warnings -gt 0) {Add-Result 'Squawk SQL lint' 'WARN' "$warnings warnings and zero errors. Report: $lintReport"}
        elseif ($code -eq 0) {Add-Result 'Squawk SQL lint' 'PASS' 'No findings.'}
        else {Add-Result 'Squawk SQL lint' 'WARN' "Exit code $code; inspect $lintReport"}
    } catch {Add-Result 'Squawk SQL lint' 'FAIL' $_.Exception.Message} finally {Pop-Location}
} else {Add-Result 'Squawk SQL lint' 'SKIP' 'SQL file or Squawk unavailable.'}

$MigrationDir=Join-Path $BackendDir 'migrations'
if ((Test-Path (Join-Path $MigrationDir 'atlas.sum')) -and (Get-Command atlas -ErrorAction SilentlyContinue)) {
    Invoke-NativeCheck 'Atlas migration validation' 'atlas' @('migrate','validate','--dir',"file://$($MigrationDir -replace '\\','/')") $RepoRoot
} else {Add-Result 'Atlas migration validation' 'SKIP' 'No atlas.sum manifest; no migration was applied.'}

if (Test-Path (Join-Path $BackendDir 'package.json')) {
    Invoke-NativeCheck 'Backend ESLint' 'npm' @('run','lint') $BackendDir
    Invoke-NativeCheck 'Backend TypeScript build' 'npm' @('run','build') $BackendDir
} else {Add-Result 'Backend package.json' 'FAIL' 'backend/package.json not found.'}

$envValues=Read-DotEnv $EnvFile
$dbUrlText=$env:VERIFY_DATABASE_URL
if (-not $dbUrlText) {$dbUrlText=$envValues['VERIFY_DATABASE_URL']}
if (-not $dbUrlText) {$dbUrlText=$env:MIGRATION_DATABASE_URL}
if (-not $dbUrlText) {$dbUrlText=$envValues['MIGRATION_DATABASE_URL']}
if (-not $dbUrlText) {$dbUrlText=$env:DATABASE_URL}
if (-not $dbUrlText) {$dbUrlText=$envValues['DATABASE_URL']}

if (-not $dbUrlText) {Add-Result 'PostgreSQL read-only audit' 'FAIL' 'No VERIFY_DATABASE_URL, MIGRATION_DATABASE_URL or DATABASE_URL found.'}
elseif (-not (Get-Command psql -ErrorAction SilentlyContinue)) {Add-Result 'PostgreSQL read-only audit' 'FAIL' 'psql is required.'}
else {
    try {
        $uri=[Uri]$dbUrlText
        $dbName=[Uri]::UnescapeDataString($uri.AbsolutePath.TrimStart('/'))
        $dbUser=[Uri]::UnescapeDataString($uri.UserInfo.Split(':')[0])
        $dbPassword=''
        if ($uri.UserInfo.Contains(':')) {$dbPassword=[Uri]::UnescapeDataString($uri.UserInfo.Substring($uri.UserInfo.IndexOf(':')+1))}
        if ($uri.Scheme -notin @('postgres','postgresql') -or $uri.Host -ne '127.0.0.1' -or $uri.Port -ne 5432 -or $dbName -ne 'kidstech_global_1') {
            Add-Result 'PostgreSQL target safety' 'FAIL' 'Refusing connection: target must be exactly 127.0.0.1:5432/kidstech_global_1.'
        } else {
            $oldPassword=$env:PGPASSWORD
            try {
                $env:PGPASSWORD=$dbPassword
                $identity=& psql -X -qAt -h $uri.Host -p $uri.Port -U $dbUser -d $dbName -v ON_ERROR_STOP=1 -c "SELECT current_database() || '|' || inet_server_addr() || '|' || inet_server_port() || '|' || current_user;" 2>&1
                if ($LASTEXITCODE -ne 0) {throw (($identity | Out-String).Trim())}
                Add-Result 'PostgreSQL connection' 'PASS' "Connected to $($identity.Trim()); credentials hidden."
                $actualRaw=& psql -X -qAt -h $uri.Host -p $uri.Port -U $dbUser -d $dbName -v ON_ERROR_STOP=1 -c "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename;" 2>&1
                if ($LASTEXITCODE -ne 0) {throw (($actualRaw | Out-String).Trim())}
                $actual=@($actualRaw | ForEach-Object {"$_".Trim().ToLowerInvariant()} | Where-Object {$_})
                if ($expectedTables.Count -gt 0) {
                    $missing=@($expectedTables | Where-Object {$_ -notin $actual})
                    $extra=@($actual | Where-Object {$_ -notin $expectedTables})
                    if ($missing.Count -eq 0 -and $extra.Count -eq 0) {Add-Result 'Database table comparison' 'PASS' "$($actual.Count) public tables match SQL definitions."}
                    else {Add-Result 'Database table comparison' 'WARN' "$($actual.Count) tables; missing=[$($missing -join ', ')]; extra=[$($extra -join ', ')]."}
                } else {Add-Result 'Database table comparison' 'SKIP' 'Could not parse expected table names.'}
                $rls=& psql -X -qAt -F '|' -h $uri.Host -p $uri.Port -U $dbUser -d $dbName -v ON_ERROR_STOP=1 -c "SELECT count(*) FILTER (WHERE c.relrowsecurity),count(*) FILTER (WHERE c.relforcerowsecurity),count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r';" 2>&1
                if ($LASTEXITCODE -eq 0) {Add-Result 'RLS inventory' 'PASS' "Enabled | forced | base tables: $($rls.Trim())."}
                else {Add-Result 'RLS inventory' 'WARN' (($rls | Out-String).Trim())}
                $roles=& psql -X -qAt -F '|' -h $uri.Host -p $uri.Port -U $dbUser -d $dbName -v ON_ERROR_STOP=1 -c "SELECT rolname,rolcanlogin,rolsuper,rolbypassrls FROM pg_roles WHERE rolname IN ('kidstech_app','kidstech_platform','app_internal','app_api') ORDER BY rolname;" 2>&1
                if ($LASTEXITCODE -eq 0 -and @($roles).Count -gt 0) {Add-Result 'Database role inventory' 'PASS' (($roles -join '; ') -replace '\|',' / ')}
                elseif ($LASTEXITCODE -eq 0) {Add-Result 'Database role inventory' 'WARN' 'Named KidsTech roles were not found; no roles were created.'}
                else {Add-Result 'Database role inventory' 'WARN' (($roles | Out-String).Trim())}
            } finally {$env:PGPASSWORD=$oldPassword}
        }
    } catch {Add-Result 'PostgreSQL read-only audit' 'FAIL' $_.Exception.Message}
}

if ($RunTests) {Add-Result 'Backend automated tests' 'SKIP' 'Refused: test harness is hard-wired to 127.0.0.1:5433/kidstech_v2_test. Tests may mutate fixtures; they will not be redirected to kidstech_global_1.'}
else {Add-Result 'Backend automated tests' 'SKIP' 'Safe default. Test fixtures use the separate 5433 database; no tests run against kidstech_global_1.'}

if (Get-Command git -ErrorAction SilentlyContinue) {
    Push-Location $RepoRoot
    try {
        $branch=(& git branch --show-current 2>&1 | Out-String).Trim()
        $gitStatus=(& git status --short 2>&1 | Out-String).Trim()
        if ($LASTEXITCODE -eq 0) {Add-Result 'Git repository status' 'PASS' "Branch: $branch; working tree: $(if ($gitStatus) {'has changes'} else {'clean'})."}
        else {Add-Result 'Git repository status' 'WARN' $gitStatus}
    } finally {Pop-Location}
}

$summary=[pscustomobject]@{
    generatedAt=(Get-Date).ToString('o')
    target='127.0.0.1:5432/kidstech_global_1'
    mode='read-only; no migrations, schema writes, role changes or test fixture execution'
    passed=@($Results | Where-Object status -eq 'PASS').Count
    warnings=@($Results | Where-Object status -eq 'WARN').Count
    failed=@($Results | Where-Object status -eq 'FAIL').Count
    skipped=@($Results | Where-Object status -eq 'SKIP').Count
    results=$Results
}
$summary | ConvertTo-Json -Depth 6 | Set-Content -Path $ReportFile -Encoding utf8
Write-Host "Summary: $($summary.passed) passed, $($summary.warnings) warnings, $($summary.failed) failed, $($summary.skipped) skipped" -ForegroundColor Cyan
Write-Host "Report: $ReportFile"
if ($summary.failed -gt 0) {exit 1}
exit 0
