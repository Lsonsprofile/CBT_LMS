import pg from 'pg'
import 'dotenv/config'

const { Pool } = pg

const appUrl = process.env.DATABASE_URL
const platformUrl = process.env.PLATFORM_DATABASE_URL
const expectedDatabase = 'kidstech_global_1'

if (!appUrl) {
  console.error('DATABASE_URL is required. No database changes were made.')
  process.exit(1)
}

try {
  const configuredPath = new URL(appUrl).pathname
  const configuredDatabase = configuredPath.startsWith('/') ? configuredPath.slice(1) : configuredPath
  if (configuredDatabase !== expectedDatabase) {
    console.error(`SAFETY STOP: DATABASE_URL must target ${expectedDatabase}; configured target is ${configuredDatabase || '(unknown)'}. No connection was opened.`)
    process.exit(1)
  }
} catch {
  console.error('SAFETY STOP: DATABASE_URL is not a valid URL. No connection was opened.')
  process.exit(1)
}

const pool = new Pool({
  connectionString: appUrl,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: true } : undefined,
  connectionTimeoutMillis: 5000,
  max: 1,
})

const platformPool = platformUrl
  ? new Pool({
      connectionString: platformUrl,
      ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: true } : undefined,
      connectionTimeoutMillis: 5000,
      max: 1,
    })
  : null

const requiredTables = [
  'users',
  'roles',
  'schools',
  'school_memberships',
  'user_profiles',
  'user_access_permissions',
  'platform_admins',
]

const expectedColumns: Record<string, string[]> = {
  users: ['school_id', 'first_name', 'middle_name', 'last_name', 'username', 'password_hash', 'profile_data', 'role', 'status', 'password_changed_at'],
  school_memberships: ['user_id', 'school_id', 'role_id', 'status'],
  user_access_permissions: ['user_id', 'role', 'permissions', 'granted_by'],
  user_profiles: ['user_id', 'phone'],
}

function section(title: string): void {
  console.log(`\n=== ${title} ===`)
}

function printRows(rows: Array<Record<string, unknown>>): void {
  if (rows.length === 0) {
    console.log('(no rows)')
    return
  }
  for (const row of rows) console.log(JSON.stringify(row))
}

