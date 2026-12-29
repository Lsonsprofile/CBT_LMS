$ErrorActionPreference = 'Stop'

Write-Host "===== KIDSTECH TEST DATABASE AUDIT (READ ONLY) =====" -ForegroundColor Cyan

$backendRoot = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $backendRoot '.env'
if (!(Test-Path -LiteralPath $envFile -PathType Leaf)) {
    throw 'Missing backend .env file. Audit stopped.'
}

$null = Get-Command node.exe -ErrorAction Stop
Push-Location $backendRoot
try {
    $auditScript = @'
const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const { Client } = require('pg');

const required = ['TEST_DATABASE_URL', 'TEST_APP_DATABASE_URL', 'TEST_PLATFORM_DATABASE_URL'];
const parsed = dotenv.parse(fs.readFileSync('.env'));
const expectedDatabase = 'kidstech_v2_test';
const expectedHost = '127.0.0.1';
const expectedPort = 5433;
const migrationDir = path.join(process.cwd(), 'migrations');

function assertSafeTarget(name, value) {
  if (!value) throw new Error(name + ' is missing from .env.');
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      url.hostname !== expectedHost ||
      Number(url.port || 5432) !== expectedPort ||
      url.pathname !== '/' + expectedDatabase) {
    throw new Error(name + ' does not point to the approved isolated test database. No audit connection was opened.');
  }
}

function printSection(title) {
  console.log('\n===== ' + title + ' =====');
}

