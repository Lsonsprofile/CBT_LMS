import 'dotenv/config'
import pg from 'pg'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const connectionString = process.env.MIGRATION_DATABASE_URL
const expectedDatabase = process.env.MIGRATION_TARGET_DATABASE
const approval = process.env.MIGRATION_APPROVAL

if (!connectionString) {
  throw new Error('MIGRATION_DATABASE_URL is required. DATABASE_URL is never accepted for schema installation.')
}
if (!expectedDatabase || !/^[a-zA-Z0-9_]+$/.test(expectedDatabase)) {
  throw new Error('MIGRATION_TARGET_DATABASE must explicitly name the intended database.')
}
if (approval !== `INSTALL_BASELINE:${expectedDatabase}`) {
  throw new Error(`Installation blocked. Set MIGRATION_APPROVAL=INSTALL_BASELINE:${expectedDatabase} only after verifying the target.`)
}

const targetUrl = new URL(connectionString)
if (!['postgres:', 'postgresql:'].includes(targetUrl.protocol) ||
    decodeURIComponent(targetUrl.pathname.slice(1)) !== expectedDatabase) {
  throw new Error('MIGRATION_DATABASE_URL does not match MIGRATION_TARGET_DATABASE.')
}

const schemaPath = fileURLToPath(new URL('../../kidstech-global-schema.sql', import.meta.url))
const sql = await readFile(schemaPath, 'utf8')

// The checked-in 66-table baseline is not the v2 schema used by the current
// backend. It lacks required app.* session-resolution functions and must never
// be installed into a database intended to run this application. Fail before
// opening any database connection until a reviewed v2 baseline replaces it.
const requiredV2Functions = [
  'app.resolve_auth_session',
  'app.auth_session_exists',
  'app.resolve_legacy_school_user_session',
]
const missingV2Functions = requiredV2Functions.filter((name) =>
  !new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:"app"\\.)?"?${name.split('.')[1]}\\b`, 'i').test(sql),
)
if (missingV2Functions.length > 0) {
  throw new Error(
    [
      'Schema installation blocked: kidstech-global-schema.sql is the incompatible 66-table baseline, not the current KidsTech v2 schema.',
      `Missing required v2 functions: ${missingV2Functions.join(', ')}.`,
      'No database connection was opened and no database was changed.',
      'Do not bypass this guard or install the generated current_schema.sql snapshot; it omits ownership and GRANT/REVOKE statements.',
      'A reviewed v2 baseline and migration/upgrade path must be prepared before installation can proceed.',
    ].join(' '),
  )
}
const checksum = createHash('sha256').update(sql, 'utf8').digest('hex')
const pool = new pg.Pool({
  connectionString,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: true } : undefined,
  connectionTimeoutMillis: 10000,
  application_name: 'kidstech_authoritative_schema_installer',
})

try {
  const identity = await pool.query(`
    SELECT current_database() AS database_name,
           current_user AS role_name,
           role.rolsuper AS is_superuser
      FROM pg_catalog.pg_roles AS role
     WHERE role.rolname = current_user
  `)
  const current = identity.rows[0]
  if (!current || current.database_name !== expectedDatabase) {
    throw new Error('Connected database identity does not match the explicit target.')
  }
  if (!current.is_superuser) {
    throw new Error('The authoritative schema installer requires a PostgreSQL superuser because it creates roles and security-definer ownership.')
  }

  const existing = await pool.query(`
    SELECT count(*)::integer AS relation_count
      FROM pg_catalog.pg_class AS c
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
       AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
  `)
  if (existing.rows[0].relation_count !== 0) {
    throw new Error(`Refusing to install over a non-empty database (${existing.rows[0].relation_count} existing relations). Use a newly created empty database.`)
  }

  console.log(`Verified empty target database: ${current.database_name}`)
  console.log(`Installing authoritative SQL; SHA-256: ${checksum}`)
  const startedAt = Date.now()
  await pool.query(sql)

  const ledgerClient = await pool.connect()
  try {
    await ledgerClient.query('BEGIN')
    await ledgerClient.query(`
      INSERT INTO public.schema_migrations
        (version, description, checksum, applied_by, execution_time_ms)
      VALUES ($1, $2, $3, current_user, $4)
    `, ['baseline-66-v2', 'Authoritative KidsTech Global 66-table schema baseline', checksum, Date.now() - startedAt])
    await ledgerClient.query('COMMIT')
  } catch (error) {
    await ledgerClient.query('ROLLBACK')
    throw error
  } finally {
    ledgerClient.release()
  }

  const verify = await pool.query(`
    SELECT
      (SELECT count(*)::integer FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS public_tables,
      (SELECT count(*)::integer FROM pg_catalog.pg_policies
        WHERE schemaname = 'public') AS rls_policies,
      (SELECT count(*)::integer FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
          AND c.relrowsecurity AND c.relforcerowsecurity) AS forced_rls_tables,
      (SELECT count(*)::integer FROM public.schema_migrations
        WHERE version = 'baseline-66-v2' AND checksum = $1) AS baseline_ledger_rows
  `, [checksum])

  const result = verify.rows[0]
  console.log('Baseline installation completed.')
  console.log(JSON.stringify(result, null, 2))
  if (result.public_tables !== 66 || result.forced_rls_tables !== 66 || result.rls_policies !== 153 || result.baseline_ledger_rows !== 1) {
    throw new Error('Post-install verification failed. Do not use this database until the discrepancy is investigated.')
  }
} finally {
  await pool.end()
}
