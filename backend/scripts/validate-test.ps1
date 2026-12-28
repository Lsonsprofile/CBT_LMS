$ErrorActionPreference = 'Stop'

Write-Host "`n===== KIDSTECH SAFE VALIDATION =====" -ForegroundColor Cyan

$backendRoot = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $backendRoot '.env'
$required = @(
    'TEST_DATABASE_URL',
    'TEST_APP_DATABASE_URL',
    'TEST_PLATFORM_DATABASE_URL'
)
$environmentNames = @(
    $required
    'DATABASE_URL'
    'PLATFORM_DATABASE_URL'
    'MIGRATION_DATABASE_URL'
    'MIGRATE_PLATFORM_DATABASE'
)
$originalEnvironment = @{}
foreach ($name in $environmentNames) {
    $originalEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

Push-Location $backendRoot
try {
    if (!(Test-Path -LiteralPath $envFile -PathType Leaf)) {
        throw 'Missing backend .env file. Validation stopped.'
    }

    $null = Get-Command node.exe -ErrorAction Stop
    $null = Get-Command npm.cmd -ErrorAction Stop

    # Use dotenv's parser so quoted values and standard .env syntax are handled consistently.
    $dotenvParseScript = @'
const fs = require('node:fs');
const dotenv = require('dotenv');
const names = [
  'TEST_DATABASE_URL',
  'TEST_APP_DATABASE_URL',
  'TEST_PLATFORM_DATABASE_URL',
];
const parsed = dotenv.parse(fs.readFileSync('.env'));
const values = {};
for (const name of names) {
  if (Object.prototype.hasOwnProperty.call(parsed, name)) {
    values[name] = parsed[name];
  }
}
process.stdout.write(JSON.stringify(values));
'@
    $dotenvJson = & node.exe -e $dotenvParseScript
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not parse backend .env. Validation stopped.'
    }

    try {
        $dotenvValues = ConvertFrom-Json -InputObject ([string]$dotenvJson) -ErrorAction Stop
    }
    catch {
        throw 'Could not read required test variables from backend .env. Validation stopped.'
    }

    $effectiveValues = @{}
    foreach ($name in $required) {
        $processValue = [Environment]::GetEnvironmentVariable($name, 'Process')
        $fileProperty = $dotenvValues.PSObject.Properties[$name]
        $fileValue = $null
        if ($null -ne $fileProperty) {
            $fileValue = [string]$fileProperty.Value
        }

        $hasProcessValue = ![string]::IsNullOrWhiteSpace($processValue)
        $hasFileValue = ![string]::IsNullOrWhiteSpace($fileValue)
        if ($hasProcessValue -and $hasFileValue -and $processValue -cne $fileValue) {
            throw "$name differs between the PowerShell process and .env. Validation stopped."
        }

        if ($hasProcessValue) {
            $value = $processValue
        }
        elseif ($hasFileValue) {
            $value = $fileValue
        }
        else {
            throw "Missing required test database variable $name. Validation stopped."
        }

        $uri = $null
        if (![Uri]::TryCreate($value, [UriKind]::Absolute, [ref]$uri)) {
            throw "$name is not a valid PostgreSQL URL. Validation stopped."
        }

        $isPostgresScheme = ($uri.Scheme -eq 'postgres' -or $uri.Scheme -eq 'postgresql')
        if (
            !$isPostgresScheme -or
            $uri.Host -ne '127.0.0.1' -or
            $uri.Port -ne 5433 -or
            $uri.AbsolutePath -ne '/kidstech_v2_test'
        ) {
            throw "$name does not target the approved isolated test database. Validation stopped."
        }

        $effectiveValues[$name] = $value
    }

    foreach ($name in $required) {
        [Environment]::SetEnvironmentVariable($name, $effectiveValues[$name], 'Process')
        Write-Host "$name : isolated target configured." -ForegroundColor Green
    }

    # Tests that import the application database config use these names.
    # Never inherit production runtime connection variables into the test run.
    $env:DATABASE_URL = $effectiveValues['TEST_APP_DATABASE_URL']
    $env:PLATFORM_DATABASE_URL = $effectiveValues['TEST_PLATFORM_DATABASE_URL']

    # Fail closed if a migration command is accidentally added to a test script.
    $env:MIGRATION_DATABASE_URL = ''
    $env:MIGRATE_PLATFORM_DATABASE = 'false'

    Write-Host "`n===== READ-ONLY DATABASE IDENTITY CHECKS =====" -ForegroundColor Cyan
    $identityCheckScript = @'
const { Client } = require('pg');

const expected = [
  // The setup connection must be privileged, but its role name is deployment-specific.
  { variable: 'TEST_DATABASE_URL', privileged: true },
  { variable: 'TEST_APP_DATABASE_URL', role: 'kidstech_app', restricted: true },
  { variable: 'TEST_PLATFORM_DATABASE_URL', role: 'kidstech_platform', restricted: true },
];
const identitySql = `
  SELECT current_database() AS database_name,
         current_user AS role_name,
         role.rolsuper AS is_superuser,
         role.rolbypassrls AS bypass_rls
    FROM pg_catalog.pg_roles AS role
   WHERE role.rolname = current_user
`;

async function verifyIdentity(connection) {
  const client = new Client({
    connectionString: process.env[connection.variable],
    connectionTimeoutMillis: 5000,
    query_timeout: 5000,
  });
  let connected = false;
  try {
    await client.connect();
    connected = true;
    const result = await client.query(identitySql);
    const identity = result.rows[0];
    return Boolean(
      identity &&
      identity.database_name === 'kidstech_v2_test' &&
      (!connection.role || identity.role_name === connection.role) &&
      (!connection.restricted ||
        (identity.is_superuser === false && identity.bypass_rls === false)) &&
      (!connection.privileged ||
        (identity.is_superuser === true || identity.bypass_rls === true))
    );
  } finally {
    if (connected) {
      await client.end();
    }
  }
}

(async () => {
  for (const connection of expected) {
    let verified = false;
    try {
      verified = await verifyIdentity(connection);
    } catch {
      verified = false;
    }
    if (!verified) {
      console.error(`${connection.variable}: read-only identity check failed.`);
      process.exitCode = 1;
      return;
    }
    console.log(`${connection.variable}: isolated database identity verified.`);
  }
})().catch(() => {
  console.error('Read-only database identity checks failed.');
  process.exitCode = 1;
});
'@
    & node.exe -e $identityCheckScript
    if ($LASTEXITCODE -ne 0) {
        throw 'Read-only database identity checks failed. Validation stopped.'
    }

    Write-Host "`n===== TYPESCRIPT BUILD =====" -ForegroundColor Cyan
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) {
        throw 'Build failed. Validation stopped.'
    }

    Write-Host "`n===== ESLINT =====" -ForegroundColor Cyan
    & npm.cmd run lint
    if ($LASTEXITCODE -ne 0) {
        throw 'Lint failed. Validation stopped.'
    }

    Write-Host "`n===== NODE TEST SUITE =====" -ForegroundColor Cyan
    & npm.cmd test
    if ($LASTEXITCODE -ne 0) {
        throw 'Tests failed. Validation stopped.'
    }

    Write-Host "`nALL SAFE VALIDATION STAGES PASSED." -ForegroundColor Green
}
finally {
    foreach ($name in $environmentNames) {
        [Environment]::SetEnvironmentVariable($name, $originalEnvironment[$name], 'Process')
    }
    Pop-Location
}