async function diagnose(label: string, db: pg.Pool): Promise<void> {
  section(`${label}: CONNECTION`)
  const identity = await db.query(
    `SELECT current_database() AS database,
            current_user AS connected_role,
            current_setting('server_version') AS server_version,
            current_setting('transaction_read_only') AS transaction_read_only,
            (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser,
            (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypasses_rls`,
  )
  printRows(identity.rows)

  const actualDatabase = identity.rows[0]?.database
  if (label === 'APPLICATION DATABASE' && actualDatabase !== expectedDatabase) {
    throw new Error(`SAFETY STOP: connected to ${String(actualDatabase)} instead of ${expectedDatabase}; no schema inspection was performed.`)
  }

  section(`${label}: TABLES AND COLUMNS`)
  const columns = await db.query(
    `SELECT table_name, column_name, data_type, is_nullable, column_default
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = ANY($1::text[])
      ORDER BY table_name, ordinal_position`,
    [requiredTables],
  )
  printRows(columns.rows)

  const present = new Map<string, Set<string>>()
  for (const row of columns.rows as Array<{ table_name: string; column_name: string }>) {
    const set = present.get(row.table_name) ?? new Set<string>()
    set.add(row.column_name)
    present.set(row.table_name, set)
  }

  section(`${label}: REGISTRATION COLUMN CHECK`)
  for (const [table, expected] of Object.entries(expectedColumns)) {
    const actual = present.get(table) ?? new Set<string>()
    const missing = expected.filter((column) => !actual.has(column))
    console.log(JSON.stringify({ table, result: missing.length ? 'MISSING_COLUMNS' : 'OK', missing }))
  }

  section(`${label}: CONSTRAINTS AND FOREIGN KEYS`)
  const constraints = await db.query(
    `SELECT table_name, constraint_name, constraint_type,
            columns, foreign_table, foreign_columns, definition
       FROM (
         SELECT cls.relname AS table_name,
                con.conname AS constraint_name,
                con.contype AS constraint_type,
                ARRAY(
                  SELECT att.attname
                    FROM unnest(con.conkey) WITH ORDINALITY AS key(attnum, ord)
                    JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = key.attnum
                   ORDER BY key.ord
                ) AS columns,
                ref.relname AS foreign_table,
                ARRAY(
                  SELECT att.attname
                    FROM unnest(con.confkey) WITH ORDINALITY AS key(attnum, ord)
                    JOIN pg_attribute att ON att.attrelid = con.confrelid AND att.attnum = key.attnum
                   ORDER BY key.ord
                ) AS foreign_columns,
                pg_get_constraintdef(con.oid) AS definition
           FROM pg_constraint con
           JOIN pg_class cls ON cls.oid = con.conrelid
           JOIN pg_namespace ns ON ns.oid = cls.relnamespace
           LEFT JOIN pg_class ref ON ref.oid = con.confrelid
          WHERE ns.nspname = 'public'
            AND cls.relname = ANY($1::text[])
       ) details
      ORDER BY table_name, constraint_name`,
    [requiredTables],
  )
  printRows(constraints.rows)

  section(`${label}: ROW LEVEL SECURITY`)
  const rls = await db.query(
    `SELECT cls.relname AS table_name,
            cls.relrowsecurity AS rls_enabled,
            cls.relforcerowsecurity AS force_rls,
            has_table_privilege(current_user, cls.oid, 'SELECT') AS can_select,
            has_table_privilege(current_user, cls.oid, 'INSERT') AS can_insert,
            has_table_privilege(current_user, cls.oid, 'UPDATE') AS can_update,
            has_table_privilege(current_user, cls.oid, 'DELETE') AS can_delete
       FROM pg_class cls
       JOIN pg_namespace ns ON ns.oid = cls.relnamespace
      WHERE ns.nspname = 'public'
        AND cls.relname = ANY($1::text[])
        AND cls.relkind IN ('r', 'p')
      ORDER BY cls.relname`,
    [requiredTables],
  )
  printRows(rls.rows)

  section(`${label}: RLS POLICIES`)
  const policies = await db.query(
    `SELECT schemaname, tablename, policyname, permissive, roles,
            cmd, qual, with_check
       FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = ANY($1::text[])
      ORDER BY tablename, policyname`,
    [requiredTables],
  )
  printRows(policies.rows)

  section(`${label}: TRIGGERS`)
  const triggers = await db.query(
    `SELECT cls.relname AS table_name, trg.tgname AS trigger_name,
            pg_get_triggerdef(trg.oid) AS definition
       FROM pg_trigger trg
       JOIN pg_class cls ON cls.oid = trg.tgrelid
       JOIN pg_namespace ns ON ns.oid = cls.relnamespace
      WHERE ns.nspname = 'public'
        AND cls.relname = ANY($1::text[])
        AND NOT trg.tgisinternal
      ORDER BY cls.relname, trg.tgname`,
    [requiredTables],
  )
  printRows(triggers.rows)

  section(`${label}: STUDENT ROLE`)
  const roles = await db.query(
    `SELECT id, key, name, school_id
       FROM public.roles
      WHERE key IN ('student', 'platform_admin')
      ORDER BY key, school_id NULLS FIRST`,
  )
  printRows(roles.rows)

  section(`${label}: REGISTRATION COMPATIBILITY NOTES`)
  const notes: string[] = []
  const users = rls.rows.find((row: { table_name: string }) => row.table_name === 'users') as
    | { rls_enabled: boolean; can_insert: boolean }
    | undefined
  const memberships = rls.rows.find((row: { table_name: string }) => row.table_name === 'school_memberships') as
    | { rls_enabled: boolean; can_insert: boolean }
    | undefined
  if (users?.rls_enabled && !users.can_insert) notes.push('Connected role lacks INSERT privilege on users.')
  if (memberships?.rls_enabled && !memberships.can_insert) notes.push('Connected role lacks INSERT privilege on school_memberships.')
  if (!(present.get('users')?.has('phone_number'))) notes.push('users.phone_number is absent; verify the registration phone mapping.')
  if (!present.get('user_profiles')?.has('phone')) notes.push('user_profiles.phone is absent.')
  if (roles.rows.length === 0) notes.push('No student or platform_admin role rows were found.')
  if (notes.length === 0) notes.push('No basic compatibility issue detected by these metadata checks; policy expressions and runtime behavior still require review.')
  for (const note of notes) console.log(`- ${note}`)
}


