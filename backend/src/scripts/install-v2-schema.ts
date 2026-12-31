import 'dotenv/config'
import pg from 'pg'
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const connectionString = process.env.MIGRATION_DATABASE_URL
const expectedDatabase = process.env.MIGRATION_TARGET_DATABASE
const approval = process.env.MIGRATION_APPROVAL

if (!connectionString) throw new Error('MIGRATION_DATABASE_URL is required; runtime DATABASE_URL is never accepted.')
if (!expectedDatabase || !/^[a-zA-Z0-9_]+$/.test(expectedDatabase)) {
  throw new Error('MIGRATION_TARGET_DATABASE must explicitly name the intended database.')
}
if (approval !== `INSTALL_V2:${expectedDatabase}`) {
  throw new Error(`Installation blocked. Set MIGRATION_APPROVAL=INSTALL_V2:${expectedDatabase} only after reviewing the target.`)
}

const targetUrl = new URL(connectionString)
if (!['postgres:', 'postgresql:'].includes(targetUrl.protocol) ||
    decodeURIComponent(targetUrl.pathname.slice(1)) !== expectedDatabase) {
  throw new Error('MIGRATION_DATABASE_URL does not match MIGRATION_TARGET_DATABASE.')
}
const isLoopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(targetUrl.hostname)
const client = new pg.Client({
  connectionString,
  ssl: isLoopback ? false : { rejectUnauthorized: true },
  connectionTimeoutMillis: 10000,
  query_timeout: 120000,
  statement_timeout: 120000,
  application_name: 'kidstech_v2_schema_installer',
})

const migrationsDir = fileURLToPath(new URL('../../migrations/', import.meta.url))
const verifyPath = fileURLToPath(new URL('../../scripts/verify_v2.psql', import.meta.url))
const excludedLegacy = new Set([
  '20261229_class_course_relationship.sql',
  '20261229_platform_permission_evaluation.sql',
])
const entries = await readdir(migrationsDir)
const legacyFiles = entries
  .filter((name) => name.endsWith('.sql') && !name.includes('_v2_') && !excludedLegacy.has(name))
  .sort()
const v2Files = entries
  .filter((name) => /^\d{8}_v2_m\d{4}_.+\.sql$/.test(name) && !name.includes('_m0001_'))
  .sort()
const migrationPaths = [
  '20261228_v2_m0001_extensions_and_schemas.sql',
  'manual/20261228_v2_dba_role_bootstrap.sql',
  ...legacyFiles.map((name) => name),
  ...v2Files.map((name) => name),
]
if (!entries.includes('20261228_v2_m0001_extensions_and_schemas.sql') ||
    !entries.includes('20261231_v2_m0021_platform_school_admin_write_permissions.sql') ||
    !entries.includes('20270101_v2_m0022_student_materials_permission.sql') ||
    !entries.includes('20270101_v2_m0023_school_admin_learning_materials.sql') ||
    !entries.includes('20270101_v2_m0024_student_report_card_permission.sql') ||
    !entries.includes('20270101_v2_m0025_term_aware_report_card_schema.sql') ||
    !entries.includes('20270101_v2_m0026_remove_essay_question_type.sql') ||
    !entries.includes('20270101_v2_m0027_report_card_publish_integrity.sql') ||
    !entries.includes('20270101_v2_m0028_teacher_cbt_permissions.sql') ||
    legacyFiles.length === 0 || v2Files.length !== 27) {
  throw new Error('The checked-in V2 migration chain is incomplete or unexpected; no database connection was opened.')
}

const hash = (sql: string) => createHash('sha256').update(sql, 'utf8').digest('hex')

