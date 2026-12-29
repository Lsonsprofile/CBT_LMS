'use strict';

const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const { Client } = require('pg');

const backendRoot = path.resolve(__dirname, '..');
const envPath = path.join(backendRoot, '.env');
const migrationName = '20261231_v2_m0015_platform_catalogue_and_unassigned_admin_login.sql';
const prerequisites = [
  '20261231_v2_m0011_security_fixes.sql',
  '20261231_v2_m0012_legacy_school_session_lookup.sql',
  '20261231_v2_m0013_teacher_invitation_ambiguity.sql',
  '20261231_v2_m0014_teacher_invitation_return_types.sql'
];
const expected = { host: '127.0.0.1', port: 5433, database: 'kidstech_v2_test' };
const catalogueSignature = 'app.create_platform_catalogue_course(text,text)';
const staffLookupSignature = 'public.find_staff_login_account(text,text)';
const adminLookupSignature = 'public.find_school_admin_login_account(text)';

function stop(message) { throw new Error(message); }

function assertTestDatabaseUrl(value) {
  if (!value) stop('TEST_DATABASE_URL is missing from backend .env.');
  let url;
  try { url = new URL(value); }
  catch { stop('TEST_DATABASE_URL is not a valid PostgreSQL URL.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      url.hostname !== expected.host ||
      Number(url.port || 5432) !== expected.port ||
      url.pathname !== '/' + expected.database) {
    stop('Safety stop: TEST_DATABASE_URL must target exactly 127.0.0.1:5433/kidstech_v2_test.');
  }
}

async function main() {
  if (!fs.existsSync(envPath)) stop('backend .env file is missing.');
  const env = dotenv.parse(fs.readFileSync(envPath));
  assertTestDatabaseUrl(env.TEST_DATABASE_URL);
  for (const name of ['TEST_APP_DATABASE_URL', 'TEST_PLATFORM_DATABASE_URL']) {
    if (env[name]) assertTestDatabaseUrl(env[name]);
  }

  const migrationPath = path.join(backendRoot, 'migrations', migrationName);
  if (!fs.existsSync(migrationPath)) stop('M0015 migration file is missing.');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  const client = new Client({
    connectionString: env.TEST_DATABASE_URL,
    connectionTimeoutMillis: 5000,
    query_timeout: 30000,
    statement_timeout: 30000,
    application_name: 'kidstech_apply_m0015_isolated_test'
  });

  let transactionOpen = false;
  await client.connect();
  try {
    const identity = await client.query(
      'SELECT current_database() AS db, current_user AS role, r.rolsuper AS is_superuser ' +
      'FROM pg_roles r WHERE r.rolname = current_user'
    );
    const who = identity.rows[0];
    if (!who || who.db !== expected.database || who.is_superuser !== true) {
      stop('Safety stop: connection must be a PostgreSQL superuser on kidstech_v2_test.');
    }
    console.log('Target verified: ' + who.db + ' / ' + who.role + ' (superuser)');

    const ledgerExists = await client.query(
      "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present"
    );
    if (!ledgerExists.rows[0].present) stop('schema_migrations is missing; no changes made.');

    const ledger = await client.query(
      'SELECT filename FROM public.schema_migrations WHERE filename = ANY($1::text[])',
      [[...prerequisites, migrationName]]
    );
    const recorded = new Set(ledger.rows.map(row => row.filename));
    const missing = prerequisites.filter(name => !recorded.has(name));
    if (missing.length) stop('Prerequisite migration(s) not recorded: ' + missing.join(', '));
    if (recorded.has(migrationName)) stop('M0015 is already recorded. Refusing to run it again.');
    console.log('PASS M0011-M0014 recorded; M0015 pending.');

    // M0015 creates the catalogue helper; only the two login lookup functions
    // must already exist before the migration can safely replace them.
    for (const signature of [staffLookupSignature, adminLookupSignature]) {
      const before = await client.query(
        'SELECT 1 FROM pg_proc WHERE oid = to_regprocedure($1)',
        [signature]
      );
      if (before.rowCount !== 1) stop('Required pre-existing function is missing: ' + signature);
    }

    await client.query('BEGIN');
    transactionOpen = true;
    await client.query(sql);
    await client.query('INSERT INTO public.schema_migrations (filename) VALUES ($1)', [migrationName]);

    const catalogue = await client.query(
      'SELECT owner.rolname AS owner, p.prosecdef AS security_definer, p.proconfig, ' +
      'pg_get_functiondef(p.oid) AS definition, ' +
      'has_function_privilege($1, p.oid, \'EXECUTE\') AS platform_can_execute, ' +
      'EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault(\'f\', p.proowner))) a ' +
      'WHERE a.grantee = 0 AND a.privilege_type = \'EXECUTE\') AS public_can_execute ' +
      'FROM pg_proc p JOIN pg_roles owner ON owner.oid = p.proowner ' +
      'WHERE p.oid = to_regprocedure($2)',
      ['kidstech_platform', catalogueSignature]
    );
    const cat = catalogue.rows[0];
    if (!cat || cat.owner !== 'app_internal' || cat.security_definer !== true ||
        !Array.isArray(cat.proconfig) ||
        !cat.proconfig.includes('search_path=pg_catalog, public, app') ||
        !cat.proconfig.includes('row_security=off') ||
        !cat.platform_can_execute || cat.public_can_execute ||
        !cat.definition.includes('app.has_platform_permission')) {
      stop('Post-check failed: catalogue helper owner, settings, permission check or EXECUTE grants are incorrect.');
    }

    for (const signature of [staffLookupSignature, adminLookupSignature]) {
      const lookup = await client.query(
        'SELECT owner.rolname AS owner, p.prosecdef AS security_definer, p.proconfig, ' +
        'pg_get_functiondef(p.oid) AS definition, ' +
        'has_function_privilege($1, p.oid, \'EXECUTE\') AS platform_can_execute, ' +
        'EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault(\'f\', p.proowner))) a ' +
        'WHERE a.grantee = 0 AND a.privilege_type = \'EXECUTE\') AS public_can_execute ' +
        'FROM pg_proc p JOIN pg_roles owner ON owner.oid = p.proowner WHERE p.oid = to_regprocedure($2)',
        ['kidstech_platform', signature]
      );
      const fn = lookup.rows[0];
      if (!fn || fn.owner !== 'app_internal' || fn.security_definer !== true ||
          !Array.isArray(fn.proconfig) ||
          !fn.proconfig.includes('search_path=pg_catalog, public') ||
          !fn.proconfig.includes('row_security=off') ||
          !fn.platform_can_execute || fn.public_can_execute ||
          !fn.definition.includes('membership.school_id IS NULL')) {
        stop('Post-check failed: unassigned School Admin lookup is not safely configured: ' + signature);
      }
    }

    const directWrite = await client.query(
      'SELECT has_any_column_privilege($1, \'public.courses\', \'INSERT\') AS platform_direct_insert, ' +
      'has_column_privilege($2, \'public.courses\', \'name\', \'INSERT\') AS internal_name_insert, ' +
      'has_column_privilege($2, \'public.courses\', \'description\', \'INSERT\') AS internal_description_insert',
      ['kidstech_platform', 'app_internal']
    );
    if (directWrite.rows[0].platform_direct_insert ||
        !directWrite.rows[0].internal_name_insert ||
        !directWrite.rows[0].internal_description_insert) {
      stop('Post-check failed: global catalogue write privileges are not narrowly scoped.');
    }

    const recordedNow = await client.query(
      'SELECT 1 FROM public.schema_migrations WHERE filename = $1', [migrationName]
    );
    if (recordedNow.rowCount !== 1) stop('Post-check failed: M0015 ledger entry is missing.');

    await client.query('COMMIT');
    transactionOpen = false;
    console.log('PASS catalogue writes are mediated by app_internal and platform permission check.');
    console.log('PASS unassigned School Admin lookups require an active global school_admin membership.');
    console.log('PASS SECURITY DEFINER ownership, fixed settings and restricted grants verified.');
    console.log('PASS M0015 migration and ledger entry committed atomically.');
    console.log('No other database was targeted.');
  } catch (error) {
    if (transactionOpen) {
      try { await client.query('ROLLBACK'); } catch {}
    }
    throw error;
  } finally {
    await client.end();
  }
}

main().catch(error => {
  console.error('M0015 APPLICATION STOPPED: ' +
    (error && error.message ? error.message : String(error)));
  process.exitCode = 1;
});