async function diagnoseSchoolAdminAssignment(db: pg.Pool): Promise<void> {
  section('SCHOOL ADMIN ASSIGNMENT: DATABASE AND ROLE')
  const identity = await db.query(
    `SELECT current_database() AS database, current_user AS connected_role,
            current_setting('transaction_read_only') AS transaction_read_only,
            has_schema_privilege(current_user, 'public', 'USAGE') AS public_schema_usage,
            has_schema_privilege(current_user, 'app', 'USAGE') AS app_schema_usage`,
  )
  printRows(identity.rows)
  if (identity.rows[0]?.database !== expectedDatabase) {
    throw new Error(`SAFETY STOP: platform connection is not using ${expectedDatabase}.`)
  }

  section('SCHOOL ADMIN ASSIGNMENT: FUNCTION SECURITY')
  const functions = await db.query(
    `SELECT n.nspname AS function_schema, p.proname AS function_name,
            owner.rolname AS function_owner, p.prosecdef AS security_definer,
            p.proconfig AS function_settings,
            has_function_privilege(current_user, p.oid, 'EXECUTE') AS caller_can_execute
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       JOIN pg_roles owner ON owner.oid = p.proowner
      WHERE (n.nspname = 'public' AND p.proname = 'platform_assign_school_admin')
         OR (n.nspname = 'app' AND p.proname IN ('sync_school_admin_membership', 'sync_legacy_user_permissions'))
      ORDER BY n.nspname, p.proname`,
  )
  printRows(functions.rows)

  section('SCHOOL ADMIN ASSIGNMENT: PERMISSION TABLE ACCESS')
  const privileges = await db.query(
    `SELECT current_user AS checked_role, cls.relname AS table_name,
            owner.rolname AS table_owner, cls.relrowsecurity AS rls_enabled,
            has_table_privilege(current_user, cls.oid, 'SELECT') AS table_select,
            has_table_privilege(current_user, cls.oid, 'INSERT') AS table_insert,
            has_table_privilege(current_user, cls.oid, 'UPDATE') AS table_update,
            has_table_privilege('app_internal', cls.oid, 'SELECT') AS internal_select,
            has_table_privilege('app_internal', cls.oid, 'INSERT') AS internal_insert,
            has_table_privilege('app_internal', cls.oid, 'UPDATE') AS internal_update,
            has_table_privilege('app_internal', cls.oid, 'DELETE') AS internal_delete
       FROM pg_class cls
       JOIN pg_namespace ns ON ns.oid = cls.relnamespace
       JOIN pg_roles owner ON owner.oid = cls.relowner
      WHERE ns.nspname = 'public'
        AND cls.relname IN ('user_access_permissions', 'user_permission_overrides', 'users',
                            'school_memberships', 'auth_sessions', 'school_admin_applications')
      ORDER BY cls.relname`,
  )
  printRows(privileges.rows)

  section('SCHOOL ADMIN ASSIGNMENT: COLUMN PRIVILEGES')
  const columns = await db.query(
    `SELECT table_name, column_name,
            has_column_privilege(current_user, format('public.%I', table_name), column_name, 'SELECT') AS can_select,
            has_column_privilege(current_user, format('public.%I', table_name), column_name, 'INSERT') AS can_insert,
            has_column_privilege(current_user, format('public.%I', table_name), column_name, 'UPDATE') AS can_update,
            has_column_privilege('app_internal', format('public.%I', table_name), column_name, 'SELECT') AS internal_select,
            has_column_privilege('app_internal', format('public.%I', table_name), column_name, 'INSERT') AS internal_insert,
            has_column_privilege('app_internal', format('public.%I', table_name), column_name, 'UPDATE') AS internal_update,
            has_column_privilege('app_internal', format('public.%I', table_name), column_name, 'DELETE') AS internal_delete
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name IN ('user_access_permissions', 'user_permission_overrides')
      ORDER BY table_name, ordinal_position`,
  )
  printRows(columns.rows)

  section('SCHOOL ADMIN ASSIGNMENT: PERMISSION TRIGGER')
  const trigger = await db.query(
    `SELECT cls.relname AS table_name, trg.tgname AS trigger_name,
            pg_get_triggerdef(trg.oid) AS trigger_definition,
            fn.proname AS trigger_function, owner.rolname AS function_owner,
            fn.prosecdef AS security_definer, fn.proconfig AS function_settings
       FROM pg_trigger trg
       JOIN pg_class cls ON cls.oid = trg.tgrelid
       JOIN pg_namespace ns ON ns.oid = cls.relnamespace
       JOIN pg_proc fn ON fn.oid = trg.tgfoid
       JOIN pg_roles owner ON owner.oid = fn.proowner
      WHERE ns.nspname = 'public'
        AND cls.relname = 'user_access_permissions'
        AND NOT trg.tgisinternal`,
  )
  printRows(trigger.rows)

  section('SCHOOL ADMIN ASSIGNMENT: PERMISSION OVERRIDE POLICIES')
  const policies = await db.query(
    `SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
       FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename IN ('user_access_permissions', 'user_permission_overrides')
      ORDER BY tablename, policyname`,
  )
  printRows(policies.rows)
}

async function main(): Promise<void> {
  try {
    await diagnose('APPLICATION DATABASE', pool)
    if (platformPool) {
      await diagnoseSchoolAdminAssignment(platformPool)
      section('PLATFORM DATABASE: CONNECTION')
      const platformIdentity = await platformPool.query(
        `SELECT current_database() AS database,
                current_user AS connected_role,
                current_setting('server_version') AS server_version,
                (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser,
                (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypasses_rls,
                to_regclass('public.platform_admins')::text AS platform_admins_table`,
      )
      printRows(platformIdentity.rows)
    } else {
      section('PLATFORM DATABASE')
      console.log('PLATFORM_DATABASE_URL is not configured; platform database checks skipped.')
    }
    console.log('\nRead-only diagnostic completed. No schema, data, permissions, or migration records were changed.')
  } catch (error) {
    console.error('Database diagnostic failed:', error instanceof Error ? error.message : error)
    process.exitCode = 1
  } finally {
    await pool.end()
    await platformPool?.end()
  }
}

await main()
