import 'dotenv/config'
import pg from 'pg'
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const migrationConnectionString = process.env.MIGRATE_PLATFORM_DATABASE === 'true'
  ? process.env.PLATFORM_DATABASE_URL
  : process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL

if (!migrationConnectionString) {
  throw new Error(process.env.MIGRATE_PLATFORM_DATABASE === 'true'
    ? 'PLATFORM_DATABASE_URL is required when MIGRATE_PLATFORM_DATABASE=true.'
    : 'MIGRATION_DATABASE_URL or DATABASE_URL is required to run migrations.')
}

const migrationPool = new pg.Pool({
  connectionString: migrationConnectionString,
  ssl: process.env.NODE_ENV === 'production'
    ? { rejectUnauthorized: true }
    : undefined,
})

const migrationsDirectory = fileURLToPath(new URL('../../migrations/', import.meta.url))

async function migrate() {
  await migrationPool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)

  const files = (await readdir(migrationsDirectory))
    .filter((file) => file.endsWith('.sql'))
    .sort()

  for (const filename of files) {
    const alreadyApplied = await migrationPool.query(
      'SELECT 1 FROM schema_migrations WHERE filename = $1',
      [filename],
    )
    if (alreadyApplied.rowCount) continue

    const sql = await readFile(join(migrationsDirectory, filename), 'utf8')
    const client = await migrationPool.connect()
    try {
      await client.query('BEGIN')
      await client.query(sql)
      await client.query(
        'INSERT INTO schema_migrations (filename) VALUES ($1)',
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
}

try {
  await migrate()
} catch (error) {
  console.error('Database migration failed:', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await migrationPool.end()
}
