import 'dotenv/config'
import { spawnSync } from 'node:child_process'
import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const expectedDatabase = 'kidstech_v2_test'
const connectionString = process.env.TEST_DATABASE_URL

if (!connectionString) {
  throw new Error('TEST_DATABASE_URL is required. No database connection was opened.')
}

const url = new URL(connectionString)
if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.hostname !== '127.0.0.1' ||
    Number(url.port || 5432) !== 5433 ||
    decodeURIComponent(url.pathname.slice(1)) !== expectedDatabase) {
  throw new Error('TEST_DATABASE_URL must target 127.0.0.1:5433/kidstech_v2_test. Snapshot export stopped.')
}

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const outputPath = resolve(backendRoot, 'database/current_schema.sql')
const temporaryPath = outputPath + '.tmp'

const env = {
  ...process.env,
  PGHOST: url.hostname,
  PGPORT: String(Number(url.port || 5432)),
  PGDATABASE: expectedDatabase,
  PGUSER: decodeURIComponent(url.username),
  PGPASSWORD: decodeURIComponent(url.password),
}

try {
  await mkdir(dirname(outputPath), { recursive: true })
  const result = spawnSync('pg_dump', [
    '--schema-only',
    '--no-owner',
    '--no-privileges',
    '--quote-all-identifiers',
    '--file', temporaryPath,
  ], {
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 1024 * 1024 * 10,
  })

  if (result.error) throw new Error('Could not start pg_dump. Install PostgreSQL command-line tools and ensure pg_dump is on PATH.')
  if (result.status !== 0) {
    throw new Error((result.stderr || 'pg_dump failed.').trim())
  }

  await rename(temporaryPath, outputPath)
  console.log('Schema snapshot updated: backend/database/current_schema.sql')
  console.log('Target: kidstech_v2_test (schema only; no application records exported).')
} catch (error) {
  await rm(temporaryPath, { force: true })
  throw error
}
