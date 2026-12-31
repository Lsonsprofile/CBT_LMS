[CmdletBinding()]
param(
    [switch]$CheckDatabase,
    [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
$BackendDir = Split-Path -Parent $PSScriptRoot
$RepoRoot = Split-Path -Parent $BackendDir
$SqlFile = Join-Path $RepoRoot 'frontend\kidstech-global-complete.sql'
$ReportDir = Join-Path $RepoRoot 'verification-reports'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$ReportFile = Join-Path $ReportDir "verify-all-$Stamp.json"

New-Item -ItemType Directory -Force -Path $ReportDir | Out-Null
$Results = [System.Collections.Generic.List[object]]::new()
$script:FailureCount = 0

function Add-Result {
    param([string]$Name, [string]$Status, [string]$Details)
    $Results.Add([pscustomobject]@{
        check = $Name
        status = $Status
        details = $Details
    })
    $colour = if ($Status -eq 'PASS') { 'Green' } elseif ($Status -eq 'SKIP') { 'Yellow' } else { 'Red' }
    Write-Host "[$Status] $Name - $Details" -ForegroundColor $colour
    if ($Status -eq 'FAIL') { $script:FailureCount++ }
}

function Invoke-Check {
    param([string]$Name, [string]$File, [string[]]$Arguments, [string]$WorkingDirectory)
    if (-not (Get-Command $File -ErrorAction SilentlyContinue)) {
        Add-Result $Name 'FAIL' "'$File' was not found on PATH."
        return
    }
    Push-Location $WorkingDirectory
    try {
        $output = & $File @Arguments 2>&1
        $exit = $LASTEXITCODE
        $summary = (($output | Select-Object -Last 12) -join "`n").Trim()
        if ($exit -eq 0) { Add-Result $Name 'PASS' $summary }
        else { Add-Result $Name 'FAIL' "Exit code $exit. $summary" }
    }
    catch {
        Add-Result $Name 'FAIL' $_.Exception.Message
    }
    finally {
        Pop-Location
    }
}

Write-Host "`nKidsTech Global - automated verification" -ForegroundColor Cyan
Write-Host "Repository: $RepoRoot`n"

# 1. Required files and tools
if (Test-Path $SqlFile) {
    $hash = (Get-FileHash $SqlFile -Algorithm SHA256).Hash
    Add-Result 'Authoritative SQL file' 'PASS' "Found; SHA256 $hash"
} else {
    Add-Result 'Authoritative SQL file' 'FAIL' "Missing: $SqlFile"
}

foreach ($tool in @('git', 'npm', 'squawk', 'atlas')) {
    if (Get-Command $tool -ErrorAction SilentlyContinue) {
        Add-Result "Tool: $tool" 'PASS' 'Available on PATH'
    } else {
        Add-Result "Tool: $tool" 'FAIL' 'Not found on PATH'
    }
}

# 2. SQL lint
if ((Test-Path $SqlFile) -and (Get-Command squawk -ErrorAction SilentlyContinue)) {
    $lintReport = Join-Path $ReportDir "squawk-$Stamp.json"
    Push-Location $RepoRoot
    try {
        $lintOutput = & squawk --reporter json $SqlFile 2>&1
        $lintExit = $LASTEXITCODE
        $lintOutput | Set-Content -Path $lintReport -Encoding utf8
        if ($lintExit -eq 0) {
            Add-Result 'Squawk SQL lint' 'PASS' "Completed. Report: $lintReport (warnings may still be present)."
        } else {
            Add-Result 'Squawk SQL lint' 'FAIL' "Exit code $lintExit. Report: $lintReport"
        }
    } catch {
        Add-Result 'Squawk SQL lint' 'FAIL' $_.Exception.Message
    } finally { Pop-Location }
} else {
    Add-Result 'Squawk SQL lint' 'SKIP' 'SQL file or Squawk unavailable.'
}

# 3. Atlas migration validation only when its checksum manifest exists.
$MigrationDir = Join-Path $BackendDir 'migrations'
$AtlasSum = Join-Path $MigrationDir 'atlas.sum'
if ((Test-Path $AtlasSum) -and (Get-Command atlas -ErrorAction SilentlyContinue)) {
    Invoke-Check 'Atlas migration validation' 'atlas' @('migrate', 'validate', '--dir', "file://$($MigrationDir -replace '\\','/')") $RepoRoot
} else {
    Add-Result 'Atlas migration validation' 'SKIP' 'No backend/migrations/atlas.sum; no migration command was run.'
}

# 4. Backend checks
$PackageJson = Join-Path $BackendDir 'package.json'
if (-not (Test-Path $PackageJson)) {
    Add-Result 'Backend package.json' 'FAIL' 'backend/package.json not found.'
} else {
    Invoke-Check 'Backend ESLint' 'npm' @('run', 'lint') $BackendDir
    Invoke-Check 'Backend TypeScript build' 'npm' @('run', 'build') $BackendDir
    if (-not $SkipTests) {
        Invoke-Check 'Backend automated tests' 'npm' @('test') $BackendDir
    } else {
        Add-Result 'Backend automated tests' 'SKIP' 'Skipped by -SkipTests.'
    }
}

# 5. Optional read-only PostgreSQL identity check.
if ($CheckDatabase) {
    Add-Result 'PostgreSQL connection check' 'SKIP' 'Not executed by this first safe version: the repository has conflicting 5432/5433 test-target configuration. No database was modified.'
} else {
    Add-Result 'PostgreSQL connection check' 'SKIP' 'Use -CheckDatabase only after the test target configuration is reconciled. No database was contacted.'
}

# 6. Git status (read-only)
if (Get-Command git -ErrorAction SilentlyContinue) {
    Push-Location $RepoRoot
    try {
        $branch = (& git branch --show-current 2>&1 | Out-String).Trim()
        $status = (& git status --short 2>&1 | Out-String).Trim()
        if ($LASTEXITCODE -eq 0) {
            $detail = "Branch: $branch. Working tree: " + $(if ($status) { 'has changes' } else { 'clean' })
            Add-Result 'Git repository status' 'PASS' $detail
        } else {
            Add-Result 'Git repository status' 'FAIL' $status
        }
    } finally { Pop-Location }
}

$summary = [pscustomobject]@{
    generatedAt = (Get-Date).ToString('o')
    repository = $RepoRoot
    passed = @($Results | Where-Object status -eq 'PASS').Count
    failed = @($Results | Where-Object status -eq 'FAIL').Count
    skipped = @($Results | Where-Object status -eq 'SKIP').Count
    results = $Results
}
$summary | ConvertTo-Json -Depth 6 | Set-Content -Path $ReportFile -Encoding utf8

Write-Host "`nSummary: $($summary.passed) passed, $($summary.failed) failed, $($summary.skipped) skipped" -ForegroundColor Cyan
Write-Host "Report: $ReportFile"
if ($summary.failed -gt 0) { exit 1 }
exit 0