async function main() {
  await client.connect()
  const identity = await client.query(`
    SELECT current_database() AS database_name, current_user AS role_name,
           role.rolsuper AS is_superuser, role.rolcanlogin AS can_login
      FROM pg_catalog.pg_roles AS role
     WHERE role.rolname = current_user
  `)
  const current = identity.rows[0]
  if (!current || current.database_name !== expectedDatabase || !current.is_superuser) {
    throw new Error('V2 installation requires the explicitly named database and a PostgreSQL superuser.')
  }

  const runtimeRoles = await client.query(`
    SELECT rolname, rolcanlogin, rolsuper, rolbypassrls
      FROM pg_catalog.pg_roles
     WHERE rolname IN ('kidstech_app', 'kidstech_platform')
     ORDER BY rolname
  `)
  if (runtimeRoles.rowCount !== 2 || runtimeRoles.rows.some((r) =>
    !r.rolcanlogin || r.rolsuper || r.rolbypassrls)) {
    throw new Error('Expected kidstech_app and kidstech_platform to exist as LOGIN, NOSUPERUSER, NOBYPASSRLS roles. No schema changes made.')
  }

  const ledgerExists = await client.query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present")
  if (!ledgerExists.rows[0].present) {
    const inventory = await client.query(`
      SELECT n.nspname AS schema_name, c.relname, c.relkind
        FROM pg_catalog.pg_namespace n
        JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid
       WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'
         AND c.relkind IN ('r','p','v','m','S','f')
       ORDER BY n.nspname, c.relname
    `)
    const extraSchemas = await client.query(`
      SELECT nspname FROM pg_catalog.pg_namespace
       WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema'
         AND nspname <> 'public'
       ORDER BY nspname
    `)
    if (inventory.rowCount !== 0 || extraSchemas.rowCount !== 0) {
      throw new Error('Fresh V2 install refused: target is not empty. Existing relations or application schemas were found; no changes made.')
    }
    await client.query(`
      CREATE TABLE public.schema_migrations (
        version TEXT PRIMARY KEY,
        description TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_by TEXT NOT NULL,
        execution_time_ms INTEGER NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)
    console.log('Created migration ledger on verified empty database.')
  }

  const ledgerShape = await client.query(`
    SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'schema_migrations'
  `)
  const requiredColumns = ['version', 'description', 'checksum', 'applied_by', 'execution_time_ms']
  const presentColumns = new Set(ledgerShape.rows.map((r) => r.column_name))
  if (requiredColumns.some((name) => !presentColumns.has(name))) {
    throw new Error('Existing migration ledger has an incompatible structure. No migrations were applied.')
  }
  await client.query('GRANT SELECT ON public.schema_migrations TO kidstech_app')

  const applied = await client.query('SELECT version, checksum FROM public.schema_migrations')
  const appliedByVersion = new Map<string, string>(applied.rows.map((r) => [r.version, r.checksum]))
  const expectedVersions = new Set(migrationPaths)
  for (const version of appliedByVersion.keys()) {
    if (!expectedVersions.has(version)) throw new Error(`Migration ledger contains unknown version ${version}; refusing to continue.`)
  }

  console.log(`Target: ${current.database_name}; administrator: ${current.role_name}`)
  console.log(`V2 migration plan: ${migrationPaths.length} ordered SQL files.`)
  for (const version of migrationPaths) {
    const sqlPath = fileURLToPath(new URL(`../../migrations/${version}`, import.meta.url))
    const sql = await readFile(sqlPath, 'utf8')
    const checksum = hash(sql)
    const recorded = appliedByVersion.get(version)
    if (recorded) {
      if (recorded !== checksum) throw new Error(`Checksum mismatch for applied migration ${version}; refusing to continue.`)
      console.log(`SKIP ${version} (checksum verified)`)
      continue
    }

    const started = Date.now()
    await client.query('BEGIN')
    try {
      await client.query(sql)
      await client.query(`
        INSERT INTO public.schema_migrations
          (version, description, checksum, applied_by, execution_time_ms)
        VALUES ($1, $2, $3, current_user, $4)
      `, [version, version, checksum, Date.now() - started])
      await client.query('COMMIT')
      console.log(`APPLIED ${version}`)
    } catch (error) {
      await client.query('ROLLBACK')
      throw new Error(`Migration ${version} failed and was rolled back: ${error instanceof Error ? error.message : 'unknown error'}`, { cause: error })
    }
  }

  const verifySql = await readFile(verifyPath, 'utf8')
  await client.query(verifySql)
  const finalCount = await client.query(`
    SELECT count(*)::integer AS recorded,
           count(*) FILTER (WHERE version = ANY($1::text[]))::integer AS expected
      FROM public.schema_migrations
  `, [migrationPaths])
  if (finalCount.rows[0].recorded !== migrationPaths.length ||
      finalCount.rows[0].expected !== migrationPaths.length) {
    throw new Error('V2 migration ledger verification failed.')
  }
  console.log(`V2 installation verified: ${migrationPaths.length} migrations recorded; required schema/security assertions passed.`)
}

main()
  .catch((error) => {
    console.error('V2 schema installation stopped:', error instanceof Error ? error.message : 'Unknown error')
    process.exitCode = 1
  })
  .finally(async () => {
    await client.end().catch(() => undefined)
  })
