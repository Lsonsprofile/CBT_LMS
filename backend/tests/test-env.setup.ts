import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'

const envFilePath = fileURLToPath(new URL('../.env', import.meta.url))
const envFileValues = existsSync(envFilePath)
  ? dotenv.parse(readFileSync(envFilePath))
  : {}

const testDatabaseVariables = [
  'TEST_DATABASE_URL',
  'TEST_APP_DATABASE_URL',
  'TEST_PLATFORM_DATABASE_URL',
] as const

for (const name of testDatabaseVariables) {
  const processValue = process.env[name]
  const fileValue = envFileValues[name]
  if (processValue && fileValue && processValue !== fileValue) {
    throw new Error(`${name} conflicts between the process environment and backend .env.`)
  }
  if (!processValue && fileValue) {
    process.env[name] = fileValue
  }

  const value = process.env[name]
  if (!value) continue

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} is not a valid PostgreSQL URL.`)
  }

  if (
    (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') ||
    url.hostname !== '127.0.0.1' ||
    url.port !== '5433' ||
    url.pathname !== '/kidstech_v2_test'
  ) {
    throw new Error(`${name} must target the isolated test database at 127.0.0.1:5433.`)
  }
}
