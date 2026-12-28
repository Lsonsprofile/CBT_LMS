$ErrorActionPreference = 'Stop'

Write-Host "===== M0011 SECURITY MIGRATION PREFLIGHT (READ ONLY) =====" -ForegroundColor Cyan

$backendRoot = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $backendRoot '.env'
if (!(Test-Path -LiteralPath $envFile -PathType Leaf)) {
    throw 'Missing backend .env file. Preflight stopped.'
}

$null = Get-Command node.exe -ErrorAction Stop
Push-Location $backendRoot
try {
    $script = @'
const fs = require('node:fs');
const dotenv = require('dotenv');
const { Client } = require('pg');
const env = dotenv.parse(fs.readFileSync('.env'));
const expected = { host: '127.0.0.1', port: 5433, database: 'kidstech_v2_test' };

function section(s) { console.log('\n===== ' + s + ' ====='); }
function check(label, ok, detail = '') {
  console.log((ok ? 'PASS ' : 'CHECK ') + label + (detail ? ' — ' + detail : ''));
}
function assertTarget(value) {
  if (!value) throw new Error('TEST_DATABASE_URL is missing from backend .env.');
  const u = new URL(value);
  if (!['postgres:','postgresql:'].includes(u.protocol) || u.hostname !== expected.host ||
      Number(u.port || 5432) !== expected.port || u.pathname !== '/' + expected.database) {
    throw new Error('TEST_DATABASE_URL is not the approved isolated test database. No connection opened.');
  }
}
async function main() {
  assertTarget(env.TEST_DATABASE_URL);
  const client = new Client({
    connectionString: env.TEST_DATABASE_URL,
    connectionTimeoutMillis: 5000,
    query_timeout: 15000,
    statement_timeout: 15000,
    application_name: 'kidstech_m0011_read_only_preflight'
  });
  await client.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const identity = await client.query(
      "SELECT current_database() AS db, current_user AS role, r.rolsuper AS superuser, r.rolbypassrls AS bypassrls " +
      "FROM pg_roles r WHERE r.rolname = current_user"
    );
    const who = identity.rows[0];
    if (!who || who.db !== expected.database || !(who.superuser || who.bypassrls)) {
      throw new Error('Connected identity is not a privileged connection to the approved test database.');
    }
    console.log('Target verified: ' + who.db + ' / ' + who.role);

    section('MIGRATION LEDGER');
    const ledger = await client.query(
      "SELECT filename FROM public.schema_migrations WHERE filename = ANY($1::text[]) ORDER BY filename",
      [[
        '20261231_v2_m0010_rls.sql',
        '20261231_v2_m0011_security_fixes.sql',
        '20261231_v2_m0012_legacy_school_session_lookup.sql'
      ]]
    );
    for (const row of ledger.rows) console.log('RECORDED ' + row.filename);
    const m10 = ledger.rows.some(r => r.filename === '20261231_v2_m0010_rls.sql');
    const m11 = ledger.rows.some(r => r.filename === '20261231_v2_m0011_security_fixes.sql');
    check('M0010 recorded', m10);
    check('M0011 not yet recorded', !m11, m11 ? 'already recorded — do not rerun' : 'expected pending state');

    section('REQUIRED ROLES');
    const roles = await client.query(
      "SELECT rolname, rolcanlogin, rolsuper, rolbypassrls FROM pg_roles " +
      "WHERE rolname = ANY($1::text[]) ORDER BY rolname",
      [['app_internal','app_api','kidstech_app','kidstech_platform']]
    );
    const roleExpected = {
      app_internal: [false,false,true],
      app_api: [false,false,false],
      kidstech_app: [true,false,false],
      kidstech_platform: [true,false,false]
    };
    const foundRoles = new Map(roles.rows.map(r => [r.rolname,r]));
    for (const [name, attrs] of Object.entries(roleExpected)) {
      const r = foundRoles.get(name);
      const ok = !!r && r.rolcanlogin === attrs[0] && r.rolsuper === attrs[1] && r.rolbypassrls === attrs[2];
      check('role ' + name, ok, r ? 'LOGIN=' + r.rolcanlogin + ' SUPERUSER=' + r.rolsuper + ' BYPASSRLS=' + r.rolbypassrls :
        'missing');
    }

    section('M0011 REQUIRED FUNCTIONS');
    const signatures = [
      'app.current_user_id()',
      'app.current_school_id()',
      'app.current_role_key()',
      'app.has_current_permission(text)',
      'app.is_member_of(uuid)',
      'app.has_platform_school_permission(uuid,text)',
      'app.accept_teacher_invitation(uuid,character,text,text,text)',
      'app.assign_teacher(uuid,uuid,uuid,boolean)'
    ];
    const fn = await client.query(
      "SELECT x.signature, to_regprocedure(x.signature) IS NOT NULL AS present " +
      "FROM unnest($1::text[]) AS x(signature) ORDER BY x.signature",
      [signatures]
    );
    for (const r of fn.rows) check(r.signature, r.present);

    section('M0011 REQUIRED TABLES');
    const tableNames = [
      'academic_years','classes','student_enrolments','class_courses','teacher_assignments',
      'learning_materials','assignments','assignment_submissions','assignment_grades',
      'question_banks','questions','question_options','examinations','exam_questions',
      'exam_attempts','student_answers','result_records','report_cards','report_card_subjects',
      'conversations','conversation_participants','messages','notifications','file_assets',
      'school_settings','teacher_invitations','platform_admins','platform_admin_sessions',
      'teacher_sessions','school_user_sessions','auth_sessions','users','school_memberships',
      'roles','schools','audit_logs','user_permission_overrides','permissions','timetable_entries'
    ];
    const tables = await client.query(
      "SELECT x.name, to_regclass('public.' || quote_ident(x.name)) IS NOT NULL AS present " +
      "FROM unnest($1::text[]) AS x(name) ORDER BY x.name",
      [tableNames]
    );
    for (const r of tables.rows) check('public.' + r.name, r.present);

    section('CRITICAL COLUMN PRESENCE');
    const requiredColumns = {
      classes: ['id','school_id','name'],
      student_enrolments: ['school_id','class_id','student_id','status','enrolled_at'],
      class_courses: ['school_id','class_id','course_id','status','assigned_at'],
      teacher_assignments: ['id','school_id','teacher_id','role_type','class_id','subject_id','course_id','assigned_at','created_at'],
      conversations: ['id','school_id','conversation_type','title','created_by_type','created_by_id','updated_at'],
      conversation_participants: ['conversation_id','school_id','participant_type','participant_id','school_user_id','platform_admin_id','joined_at','last_read_at','archived_at','starred_at'],
      messages: ['conversation_id','school_id','sender_type','sender_id','body'],
      teacher_invitations: ['id','email','first_name','last_name','token_hash','expires_at','accepted_at','revoked_at','created_at','created_by'],
      platform_admins: ['id','username','email','password_hash','google_sub','status','is_super_admin','created_at','updated_at'],
      platform_admin_sessions: ['id','platform_admin_id','token_hash','expires_at','revoked_at','last_used_at'],
      teacher_sessions: ['id','teacher_id','token_hash','expires_at','revoked_at','last_used_at'],
      auth_sessions: ['user_id','membership_id','revoked_at','expires_at','last_used_at'],
      users: ['id','school_id','role','status','first_name','middle_name','last_name','username','email','updated_at'],
      school_memberships: ['id','user_id','school_id','role_id','status'],
      roles: ['id','key','school_id'],
      schools: ['id','status'],
      audit_logs: ['school_id','actor_user_id','actor_type','action','resource_type','resource_id','before_data','after_data']
    };
    const colRows = await client.query(
      "SELECT table_name, column_name FROM information_schema.columns " +
      "WHERE table_schema='public' AND table_name = ANY($1::text[])",
      [Object.keys(requiredColumns)]
    );
    const colSet = new Set(colRows.rows.map(r => r.table_name + '.' + r.column_name));
    let missingColumnCount = 0;
    for (const [table, cols] of Object.entries(requiredColumns)) {
      for (const col of cols) {
        const key = table + '.' + col;
        if (!colSet.has(key)) missingColumnCount++;
        check(key, colSet.has(key));
      }
    }
    console.log('Missing critical columns: ' + missingColumnCount);

    section('CURRENT TENANT RLS STATE');
    const tenantTables = [
      'academic_years','classes','student_enrolments','class_courses','teacher_assignments',
      'learning_materials','assignments','assignment_submissions','assignment_grades',
      'question_banks','questions','question_options','examinations','exam_questions',
      'exam_attempts','student_answers','result_records','report_cards','report_card_subjects',
      'conversations','conversation_participants','messages','notifications','file_assets','school_settings'
    ];
    const rls = await client.query(
      "SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity " +
      "FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace " +
      "WHERE n.nspname='public' AND c.relname = ANY($1::text[]) ORDER BY c.relname",
      [tenantTables]
    );
    const rlsMap = new Map(rls.rows.map(r => [r.relname,r]));
    for (const name of tenantTables) {
      const r = rlsMap.get(name);
      check(name + ' ENABLE + FORCE RLS', !!r && r.relrowsecurity && r.relforcerowsecurity,
        r ? 'enabled=' + r.relrowsecurity + ' forced=' + r.relforcerowsecurity : 'table missing');
    }

    section('POLICIES THAT M0011 WILL REPLACE');
    const policies = await client.query(
      "SELECT tablename, policyname, cmd FROM pg_policies WHERE schemaname='public' " +
      "AND policyname IN ('p_tenant','p_admin_all','p_platform_school_access') " +
      "ORDER BY tablename,policyname"
    );
    for (const r of policies.rows) console.log('EXISTING ' + r.tablename + '.' + r.policyname + ' (' + r.cmd + ')');
    console.log('Existing broad/legacy policy rows: ' + policies.rowCount);

    section('M0011 OBJECTS ALREADY PRESENT');
    const expectedPolicies = [
      'classes_scoped_select','classes_school_admin_insert','classes_school_admin_update','classes_school_admin_delete',
      'student_enrolments_scoped_select','student_enrolments_school_admin_insert','student_enrolments_school_admin_update',
      'class_courses_scoped_select','class_courses_school_admin_insert','class_courses_school_admin_update',
      'class_courses_school_admin_delete','teacher_assignments_scoped_select','teacher_assignments_school_admin_insert',
      'teacher_assignments_school_admin_delete','conversations_participant_select','conversations_participant_insert',
      'conversations_participant_touch','conversation_participants_member_select',
      'conversation_participants_creator_insert','conversation_participants_own_state_update',
      'messages_participant_select','messages_participant_insert'
    ];
    const presentPolicies = await client.query(
      "SELECT policyname FROM pg_policies WHERE schemaname='public' AND policyname = ANY($1::text[])",
      [expectedPolicies]
    );
    const presentPolicyNames = new Set(presentPolicies.rows.map(r => r.policyname));
    for (const name of expectedPolicies) check('policy ' + name + ' currently absent', !presentPolicyNames.has(name));
    const expectedFns = [
      'app.is_current_conversation_participant(uuid,uuid)',
      'app.is_current_conversation_creator(uuid,uuid)',
      'app.is_active_school_participant(uuid,uuid,text)',
      'app.guard_conversation_participant_state()',
      'app.prevent_session_unrevocation()'
    ];
    for (const signature of expectedFns) {
      const result = await client.query('SELECT to_regprocedure($1) IS NOT NULL AS present', [signature]);
      check('function ' + signature + ' currently absent', !result.rows[0].present);
    }
    const expectedTriggers = [
      'conversation_participant_state_guard','auth_sessions_no_unrevoke',
      'school_user_sessions_no_unrevoke','teacher_sessions_no_unrevoke',
      'platform_admin_sessions_no_unrevoke'
    ];
    const triggerRows = await client.query(
      "SELECT t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid " +
      "JOIN pg_namespace n ON n.oid=c.relnamespace " +
      "WHERE n.nspname='public' AND NOT t.tgisinternal AND t.tgname = ANY($1::text[])",
      [expectedTriggers]
    );
    const triggerNames = new Set(triggerRows.rows.map(r => r.tgname));
    for (const name of expectedTriggers) check('trigger ' + name + ' currently absent', !triggerNames.has(name));

    console.log('\nPREFLIGHT COMPLETE. All statements were SELECTs inside a READ ONLY transaction.');
    console.log('This report does not prove the migration will succeed; review every CHECK and the migration source before applying it.');
  } finally {
    try { await client.query('ROLLBACK'); } catch {}
    await client.end();
  }
}
main().catch(e => { console.error('\nM0011 PREFLIGHT STOPPED: ' + e.message); process.exitCode = 1; });
'@

    $scriptPath = Join-Path $backendRoot ('.kidstech-m0011-preflight-' + [Guid]::NewGuid().ToString('N') + '.cjs')
    try {
        $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
        [System.IO.File]::WriteAllText($scriptPath, $script, $utf8NoBom)
        & node.exe $scriptPath
        if ($LASTEXITCODE -ne 0) {
            throw 'M0011 preflight did not complete successfully.'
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
