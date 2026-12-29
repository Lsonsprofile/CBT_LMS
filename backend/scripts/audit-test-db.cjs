'use strict';

const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const { Client } = require('pg');

const backendRoot = path.resolve(__dirname, '..');
const envPath = path.join(backendRoot, '.env');
const migrationsPath = path.join(backendRoot, 'migrations');
const testEnvSetupPath = path.join(backendRoot, 'tests', 'test-env.setup.ts');
const expectedTarget = {
  host: '127.0.0.1',
  port: '5433',
  database: 'kidstech_v2_test',
};
const connections = [
  { variable: 'TEST_DATABASE_URL', role: 'postgres', kind: 'setup' },
  { variable: 'TEST_APP_DATABASE_URL', role: 'kidstech_app', kind: 'runtime' },
  { variable: 'TEST_PLATFORM_DATABASE_URL', role: 'kidstech_platform', kind: 'runtime' },
];
const failures = [];

function pass(message) {
  console.log(`PASS ${message}`);
}

function fail(message) {
  failures.push(message);
  console.error(`FAIL ${message}`);
}

function stop(message) {
  console.error(`SAFETY STOP ${message}`);
  process.exitCode = 1;
}

function readTestUrls() {
  const fileValues = fs.existsSync(envPath)
    ? dotenv.parse(fs.readFileSync(envPath))
    : {};
  const urls = {};
  let valid = true;

  for (const { variable } of connections) {
    const processValue = process.env[variable];
    const fileValue = fileValues[variable];
    if (processValue && fileValue && processValue !== fileValue) {
      fail(`${variable} conflicts between the process environment and backend .env.`);
      valid = false;
    }

    const value = processValue || fileValue;
    if (!value) {
      fail(`${variable} is missing.`);
      valid = false;
      continue;
    }

    let url;
    try {
      url = new URL(value);
    } catch {
      fail(`${variable} is not a valid PostgreSQL URL.`);
      valid = false;
      continue;
    }

    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      url.hostname !== expectedTarget.host ||
      url.port !== expectedTarget.port ||
      url.pathname !== `/${expectedTarget.database}`
    ) {
      fail(`${variable} must target exactly ${expectedTarget.host}:${expectedTarget.port}/${expectedTarget.database}.`);
      valid = false;
      continue;
    }

    urls[variable] = value;
    pass(`${variable} targets the isolated test endpoint.`);
  }

  return valid ? urls : null;
}

