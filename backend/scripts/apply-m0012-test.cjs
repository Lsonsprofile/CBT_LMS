'use strict';

const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const { Client } = require('pg');

const backendRoot = path.resolve(__dirname, '..');
const envPath = path.join(backendRoot, '.env');
const migrationName = '20261231_v2_m0012_legacy_school_session_lookup.sql';
const prerequisite = '20261231_v2_m0011_security_fixes.sql';
const nextMigration = '20261231_v2_m0013_teacher_invitation_ambiguity.sql';
const expected = { host: '127.0.0.1', port: 5433, database: 'kidstech_v2_test' };
const signature = 'app.resolve_legacy_school_user_session(text)';

function stop(message) {
  throw new Error(message);
}

function assertTestDatabaseUrl(value, variableName) {
  if (!value) stop(variableName + ' is missing from backend .env.');
  let url;
  try {
    url = new URL(value);
  } catch {
    stop(variableName + ' is not a valid PostgreSQL URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      url.hostname !== expected.host ||
      Number(url.port || 5432) !== expected.port ||
      url.pathname !== '/' + expected.database) {
    stop('Safety stop: ' + variableName +
      ' must target exactly 127.0.0.1:5433/kidstech_v2_test.');
  }
}

async function main() {
  if (!fs.existsSync(envPath)) stop('backend .env file is missing.');
  const env = dotenv.parse(fs.readFileSync(envPath));
  assertTestDatabaseUrl(env.TEST_DATABASE_URL, 'TEST_DATABASE_URL');

  // Optional app/platform test URLs must point to the same isolated database.
  // This script opens only TEST_DATABASE_URL.
  for (const name of ['TEST_APP_DATABASE_URL', 'TEST_PLATFORM_DATABASE_URL']) {
    if (env[name]) assertTestDatabaseUrl(env[name], name);
  }

  const migrationPath = path.join(backendRoot, 'migrations', migrationName);
  if (!fs.existsSync(migrationPath)) stop('M0012 migration file is missing.');
  const sql = fs.readFileSync(migrationPath, 'utf8');

  const client = new Client({
    connectionString: env.TEST_DATABASE_URL,
    connectionTimeoutMillis: 5000,
    query_timeout: 30000,
    statement_timeout: 30000,
    application_name: 'kidstech_apply_m0012_isolated_test'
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
      [[prerequisite, migrationName, nextMigration]]
    );
    const recorded = new Set(ledger.rows.map(row => row.filename));
    if (!recorded.has(prerequisite)) {
      stop('M0011 is not recorded. M0012 was not applied.');
    }
    if (recorded.has(migrationName)) {
      stop('M0012 is already recorded. Refusing to run it again.');
    }
    if (recorded.has(nextMigration)) {
      stop('M0013 is already recorded while M0012 is pending. Refusing to change migration history.');
    }
    console.log('PASS M0011 recorded; M0012 pending; M0013 not recorded.');

    const roles = await client.query(
      "SELECT " +
      "EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_internal' AND rolcanlogin = FALSE AND rolsuper = FALSE AND rolbypassrls = TRUE) AS internal_role_safe, " +
      "EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kidstech_app' AND rolcanlogin = TRUE AND rolsuper = FALSE AND rolbypassrls = FALSE) AS app_role_safe"
    );
    if (!roles.rows[0].internal_role_safe || !roles.rows[0].app_role_safe) {
      stop('Required app_internal or kidstech_app role configuration is unsafe; no changes made.');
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
      'p.provolatile AS volatility, p.proconfig, pg_get_functiondef(p.oid) AS definition, ' +
      'has_function_privilege($1, p.oid, \'EXECUTE\') AS app_can_execute, ' +
      'has_function_privilege($2, p.oid, \'EXECUTE\') AS platform_can_execute, ' +
      'has_function_privilege($3, p.oid, \'EXECUTE\') AS api_can_execute, ' +
      'EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault(\'f\', p.proowner))) a ' +
      'WHERE a.grantee = 0 AND a.privilege_type = \'EXECUTE\') AS public_can_execute ' +
      'FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace ' +
      'JOIN pg_roles r ON r.oid = p.proowner ' +
      'WHERE n.nspname = $4 AND p.oid = to_regprocedure($5)',
      ['kidstech_app', 'kidstech_platform', 'app_api', 'app', signature]
    );
    const fn = verified.rows[0];
    if (!fn || fn.owner !== 'app_internal' || fn.security_definer !== true ||
        fn.volatility !== 's') {
      stop('Post-check failed: resolver owner, SECURITY DEFINER, or STABLE property is incorrect.');
    }
    if (!Array.isArray(fn.proconfig) ||
        !fn.proconfig.includes('search_path=pg_catalog, public, app') ||
        !fn.proconfig.includes('row_security=off')) {
      stop('Post-check failed: resolver fixed search_path or row_security setting is missing.');
    }
    if (!fn.app_can_execute || fn.platform_can_execute || fn.api_can_execute ||
        fn.public_can_execute) {
      stop('Post-check failed: resolver EXECUTE privileges are broader or narrower than intended.');
    }

    const requiredDefinitionParts = [
      'session.token_hash = p_token_hash',
      'session.revoked_at IS NULL',
      'session.expires_at > now()',
      'account.status = \'active\'',
      'school.status = \'active\'',
      'membership.status = \'active\''
    ];
    for (const part of requiredDefinitionParts) {
      if (!fn.definition.toLowerCase().includes(part.toLowerCase())) {
        stop('Post-check failed: resolver is missing required condition: ' + part);
      }
    }

    const columnGrant = await client.query(
      "SELECT " +
      "has_column_privilege('app_internal','public.school_user_sessions','id','SELECT') AS id_ok, " +
      "has_column_privilege('app_internal','public.school_user_sessions','school_id','SELECT') AS school_ok, " +
      "has_column_privilege('app_internal','public.school_user_sessions','user_id','SELECT') AS user_ok, " +
      "has_column_privilege('app_internal','public.school_user_sessions','token_hash','SELECT') AS token_ok, " +
      "has_column_privilege('app_internal','public.school_user_sessions','expires_at','SELECT') AS expiry_ok, " +
      "has_column_privilege('app_internal','public.school_user_sessions','revoked_at','SELECT') AS revoked_ok"
    );
    if (Object.values(columnGrant.rows[0]).some(value => value !== true)) {
      stop('Post-check failed: one or more narrow school_user_sessions column grants are missing.');
    }

    const migrationRecorded = await client.query(
      'SELECT 1 FROM public.schema_migrations WHERE filename = $1',
      [migrationName]
    );
    if (migrationRecorded.rowCount !== 1) {
      stop('Post-check failed: M0012 ledger entry is missing.');
    }

    await client.query('COMMIT');
    transactionOpen = false;
    console.log('PASS legacy school-session resolver owner, SECURITY DEFINER, STABLE and fixed settings verified.');
    console.log('PASS resolver EXECUTE granted only to kidstech_app.');
    console.log('PASS six narrow school_user_sessions column SELECT grants verified.');
    console.log('PASS active, unexpired, unrevoked session and active membership checks verified.');
    console.log('PASS M0012 migration and ledger entry committed atomically.');
    console.log('M0013 can now be applied using scripts/apply-m0013-test.cjs.');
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
  console.error('M0012 APPLICATION STOPPED: ' +
    (error && error.message ? error.message : String(error)));
  process.exitCode = 1;
});
