$ErrorActionPreference = 'Stop'

Write-Host "===== KIDSTECH TEST MIGRATION RECONCILIATION (READ ONLY) =====" -ForegroundColor Cyan

$backendRoot = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $backendRoot '.env'
if (!(Test-Path -LiteralPath $envFile -PathType Leaf)) {
    throw 'Missing backend .env file. Reconciliation stopped.'
}

$null = Get-Command node.exe -ErrorAction Stop
Push-Location $backendRoot
try {
    $script = @'
const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const { Client } = require('pg');

const env = dotenv.parse(fs.readFileSync('.env'));
const target = { host: '127.0.0.1', port: 5433, database: 'kidstech_v2_test' };
const vars = ['TEST_DATABASE_URL', 'TEST_APP_DATABASE_URL', 'TEST_PLATFORM_DATABASE_URL'];
const expectedTables = [
  'roles','user_profiles','school_memberships','auth_sessions','academic_years','school_invitations',
  'permissions','role_permissions','user_permission_overrides','student_enrolments','teacher_assignments',
  'learning_materials','assignments','assignment_submissions','assignment_grades','question_banks',
  'questions','question_options','examinations','exam_questions','exam_attempts','student_answers',
  'result_records','report_cards','report_card_subjects','conversations','conversation_participants',
  'messages','notifications','audit_logs','file_assets','school_settings','platform_settings','class_courses'
];
const keyColumns = {
  users: ['full_name','is_active','school_id','role'],
  courses: ['code','status'],
  subjects: ['code','status','course_id'],
  classes: ['academic_year_id','school_id'],
  teacher_assignments: ['id','school_id','teacher_id','role_type','class_id','subject_id','course_id'],
  class_courses: ['school_id','class_id','course_id','status'],
  school_memberships: ['user_id','school_id','role_id','status'],
  auth_sessions: ['user_id','membership_id','refresh_token_hash','expires_at','revoked_at'],
  user_permission_overrides: ['user_id','school_id','permission_id','effect'],
};
const expectedFunctions = [
  'platform_assign_teacher','find_teacher_session','platform_list_teachers',
  'prevent_published_question_mutation','prevent_assignment_maximum_reduction',
  'prevent_published_exam_reset','prevent_published_exam_question_mutation',
  'enforce_assignment_grade_maximum','enforce_awarded_exam_marks_maximum',
  'validate_student_answer_options','enforce_class_subject_course',
  'current_user_id','current_school_id','current_role_key','has_current_permission',
  'is_member_of','resolve_auth_session','find_school_user_session',
  'is_current_conversation_participant','is_current_conversation_creator','is_active_school_participant',
  'guard_conversation_participant_state','prevent_session_unrevocation'
];
const expectedTriggers = [
  'questions_published_immutable_trg','question_options_published_immutable_trg',
  'assignment_maximum_reduction_trg','examinations_no_reset_to_draft_trg',
  'exam_questions_published_immutable_trg','assignment_grade_maximum_trg',
  'student_answer_marks_maximum_trg','student_answer_options_snapshot_trg',
  'learning_materials_class_subject_course_trg','assignments_class_subject_course_trg',
  'examinations_class_subject_course_trg','user_access_permissions_sync_v2',
  'conversation_participant_state_guard','auth_sessions_no_unrevoke',
  'school_user_sessions_no_unrevoke','teacher_sessions_no_unrevoke',
  'platform_admin_sessions_no_unrevoke'
];
const expectedPolicies = [
  'classes_scoped_select','classes_school_admin_insert','classes_school_admin_update','classes_school_admin_delete',
  'student_enrolments_scoped_select','student_enrolments_school_admin_insert','student_enrolments_school_admin_update',
  'class_courses_scoped_select','class_courses_school_admin_insert','class_courses_school_admin_update',
  'class_courses_school_admin_delete','teacher_assignments_scoped_select',
  'teacher_assignments_school_admin_insert','teacher_assignments_school_admin_delete',
  'conversations_participant_select','conversations_participant_insert','conversations_participant_touch',
  'conversation_participants_member_select','conversation_participants_creator_insert',
  'conversation_participants_own_state_update','messages_participant_select','messages_participant_insert'
];

function section(s) { console.log('\n===== ' + s + ' ====='); }
function assertTarget(name, value) {
  if (!value) throw new Error(name + ' is missing.');
  const u = new URL(value);
  if (!['postgres:','postgresql:'].includes(u.protocol) || u.hostname !== target.host ||
      Number(u.port || 5432) !== target.port || u.pathname !== '/' + target.database) {
    throw new Error(name + ' is not the approved isolated test database. No connection opened.');
  }
}
function printMissing(label, expected, actual) {
  const set = new Set(actual);
  const missing = expected.filter(x => !set.has(x));
  console.log(label + ': expected=' + expected.length + ', found=' + (expected.length - missing.length) +
    ', missing=' + missing.length);
  for (const name of missing) console.log('MISSING ' + name);
}
async function main() {
  for (const name of vars) assertTarget(name, env[name]);
  const client = new Client({ connectionString: env.TEST_DATABASE_URL, connectionTimeoutMillis: 5000,
    query_timeout: 15000, statement_timeout: 15000, application_name: 'kidstech_read_only_reconciliation' });
  await client.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const identity = await client.query(
      'SELECT current_database() db, current_user role, r.rolsuper superuser, r.rolbypassrls bypassrls ' +
      'FROM pg_roles r WHERE r.rolname=current_user');
    if (identity.rows[0]?.db !== target.database ||
        !(identity.rows[0].superuser || identity.rows[0].bypassrls)) {
      throw new Error('TEST_DATABASE_URL identity is not a privileged connection to the approved test database.');
    }
    console.log('Target verified: ' + identity.rows[0].db + ' / ' + identity.rows[0].role);

    section('FOUNDATIONAL OBJECTS (M0001-M0009)');
    const basics = await client.query(
      "SELECT 'schema' kind, schema_name name FROM information_schema.schemata WHERE schema_name='app' " +
      "UNION ALL SELECT 'extension', extname FROM pg_extension WHERE extname IN ('pgcrypto','citext') " +
      "UNION ALL SELECT 'role', rolname FROM pg_roles WHERE rolname IN ('app_api','app_internal','kidstech_app','kidstech_platform') ORDER BY kind,name");
    for (const row of basics.rows) console.log(row.kind.toUpperCase() + ' ' + row.name);

    const tables = await client.query(
      "SELECT c.relname name, c.relrowsecurity rls, c.relforcerowsecurity forced " +
      "FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace " +
      "WHERE n.nspname='public' AND c.relkind IN ('r','p') ORDER BY c.relname");
    printMissing('Expected M0002-M0009 tables', expectedTables, tables.rows.map(r => r.name));
    for (const row of tables.rows.filter(r => expectedTables.includes(r.name))) {
      console.log('TABLE ' + row.name + ' RLS=' + row.rls + ' FORCE=' + row.forced);
    }

    section('KEY COLUMN PRESENCE');
    const columnRows = await client.query(
      "SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' " +
      "AND table_name = ANY($1::text[]) ORDER BY table_name,ordinal_position", [Object.keys(keyColumns)]);
    const columnSet = new Set(columnRows.rows.map(r => r.table_name + '.' + r.column_name));
    for (const [table, cols] of Object.entries(keyColumns)) {
      for (const col of cols) console.log((columnSet.has(table + '.' + col) ? 'PRESENT ' : 'MISSING ') + table + '.' + col);
    }

    section('M0005-M0009 INDEX AND CONSTRAINT HEALTH');
    const indexes = await client.query(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY indexname");
    const indexNames = indexes.rows.map(r => r.indexname);
    const expectedIndexes = [
      'roles_platform_key_unique','roles_school_key_unique','school_memberships_unassigned_role_unique',
      'school_memberships_id_user_unique','school_memberships_user_school_unique',
      'academic_years_one_current_per_school','school_invitations_pending_school_unique',
      'school_invitations_pending_global_unique','user_permission_overrides_school_unique',
      'user_permission_overrides_global_unique','courses_global_code_unique','subjects_course_code_unique',
      'users_id_school_unique','courses_id_school_unique','subjects_id_school_unique',
      'classes_id_school_unique','student_enrolments_one_active_class_per_student','teacher_assignments_id_school_unique',
      'teacher_assignments_role_target_unique','class_courses_school_class_course_unique'
    ];
    printMissing('Expected named indexes', expectedIndexes, indexNames);
    const invalidIndexes = await client.query(
      "SELECT i.relname FROM pg_index x JOIN pg_class i ON i.oid=x.indexrelid " +
      "JOIN pg_namespace n ON n.oid=i.relnamespace WHERE n.nspname='public' AND NOT x.indisvalid ORDER BY i.relname");
    console.log('Invalid public indexes: ' + invalidIndexes.rowCount);
    for (const r of invalidIndexes.rows) console.log('INVALID INDEX ' + r.relname);

    const constraints = await client.query(
      "SELECT conrelid::regclass::text table_name, conname, contype, convalidated " +
      "FROM pg_constraint WHERE connamespace='public'::regnamespace ORDER BY 1,2");
    for (const r of constraints.rows.filter(x => /academic_year_school|teacher_assignments_|class_courses_|_subject_fk|_file_asset_school_fk|role_v2_check|status_check/.test(x.conname))) {
      console.log('CONSTRAINT ' + r.table_name + '.' + r.conname + ' type=' + r.contype + ' validated=' + r.convalidated);
    }

    section('M0007-M0011 FUNCTIONS AND TRIGGERS');
    const funcs = await client.query(
      "SELECT p.proname name, n.nspname schema_name FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace " +
      "WHERE n.nspname IN ('public','app') ORDER BY 2,1");
    const allFunctionNames = funcs.rows.map(r => r.name);
    printMissing('Expected named migration functions (overload-aware review still required)', expectedFunctions, allFunctionNames);
    const triggers = await client.query(
      "SELECT t.tgname name, c.relname table_name FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid " +
      "JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal ORDER BY 1");
    printMissing('Expected named migration triggers', expectedTriggers, triggers.rows.map(r => r.name));
    for (const r of triggers.rows) console.log('TRIGGER ' + r.name + ' ON ' + r.table_name);

    section('M0010-M0011 RLS AND POLICY STATE');
    const rlsTables = new Set(tables.rows.filter(r => r.rls && r.forced).map(r => r.name));
    const m0011TenantTables = [
      'classes','student_enrolments','class_courses','teacher_assignments','school_memberships',
      'learning_materials','assignments','assignment_submissions','assignment_grades','question_banks',
      'questions','question_options','examinations','exam_questions','exam_attempts','student_answers',
      'result_records','report_cards','report_card_subjects','conversations','conversation_participants',
      'messages','notifications','file_assets','audit_logs'
    ];
    printMissing('M0011 tenant tables with ENABLE + FORCE RLS', m0011TenantTables, [...rlsTables]);
    const policies = await client.query(
      "SELECT tablename,policyname,cmd,roles::text roles FROM pg_policies WHERE schemaname='public' ORDER BY tablename,policyname");
    const policyNames = policies.rows.map(r => r.policyname);
    printMissing('Expected M0011 named policies', expectedPolicies, policyNames);
    for (const r of policies.rows.filter(r => ['class_courses','classes','student_enrolments','teacher_assignments','conversations','conversation_participants','messages','school_memberships'].includes(r.tablename))) {
      console.log('POLICY ' + r.tablename + '.' + r.policyname + ' cmd=' + r.cmd + ' roles=' + r.roles);
    }

    section('M0010/M0011 ROLE PRIVILEGES');
    const grants = await client.query(
      "SELECT table_name, privilege_type, grantee FROM information_schema.role_table_grants " +
      "WHERE table_schema='public' AND grantee IN ('kidstech_app','kidstech_platform','app_internal','app_api') " +
      "AND table_name IN ('platform_admins','platform_admin_sessions','teacher_sessions','teacher_invitations', " +
      "'school_admin_identity_registry','school_memberships','class_courses','teacher_assignments','conversations','messages') " +
      "ORDER BY table_name,grantee,privilege_type");
    for (const r of grants.rows) console.log('TABLE GRANT ' + r.grantee + ' ' + r.privilege_type + ' ON ' + r.table_name);

    const fnGrants = await client.query(
      "SELECT p.oid::regprocedure::text signature, r.rolname grantee, " +
      "has_function_privilege(r.rolname,p.oid,'EXECUTE') can_execute " +
      "FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace " +
      "CROSS JOIN pg_roles r WHERE n.nspname='public' AND p.proname IN " +
      "('find_school_user_session','find_staff_login_account','find_school_admin_login_account') " +
      "AND r.rolname IN ('kidstech_app','kidstech_platform') ORDER BY 1,2");
    for (const r of fnGrants.rows) console.log('FUNCTION GRANT ' + r.grantee + ' EXECUTE=' + r.can_execute + ' ON ' + r.signature);

    section('SEED DATA COUNTS (NO IDENTIFIERS)');
    for (const table of ['roles','permissions','role_permissions','user_permission_overrides','school_memberships','auth_sessions']) {
      const exists = await client.query('SELECT to_regclass($1) IS NOT NULL AS ok', ['public.' + table]);
      if (exists.rows[0].ok) {
        const count = await client.query('SELECT count(*)::bigint AS n FROM public.' + '"' + table + '"');
        console.log(table + ': ' + count.rows[0].n + ' rows');
      } else console.log(table + ': TABLE MISSING');
    }

    section('MIGRATION LEDGER');
    const ledger = await client.query(
      "SELECT filename FROM public.schema_migrations WHERE filename = ANY($1::text[]) ORDER BY filename",
      [['20261228_v2_m0001_extensions_and_schemas.sql','20261228_v2_m0002_identity.sql',
        '20261228_v2_m0003_schools.sql','20261228_v2_m0004_permissions.sql',
        '20261228_v2_m0005_catalogue.sql','20261228_v2_m0006_academic_delivery.sql',
        '20261228_v2_m0007_learning_and_cbt.sql','20261228_v2_m0008_results_comms_ops.sql',
        '20261228_v2_m0009_constraints.sql','20261231_student_workspace_default_permissions.sql',
        '20261231_v2_m0010_rls.sql','20261231_v2_m0011_security_fixes.sql',
        '20261231_v2_m0012_legacy_school_session_lookup.sql']]);
    for (const r of ledger.rows) console.log('RECORDED ' + r.filename);
    console.log('Recorded from these 13 migrations: ' + ledger.rowCount + '/13');
    console.log('READ ONLY: transaction will be rolled back; no data or schema changes performed.');
  } finally {
    try { await client.query('ROLLBACK'); } catch {}
    await client.end();
  }
}
main().catch(e => { console.error('\nRECONCILIATION STOPPED: ' + e.message); process.exitCode = 1; });
'@

    $scriptPath = Join-Path $backendRoot ('.kidstech-reconcile-' + [Guid]::NewGuid().ToString('N') + '.cjs')
    try {
        $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
        [System.IO.File]::WriteAllText($scriptPath, $script, $utf8NoBom)
        & node.exe $scriptPath
        if ($LASTEXITCODE -ne 0) {
            throw 'Migration reconciliation did not complete successfully.'
        }
    }
    finally {
        if (Test-Path -LiteralPath $scriptPath) {
            Remove-Item -LiteralPath $scriptPath -Force
        }
    }
}
finally {
    Pop-Location
}