function checkTestRunnerTarget() {
  let source;
  try {
    source = fs.readFileSync(testEnvSetupPath, 'utf8');
  } catch {
    fail('Could not inspect tests/test-env.setup.ts to verify its isolated database guard.');
    return;
  }

  const checks = [
    [/url\.hostname\s*!==\s*['"]127\.0\.0\.1['"]/, '127.0.0.1 host'],
    [/url\.port\s*!==\s*['"]5433['"]/, 'port 5433'],
    [/url\.pathname\s*!==\s*['"]\/kidstech_v2_test['"]/, 'kidstech_v2_test database'],
  ];
  for (const [pattern, description] of checks) {
    if (pattern.test(source)) pass(`Test environment guard checks ${description}.`);
    else fail(`tests/test-env.setup.ts does not enforce the expected ${description}.`);
  }
}

async function withReadOnlyClient(connectionString, callback) {
  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
    application_name: 'kidstech_readonly_test_database_audit',
    options: '-c default_transaction_read_only=on',
  });
  let connected = false;
  let transactionOpen = false;

  try {
    await client.connect();
    connected = true;
    await client.query('BEGIN READ ONLY');
    transactionOpen = true;
    return await callback(client);
  } finally {
    if (transactionOpen) await client.query('ROLLBACK');
    if (connected) await client.end();
  }
}

async function checkConnection(connection, connectionString) {
  try {
    return await withReadOnlyClient(connectionString, async (client) => {
      const result = await client.query(`
        SELECT current_database() AS database_name,
               current_user AS role_name,
               role.rolsuper AS is_superuser,
               role.rolbypassrls AS bypass_rls,
               current_setting('transaction_read_only') = 'on' AS is_read_only
          FROM pg_catalog.pg_roles AS role
         WHERE role.rolname = current_user
      `);
      const identity = result.rows[0];
      const isExpectedIdentity =
        identity &&
        identity.database_name === expectedTarget.database &&
        identity.role_name === connection.role &&
        identity.is_read_only === true &&
        (connection.kind !== 'setup' || identity.is_superuser === true) &&
        (connection.kind !== 'runtime' ||
          (identity.is_superuser === false && identity.bypass_rls === false));

      if (!isExpectedIdentity) {
        fail(`${connection.variable} connected with an unexpected database identity or role configuration.`);
        return false;
      }

      pass(`${connection.variable} connected to the expected isolated database with a read-only transaction.`);
      return true;
    });
  } catch (error) {
    const code = error && typeof error === 'object' && typeof error.code === 'string'
      ? error.code
      : 'unknown';
    fail(`${connection.variable} could not complete its read-only identity check (error code ${code}).`);
    return null;
  }
}

async function auditSchema(setupUrl) {
  try {
    await withReadOnlyClient(setupUrl, async (client) => {
      const ledgerExists = await client.query(
        "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists",
      );
      if (ledgerExists.rows[0]?.exists !== true) {
        fail('public.schema_migrations is missing; applied migrations cannot be verified.');
        return;
      }

      const ledgerResult = await client.query('SELECT filename FROM public.schema_migrations');
      const recorded = new Set(ledgerResult.rows.map((row) => row.filename));
      const migrationFiles = fs.readdirSync(migrationsPath)
        .filter((name) => name.endsWith('.sql'))
        .sort();
      const missingMigrations = migrationFiles.filter((name) => !recorded.has(name));

      if (missingMigrations.length === 0) {
        pass(`All ${migrationFiles.length} local SQL migrations are recorded in the test database.`);
      } else {
        for (const name of missingMigrations) {
          fail(`Migration is not recorded in the test database: ${name}`);
        }
      }

      const objects = await client.query(`
        SELECT to_regclass('public.school_admin_identity_registry') IS NOT NULL AS identity_registry,
               to_regclass('public.school_admin_identity_phone_keys') IS NOT NULL AS identity_phone_keys,
               to_regprocedure('public.normalize_school_admin_identity(text)') IS NOT NULL AS identity_normalizer
      `);
      const objectChecks = [
        ['public.school_admin_identity_registry', objects.rows[0]?.identity_registry],
        ['public.school_admin_identity_phone_keys', objects.rows[0]?.identity_phone_keys],
        ['public.normalize_school_admin_identity(text)', objects.rows[0]?.identity_normalizer],
      ];
      for (const [objectName, exists] of objectChecks) {
        if (exists) pass(`${objectName} exists.`);
        else fail(`${objectName} is missing.`);
      }

      const identityTablesExist =
        objects.rows[0]?.identity_registry === true &&
        objects.rows[0]?.identity_phone_keys === true;
      if (!identityTablesExist) {
        fail('Identity-table privilege checks were skipped because a required table is missing.');
        return;
      }

      const appPrivileges = await client.query(`
        SELECT has_table_privilege('kidstech_app', 'public.school_admin_identity_registry', 'SELECT') AS registry_select,
               has_table_privilege('kidstech_app', 'public.school_admin_identity_registry', 'INSERT') AS registry_insert,
               has_table_privilege('kidstech_app', 'public.school_admin_identity_registry', 'UPDATE') AS registry_update,
               has_table_privilege('kidstech_app', 'public.school_admin_identity_registry', 'DELETE') AS registry_delete,
               has_table_privilege('kidstech_app', 'public.school_admin_identity_phone_keys', 'SELECT') AS phone_keys_select,
               has_table_privilege('kidstech_app', 'public.school_admin_identity_phone_keys', 'INSERT') AS phone_keys_insert,
               has_table_privilege('kidstech_app', 'public.school_admin_identity_phone_keys', 'UPDATE') AS phone_keys_update,
               has_table_privilege('kidstech_app', 'public.school_admin_identity_phone_keys', 'DELETE') AS phone_keys_delete,
               COALESCE(has_function_privilege(
                 'kidstech_app',
                 to_regprocedure('public.normalize_school_admin_identity(text)'),
                 'EXECUTE'
               ), FALSE) AS normalizer_execute
      `);
      const appPrivilegeChecks = [
        ['registry SELECT', appPrivileges.rows[0]?.registry_select],
        ['registry INSERT', appPrivileges.rows[0]?.registry_insert],
        ['registry UPDATE', appPrivileges.rows[0]?.registry_update],
        ['registry DELETE', appPrivileges.rows[0]?.registry_delete],
        ['phone-key SELECT', appPrivileges.rows[0]?.phone_keys_select],
        ['phone-key INSERT', appPrivileges.rows[0]?.phone_keys_insert],
        ['phone-key UPDATE', appPrivileges.rows[0]?.phone_keys_update],
        ['phone-key DELETE', appPrivileges.rows[0]?.phone_keys_delete],
        ['identity normalizer EXECUTE', appPrivileges.rows[0]?.normalizer_execute],
      ];
      for (const [privilegeName, granted] of appPrivilegeChecks) {
        if (granted) pass(`kidstech_app has ${privilegeName}.`);
        else fail(`kidstech_app is missing ${privilegeName}.`);
      }

      const platformPrivileges = await client.query(`
        SELECT has_column_privilege(
                 'kidstech_platform', 'public.school_admin_identity_registry', 'application_id', 'SELECT'
               ) AS application_id_select,
               has_column_privilege(
                 'kidstech_platform', 'public.school_admin_identity_registry', 'user_id', 'SELECT'
               ) AS user_id_select,
               has_column_privilege(
                 'kidstech_platform', 'public.school_admin_identity_registry', 'auth_method', 'SELECT'
               ) AS auth_method_select,
               has_column_privilege(
                 'kidstech_platform', 'public.school_admin_identity_registry', 'id', 'SELECT'
               ) AS id_select,
               has_column_privilege(
                 'kidstech_platform', 'public.school_admin_identity_registry', 'user_id', 'UPDATE'
               ) AS user_id_update
      `);
      const platformPrivilegeChecks = [
        ['application_id SELECT', platformPrivileges.rows[0]?.application_id_select],
        ['user_id SELECT', platformPrivileges.rows[0]?.user_id_select],
        ['auth_method SELECT required by School Admin login', platformPrivileges.rows[0]?.auth_method_select],
        ['id SELECT required by assignment RETURNING', platformPrivileges.rows[0]?.id_select],
        ['user_id UPDATE required by School Admin assignment', platformPrivileges.rows[0]?.user_id_update],
      ];
      for (const [privilegeName, granted] of platformPrivilegeChecks) {
        if (granted) pass(`kidstech_platform has ${privilegeName}.`);
        else fail(`kidstech_platform is missing ${privilegeName}.`);
      }
    });
  } catch (error) {
    const code = error && typeof error === 'object' && typeof error.code === 'string'
      ? error.code
      : 'unknown';
    fail(`Read-only schema audit failed (error code ${code}).`);
  }
}

async function main() {
  const urls = readTestUrls();
  if (!urls) {
    stop('Database connections were not opened because the isolated test URL checks failed.');
    return;
  }

  checkTestRunnerTarget();

  const identityResults = [];
  for (const connection of connections) {
    const identity = await checkConnection(connection, urls[connection.variable]);
    identityResults.push({ connection, identity });
  }

  const setupResult = identityResults.find(({ connection }) => connection.kind === 'setup');
  if (setupResult && setupResult.identity === true) {
    await auditSchema(urls.TEST_DATABASE_URL);
  } else {
    fail('Schema checks were skipped because the setup connection identity was not verified.');
  }

  if (failures.length > 0) {
    console.error(`Test database audit failed with ${failures.length} finding(s). No data was modified.`);
    process.exitCode = 1;
    return;
  }

  console.log('Test database audit passed. All database transactions were read-only.');
}

main().catch((error) => {
  const code = error && typeof error === 'object' && typeof error.code === 'string'
    ? error.code
    : 'unknown';
  console.error(`Test database audit stopped unexpectedly (error code ${code}).`);
  process.exitCode = 1;
});
