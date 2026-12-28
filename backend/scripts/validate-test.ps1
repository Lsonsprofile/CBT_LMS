$ErrorActionPreference = "Stop"

Write-Host "`n===== KIDSTECH SAFE VALIDATION =====" -ForegroundColor Cyan

$envFile = ".\.env"
if (!(Test-Path $envFile)) {
    throw "Missing .env file."
}

$required = @(
    "TEST_DATABASE_URL",
    "TEST_APP_DATABASE_URL",
    "TEST_PLATFORM_DATABASE_URL"
)

foreach ($name in $required) {

    # Prefer the current PowerShell session variable.
    $value = [Environment]::GetEnvironmentVariable($name, "Process")

    # Fall back to .env only if the session variable is absent.
    if ([string]::IsNullOrWhiteSpace($value)) {
        $line = Get-Content $envFile |
            Where-Object { $_ -match "^\s*$name\s*=" } |
            Select-Object -First 1

        if (!$line) {
            throw "Missing $name. Validation stopped."
        }

        $value = ($line -replace "^\s*$name\s*=", "").Trim()
        $value = $value.Trim('"').Trim("'")
    }

    $uri = $null
    if (![uri]::TryCreate($value, [UriKind]::Absolute, [ref]$uri)) {
        throw "$name is not a valid database URL."
    }

    $database = $uri.AbsolutePath.TrimStart("/")

    if (
        $uri.Scheme -notin @("postgres", "postgresql") -or
        $uri.Host -ne "127.0.0.1" -or
        $uri.Port -ne 5433 -or
        $database -ne "kidstech_v2_test"
    ) {
        throw "$name does not target the approved isolated test database. Validation stopped."
    }

    Set-Item -Path "Env:$name" -Value $value
    Write-Host "$name : isolated target verified." -ForegroundColor Green
}

Write-Host "`n===== TYPESCRIPT BUILD =====" -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) { throw "Build failed." }

Write-Host "`n===== ESLINT =====" -ForegroundColor Cyan
npm run lint
if ($LASTEXITCODE -ne 0) { throw "Lint failed." }

Write-Host "`n===== NODE TEST SUITE =====" -ForegroundColor Cyan
npm test
if ($LASTEXITCODE -ne 0) { throw "Tests failed." }

Write-Host "`nALL VALIDATION STAGES PASSED." -ForegroundColor Green
