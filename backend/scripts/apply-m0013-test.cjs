'use strict';

const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const { Client } = require('pg');

const backendRoot = path.resolve(__dirname, '..');
const envPath = path.join(backendRoot, '.env');
const migrationName = '20261231_v2_m0013_teacher_invitation_ambiguity.sql';
const prerequisites = [
  '20261231_v2_m0011_security_fixes.sql',
  '20261231_v2_m0012_legacy_school_session_lookup.sql'
];
const expected = { host: '127.0.0.1', port: 5433, database: 'kidstech_v2_test' };
const signature = 'app.accept_teacher_invitation(uuid,character,text,text,text)';

function stop(message) {
  throw new Error(message);
}

function assertTestDatabaseUrl(value) {
  if (!value) stop('TEST_DATABASE_URL is missing from backend .env.');
  let url;
  try {
    url = new URL(value);
  } catch {
    stop('TEST_DATABASE_URL is not a valid PostgreSQL URL.');
  }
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

  // If alternate test connection variables are present, they must identify
  // the same isolated database. This script still opens only TEST_DATABASE_URL.
  for (const name of ['TEST_APP_DATABASE_URL', 'TEST_PLATFORM_DATABASE_URL']) {
    if (env[name]) assertTestDatabaseUrl(env[name]);
  }

  const migrationPath = path.join(backendRoot, 'migrations', migrationName);
  if (!fs.existsSync(migrationPath)) stop('M0013 migration file is missing.');
  const sql = fs.readFileSync(migrationPath, 'utf8');

  const client = new Client({
    connectionString: env.TEST_DATABASE_URL,
    connectionTimeoutMillis: 5000,
    query_timeout: 30000,
    statement_timeout: 30000,
    application_name: 'kidstech_apply_m0013_isolated_test'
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
    if (!ledgerExists.rows[0].present) {
      stop('schema_migrations is missing; no changes made.');
    }

    const ledger = await client.query(
      'SELECT filename FROM public.schema_migrations WHERE filename = ANY($1::text[])',
      [[...prerequisites, migrationName]]
    );
    const recorded = new Set(ledger.rows.map(row => row.filename));
    const missing = prerequisites.filter(name => !recorded.has(name));
    if (missing.length) {
      stop('Prerequisite migration(s) not recorded: ' + missing.join(', ') +
        '. Apply prerequisites in order first; this script will not apply them.');
    }
    if (recorded.has(migrationName)) {
      stop('M0013 is already recorded. Refusing to run it again.');
    }
    console.log('PASS M0011 and M0012 recorded; M0013 pending.');

    const functionBefore = await client.query(
      'SELECT p.oid, r.rolname AS owner, p.prosecdef AS security_definer ' +
      'FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace ' +
      'JOIN pg_roles r ON r.oid = p.proowner ' +
      'WHERE n.nspname = $1 AND p.oid = to_regprocedure($2)',
      ['app', signature]
    );
    if (functionBefore.rowCount !== 1) {
      stop('Expected app.accept_teacher_invitation function is missing; no changes made.');
    }

    await client.query('BEGIN');
    transactionOpen = true;
    await client.query(sql);
    await client.query(
      'INSERT INTO public.schema_migrations (filename) VALUES ($1)',
      [migrationName]
    );

    const verified = await client.query(
      'SELECT p.oid, r.rolname AS owner, p.prosecdef AS security_definer, ' +
      'p.proconfig, pg_get_functiondef(p.oid) AS definition, ' +
      'has_function_privilege($1, p.oid, \'EXECUTE\') AS platform_can_execute, ' +
      'EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault(\'f\', p.proowner))) a ' +
      'WHERE a.grantee = 0 AND a.privilege_type = \'EXECUTE\') AS public_can_execute ' +
      'FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace ' +
      'JOIN pg_roles r ON r.oid = p.proowner ' +
      'WHERE n.nspname = $2 AND p.oid = to_regprocedure($3)',
      ['kidstech_platform', 'app', signature]
    );
    const fn = verified.rows[0];
    if (!fn || fn.owner !== 'app_internal' || fn.security_definer !== true) {
      stop('Post-check failed: function owner or SECURITY DEFINER property is incorrect.');
    }
    if (!Array.isArray(fn.proconfig) ||
        !fn.proconfig.includes('search_path=pg_catalog, public, app') ||
        !fn.proconfig.includes('row_security=off')) {
      stop('Post-check failed: fixed search_path or row_security setting is missing.');
    }
    if (!fn.platform_can_execute || fn.public_can_execute) {
      stop('Post-check failed: expected restricted EXECUTE grants are not present.');
    }
    if (!fn.definition.includes('target_invitation.id = p_invitation_id') ||
        !fn.definition.includes('target_invitation.accepted_at IS NULL') ||
        !fn.definition.includes('target_invitation.revoked_at IS NULL')) {
      stop('Post-check failed: qualified invitation UPDATE predicate was not installed.');
    }

    const migrationRecorded = await client.query(
      'SELECT 1 FROM public.schema_migrations WHERE filename = $1',
      [migrationName]
    );
    if (migrationRecorded.rowCount !== 1) {
      stop('Post-check failed: M0013 ledger entry is missing.');
    }

    await client.query('COMMIT');
    transactionOpen = false;
    console.log('PASS M0013 function definition and restricted grants verified.');
    console.log('PASS function owner app_internal; SECURITY DEFINER and fixed settings verified.');
    console.log('PASS M0013 migration and ledger entry committed atomically.');
    console.log('No other database was targeted.');
  } catch (error) {
    if (transactionOpen) {
      try { await client.query('ROLLBACK'); } catch {}
      transactionOpen = false;
    }
    throw error;
  } finally {
    await client.end();
  }
}

main().catch(error => {
  console.error('M0013 APPLICATION STOPPED: ' +
    (error && error.message ? error.message : String(error)));
  process.exitCode = 1;
});