async function main() {
  const connections = {};
  for (const name of required) {
    const value = parsed[name];
    assertSafeTarget(name, value);
    connections[name] = value;
  }

  const clients = {};
  try {
    for (const name of required) {
      const client = new Client({
        connectionString: connections[name],
        connectionTimeoutMillis: 5000,
        query_timeout: 10000,
        statement_timeout: 10000,
        application_name: 'kidstech_read_only_audit',
      });
      await client.connect();
      await client.query('BEGIN READ ONLY');
      clients[name] = client;
    }

    printSection('CONNECTION IDENTITY');
    let identityFailed = false;
    for (const name of required) {
      const result = await clients[name].query(
        'SELECT current_database() AS database_name, current_user AS role_name, ' +
        'role.rolsuper AS is_superuser, role.rolbypassrls AS bypass_rls, role.rolcanlogin AS can_login ' +
        'FROM pg_catalog.pg_roles AS role WHERE role.rolname = current_user'
      );
      const row = result.rows[0];
      const expectedRole = name === 'TEST_APP_DATABASE_URL'
        ? 'kidstech_app'
        : name === 'TEST_PLATFORM_DATABASE_URL' ? 'kidstech_platform' : null;
      const safe = row &&
        row.database_name === expectedDatabase &&
        (!expectedRole || row.role_name === expectedRole) &&
        (name === 'TEST_DATABASE_URL'
          ? row.is_superuser === true || row.bypass_rls === true
          : row.is_superuser === false && row.bypass_rls === false);
      console.log((safe ? 'PASS ' : 'FAIL ') + name + ': database=' +
        (row?.database_name ?? 'unknown') + ', role=' + (row?.role_name ?? 'unknown') +
        ', superuser=' + (row?.is_superuser ?? 'unknown') +
        ', bypassrls=' + (row?.bypass_rls ?? 'unknown'));
      if (!safe) identityFailed = true;
    }
    if (identityFailed) throw new Error('Connection identity check failed; remaining audit checks stopped.');

    const admin = clients.TEST_DATABASE_URL;

    printSection('ROLE CONFIGURATION');
    const roles = await admin.query(
      "SELECT rolname, rolcanlogin, rolsuper, rolbypassrls FROM pg_catalog.pg_roles " +
      "WHERE rolname IN ('app_internal','app_api','kidstech_app','kidstech_platform') ORDER BY rolname"
    );
    const foundRoles = new Set(roles.rows.map(row => row.rolname));
    for (const row of roles.rows) {
      console.log(row.rolname + ': LOGIN=' + row.rolcanlogin +
        ', SUPERUSER=' + row.rolsuper + ', BYPASSRLS=' + row.rolbypassrls);
    }
    for (const name of ['app_internal','app_api','kidstech_app','kidstech_platform']) {
      if (!foundRoles.has(name)) console.log('FAIL missing role: ' + name);
    }

    printSection('MIGRATION FILES VS LEDGER');
    const files = fs.readdirSync(migrationDir).filter(file => file.toLowerCase().endsWith('.sql')).sort();
    const ledgerExists = await admin.query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists");
    let applied = new Set();
    if (ledgerExists.rows[0].exists) {
      const ledger = await admin.query('SELECT filename FROM public.schema_migrations ORDER BY filename');
      applied = new Set(ledger.rows.map(row => row.filename));
    } else {
      console.log('FAIL public.schema_migrations does not exist.');
    }
    const missing = files.filter(file => !applied.has(file));
    const unknown = [...applied].filter(file => !files.includes(file));
    console.log('Migration files: ' + files.length + '; ledger entries: ' + applied.size +
      '; files absent from ledger: ' + missing.length + '; ledger entries without local files: ' + unknown.length);
    for (const file of missing) console.log('NOT RECORDED  ' + file);
    for (const file of unknown) console.log('NO LOCAL FILE ' + file);

    printSection('RLS SUMMARY');
    const rls = await admin.query(
      "SELECT COUNT(*) FILTER (WHERE c.relrowsecurity) AS enabled, " +
      "COUNT(*) FILTER (WHERE c.relforcerowsecurity) AS forced, COUNT(*) AS ordinary_tables " +
      "FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace " +
      "WHERE n.nspname = 'public' AND c.relkind = 'r'"
    );
    const r = rls.rows[0];
    console.log('public tables=' + r.ordinary_tables + '; RLS enabled=' + r.enabled + '; RLS forced=' + r.forced);

    printSection('M0010 / M0011 SECURITY SENTINELS');
    const functions = await admin.query(
      "SELECT n.nspname || '.' || p.proname AS function_name " +
      "FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace " +
      "WHERE (n.nspname = 'app' AND p.proname IN " +
      "('current_user_id','current_school_id','current_role_key','has_current_permission','is_member_of','resolve_auth_session')) " +
      "OR (n.nspname = 'public' AND p.proname = 'find_school_user_session') ORDER BY function_name"
    );
    for (const row of functions.rows) console.log('FUNCTION ' + row.function_name);

    const policies = await admin.query(
      "SELECT tablename, policyname, roles::text AS roles, cmd FROM pg_catalog.pg_policies " +
      "WHERE schemaname = 'public' AND tablename IN ('class_courses','school_membership_permissions','users') " +
      "ORDER BY tablename, policyname"
    );
    for (const row of policies.rows) {
      console.log('POLICY ' + row.tablename + '.' + row.policyname +
        ' roles=' + row.roles + ' command=' + row.cmd);
    }
    const classPolicyNames = new Set(
      policies.rows.filter(row => row.tablename === 'class_courses').map(row => row.policyname)
    );
    console.log('M0011 class_courses_scoped_select: ' +
      (classPolicyNames.has('class_courses_scoped_select') ? 'PRESENT' : 'NOT FOUND'));
    console.log('Legacy class_courses p_tenant: ' +
      (classPolicyNames.has('p_tenant') ? 'PRESENT' : 'absent'));
    console.log('Legacy class_courses p_admin_all: ' +
      (classPolicyNames.has('p_admin_all') ? 'PRESENT' : 'absent'));

    printSection('AUDIT INTERPRETATION');
    for (const migration of [
      '20261231_v2_m0010_rls.sql',
      '20261231_v2_m0011_security_fixes.sql',
    ]) {
      console.log(migration + ': ' + (applied.has(migration) ? 'RECORDED' : 'NOT RECORDED'));
    }
    console.log('READ ONLY: no SQL changes, migration execution, or ledger updates were performed.');
    console.log('A missing ledger entry does not prove every SQL change from that migration is absent.');
    console.log('Review migration dependencies and sentinel drift before any repair.');
  } finally {
    for (const client of Object.values(clients)) {
      try { await client.query('ROLLBACK'); } catch {}
      try { await client.end(); } catch {}
    }
  }
}

main().catch(error => {
  console.error('\nAUDIT STOPPED: ' + error.message);
  process.exitCode = 1;
});
'@

    $auditScriptPath = Join-Path $backendRoot ('.kidstech-audit-' + [Guid]::NewGuid().ToString('N') + '.cjs')
    try {
        $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
        [System.IO.File]::WriteAllText($auditScriptPath, $auditScript, $utf8NoBom)
        & node.exe $auditScriptPath
        if ($LASTEXITCODE -ne 0) {
            throw 'Database audit did not complete successfully.'
        }
    }
    finally {
        if (Test-Path -LiteralPath $auditScriptPath) {
            Remove-Item -LiteralPath $auditScriptPath -Force
        }
    }
}
finally {
    Pop-Location
}
