'use strict';

const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const { Client } = require('pg');

const backendRoot = path.resolve(__dirname, '..');
const envPath = path.join(backendRoot, '.env');
const migrationName = '20261231_v2_m0016_platform_school_admin_identity_lookup.sql';
const prerequisite = '20261231_v2_m0015_platform_catalogue_and_unassigned_admin_login.sql';
const expected = { host: '127.0.0.1', port: 5432, database: 'kidstech_v2_test' };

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
  if (!fs.existsSync(migrationPath)) stop('M0016 migration file is missing.');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  const client = new Client({
    connectionString: env.TEST_DATABASE_URL,
    connectionTimeoutMillis: 5000,
    query_timeout: 30000,
    statement_timeout: 30000,
    application_name: 'kidstech_apply_m0016_isolated_test'
  });

  let transactionOpen = false;
  await client.connect();
  try {
    const identity = await client.query(
      'SELECT current_database() AS db, current_user AS role, r.rolsuper AS is_superuser ' +
      'FROM pg_catalog.pg_roles r WHERE r.rolname = current_user'
    );
    const who = identity.rows[0];
    if (!who || who.db !== expected.database || who.is_superuser !== true) {
      stop('Safety stop: connection must be a PostgreSQL superuser on kidstech_v2_test.');
    }
    console.log('Target verified: ' + who.db + ' / ' + who.role + ' (superuser)');

    const ledger = await client.query(
      'SELECT filename FROM public.schema_migrations WHERE filename = ANY($1::text[])',
      [[prerequisite, migrationName]]
    );
    const recorded = new Set(ledger.rows.map(row => row.filename));
    if (!recorded.has(prerequisite)) stop('M0015 is not recorded; no changes made.');
    if (recorded.has(migrationName)) stop('M0016 is already recorded. Refusing to run it again.');
    console.log('PASS M0015 recorded; M0016 pending.');

    await client.query('BEGIN');
    transactionOpen = true;
    await client.query(sql);
    await client.query('INSERT INTO public.schema_migrations (filename) VALUES ($1)', [migrationName]);

    const privileges = await client.query(
      'SELECT has_column_privilege($1, $2, $3, \'SELECT\') AS application_lookup, ' +
      'has_column_privilege($1, $2, $4, \'SELECT\') AS user_lookup, ' +
      'has_table_privilege($1, $2, \'SELECT\') AS broad_table_select',
      ['kidstech_platform', 'public.school_admin_identity_registry', 'application_id', 'user_id']
    );
    const granted = privileges.rows[0];
    if (!granted || !granted.application_lookup || !granted.user_lookup || granted.broad_table_select) {
      stop('Post-check failed: Platform Admin registry access is not limited to the two required columns.');
    }

    await client.query('COMMIT');
    transactionOpen = false;
    console.log('PASS Platform Admin can select only application_id and user_id for assignment lookup.');
    console.log('PASS broad table SELECT remains unavailable.');
    console.log('PASS M0016 migration and ledger entry committed atomically.');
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
  console.error('M0016 APPLICATION STOPPED: ' +
    (error && error.message ? error.message : String(error)));
  process.exitCode = 1;
});
