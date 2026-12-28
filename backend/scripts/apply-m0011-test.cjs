'use strict';

const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const { Client } = require('pg');

const backendRoot = path.resolve(__dirname, '..');
const envPath = path.join(backendRoot, '.env');
const migrationName = '20261231_v2_m0011_security_fixes.sql';
const expected = { host: '127.0.0.1', port: 5433, database: 'kidstech_v2_test' };

const expectedPolicies = [
  'classes_scoped_select','classes_school_admin_insert','classes_school_admin_update','classes_school_admin_delete',
  'student_enrolments_scoped_select','student_enrolments_school_admin_insert','student_enrolments_school_admin_update',
  'class_courses_scoped_select','class_courses_school_admin_insert','class_courses_school_admin_update',
  'class_courses_school_admin_delete','teacher_assignments_scoped_select','teacher_assignments_school_admin_insert',
  'teacher_assignments_school_admin_delete','conversations_participant_select','conversations_participant_insert',
  'conversations_participant_touch','conversation_participants_member_select','conversation_participants_creator_insert',
  'conversation_participants_own_state_update','messages_participant_select','messages_participant_insert'
];
const expectedFunctions = [
  'app.is_current_conversation_participant(uuid,uuid)',
  'app.is_current_conversation_creator(uuid,uuid)',
  'app.is_active_school_participant(uuid,uuid,text)',
  'app.guard_conversation_participant_state()',
  'app.prevent_session_unrevocation()'
];
const expectedTriggers = [
  'conversation_participant_state_guard','auth_sessions_no_unrevoke',
  'school_user_sessions_no_unrevoke','teacher_sessions_no_unrevoke',
  'platform_admin_sessions_no_unrevoke'
];

function stop(message) { throw new Error(message); }

async function main() {
  if (!fs.existsSync(envPath)) stop('backend .env file is missing.');
  const env = dotenv.parse(fs.readFileSync(envPath));
  const connectionString = env.TEST_DATABASE_URL;
  if (!connectionString) stop('TEST_DATABASE_URL is missing from backend .env.');

  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      url.hostname !== expected.host ||
      Number(url.port || 5432) !== expected.port ||
      url.pathname !== '/' + expected.database) {
    stop('Safety stop: TEST_DATABASE_URL must target exactly 127.0.0.1:5433/kidstech_v2_test.');
  }

  const migrationPath = path.join(backendRoot, 'migrations', migrationName);
  if (!fs.existsSync(migrationPath)) stop('M0011 migration file is missing.');
  const sql = fs.readFileSync(migrationPath, 'utf8');

  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 5000,
    query_timeout: 30000,
    statement_timeout: 30000,
    application_name: 'kidstech_apply_m0011_isolated_test'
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
      \"SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present\"
    );
    if (!ledgerExists.rows[0].present) stop('schema_migrations is missing; no changes made.');

    const ledger = await client.query(
      'SELECT filename FROM public.schema_migrations WHERE filename = ANY($1::text[])',
      [['20261231_v2_m0010_rls.sql', migrationName]]
    );
    const recorded = new Set(ledger.rows.map(row => row.filename));
    if (!recorded.has('20261231_v2_m0010_rls.sql')) {
      stop('M0010 is not recorded. M0011 was not applied.');
    }
    if (recorded.has(migrationName)) {
      stop('M0011 is already recorded. Refusing to run it again.');
    }
    console.log('PASS M0010 recorded; M0011 pending.');

    await client.query('BEGIN');
    transactionOpen = true;
    await client.query(sql);
    await client.query(
      'INSERT INTO public.schema_migrations (filename) VALUES ($1)',
      [migrationName]
    );

    const policies = await client.query(
      'SELECT policyname FROM pg_policies WHERE schemaname = \\'public\\' AND policyname = ANY($1::text[])',
      [expectedPolicies]
    );
    const policySet = new Set(policies.rows.map(row => row.policyname));
    const missingPolicies = expectedPolicies.filter(name => !policySet.has(name));
    if (missingPolicies.length) stop('Post-check failed; missing policies: ' + missingPolicies.join(', '));

    for (const signature of expectedFunctions) {
      const result = await client.query(
        'SELECT to_regprocedure($1) IS NOT NULL AS present', [signature]
      );
      if (!result.rows[0].present) stop('Post-check failed; missing function ' + signature);
    }

    const triggers = await client.query(
      'SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname = ANY($1::text[])',
      [expectedTriggers]
    );
    const triggerSet = new Set(triggers.rows.map(row => row.tgname));
    const missingTriggers = expectedTriggers.filter(name => !triggerSet.has(name));
    if (missingTriggers.length) stop('Post-check failed; missing triggers: ' + missingTriggers.join(', '));

    const grants = await client.query(
      \"SELECT has_column_privilege('kidstech_platform','public.teacher_sessions','last_used_at','UPDATE') AS can_touch, \" +
      \"has_column_privilege('kidstech_platform','public.teacher_sessions','token_hash','SELECT') AS can_read_token, \" +
      \"has_table_privilege('kidstech_app','public.teacher_sessions','UPDATE') AS app_has_table_update\"
    );
    if (!grants.rows[0].can_touch || !grants.rows[0].can_read_token) {
      stop('Post-check failed; expected narrow teacher_sessions platform grants are missing.');
    }
    if (grants.rows[0].app_has_table_update) {
      stop('Post-check failed; kidstech_app still has table-level UPDATE on teacher_sessions.');
    }

    const migrationRecorded = await client.query(
      'SELECT 1 FROM public.schema_migrations WHERE filename = $1',
      [migrationName]
    );
    if (migrationRecorded.rowCount !== 1) stop('Post-check failed; M0011 ledger entry is missing.');

    await client.query('COMMIT');
    transactionOpen = false;
    console.log('PASS M0011 migration and ledger entry committed atomically.');
    console.log('PASS ' + expectedPolicies.length + ' scoped policies, ' +
      expectedFunctions.length + ' helper functions, and ' +
      expectedTriggers.length + ' triggers verified.');
    console.log('PASS narrow kidstech_platform teacher_sessions grants verified.');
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
  console.error('M0011 APPLICATION STOPPED: ' + (error && error.message ? error.message : String(error)));
  process.exitCode = 1;
});
