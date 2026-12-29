import 'dotenv/config'
import pg from 'pg'
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const connectionString = process.env.MIGRATION_DATABASE_URL
const expectedDatabase = process.env.MIGRATION_TARGET_DATABASE
const dryRun = !process.argv.includes('--apply')
const approval = process.env.MIGRATION_APPROVAL
const onlyIndex = process.argv.indexOf('--only')
const onlyMigration = onlyIndex >= 0 ? process.argv[onlyIndex + 1] : undefined

if (onlyIndex >= 0 && (!onlyMigration || onlyMigration.startsWith('--') || !/^[a-zA-Z0-9_-]+\.sql$/.test(onlyMigration))) {
  throw new Error('Use --only <exact-migration-filename.sql> to select one migration.')
}

if (!connectionString) {
  throw new Error('MIGRATION_DATABASE_URL is required. DATABASE_URL is never accepted for migrations.')
}
if (!expectedDatabase || !/^[a-zA-Z0-9_]+$/.test(expectedDatabase)) {
  throw new Error('MIGRATION_TARGET_DATABASE must explicitly name the intended database.')
}
if (!dryRun && approval !== `APPLY:${expectedDatabase}`) {
  throw new Error('Migration execution is blocked. Set MIGRATION_APPROVAL to the exact APPLY:<database> confirmation.')
}

const targetUrl = new URL(connectionString)
if (!['postgres:', 'postgresql:'].includes(targetUrl.protocol) ||
    decodeURIComponent(targetUrl.pathname.slice(1)) !== expectedDatabase) {
  throw new Error('MIGRATION_DATABASE_URL does not match MIGRATION_TARGET_DATABASE. No connection was opened.')
}

const migrationPool = new pg.Pool({
  connectionString,
  ssl: process.env.NODE_ENV === 'production'
    ? { rejectUnauthorized: true }
    : undefined,
  connectionTimeoutMillis: 10000,
  application_name: 'kidstech_guarded_migration_runner',
})

const migrationsDirectory = fileURLToPath(new URL('../../migrations/', import.meta.url))

async function migrate() {
  const identity = await migrationPool.query(`
    SELECT current_database() AS database_name,
           current_user AS role_name,
           role.rolsuper AS is_superuser,
           role.rolbypassrls AS bypass_rls
      FROM pg_catalog.pg_roles AS role
     WHERE role.rolname = current_user
  `)
  const current = identity.rows[0]
  if (!current || current.database_name !== expectedDatabase) {
    throw new Error('Connected database identity does not match the explicit target. No migration was applied.')
  }

  console.log(`Verified migration target: ${current.database_name}; role: ${current.role_name}`)
  const ledger = await migrationPool.query(
    "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists",
  )
  let applied = new Set<string>()
  if (ledger.rows[0]?.exists) {
    const result = await migrationPool.query(
      'SELECT filename FROM public.schema_migrations ORDER BY filename',
    )
    applied = new Set(result.rows.map((row: { filename: string }) => row.filename))
  } else if (!dryRun) {
    await migrationPool.query(`
      CREATE TABLE public.schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)
  }

  const files = (await readdir(migrationsDirectory))
    .filter((file) => file.endsWith('.sql'))
    .sort()
  const pending = files.filter((filename) => !applied.has(filename))
  if (onlyMigration && !files.includes(onlyMigration)) {
    throw new Error(`Selected migration does not exist: ${onlyMigration}`)
  }
  const selected = onlyMigration ? pending.filter((filename) => filename === onlyMigration) : pending

  console.log(`Migration files: ${files.length}; recorded: ${applied.size}; pending: ${pending.length}`)
  if (onlyMigration) {
    console.log(`Single-migration mode: ${onlyMigration}`)
    console.log(`Other pending migrations will be skipped: ${pending.length - selected.length}`)
  }
  if (selected.length === 0) {
    console.log(onlyMigration && applied.has(onlyMigration)
      ? `Selected migration is already recorded: ${onlyMigration}`
      : 'No pending migrations.')
    return
  }

  for (const filename of selected) {
    if (dryRun) {
      console.log(`PENDING (not applied): ${filename}`)
      continue
    }

    const sql = await readFile(join(migrationsDirectory, filename), 'utf8')
    const client = await migrationPool.connect()
    try {
      await client.query('BEGIN')
      await client.query(sql)
      await client.query(
        'INSERT INTO public.schema_migrations (filename) VALUES ($1)',
        [filename],
      )
      await client.query('COMMIT')
      console.log(`Applied migration: ${filename}`)
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  if (dryRun) {
    console.log('DRY RUN ONLY: no schema or ledger changes were made.')
  }
}

let migrationSucceeded = false
try {
  await migrate()
  migrationSucceeded = true
} catch (error) {
  console.error('Database migration stopped:', error instanceof Error ? error.message : 'Unknown error')
  process.exitCode = 1
} finally {
  await migrationPool.end()
}

if (migrationSucceeded && !dryRun && expectedDatabase === 'kidstech_v2_test') {
  const exporter = fileURLToPath(new URL('../../scripts/export-test-schema.ts', import.meta.url))
  const result = spawnSync(process.execPath, ['--import', 'tsx', exporter], { stdio: 'inherit' })
  if (result.error || result.status !== 0) {
    console.error('Migrations completed, but the schema snapshot could not be refreshed. Run npm run db:snapshot after fixing the export issue.')
    process.exitCode = 1
  }
}
