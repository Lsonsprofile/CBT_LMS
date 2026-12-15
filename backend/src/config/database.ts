import pg, { type PoolClient } from 'pg'
import 'dotenv/config'

const { Pool } = pg

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required.')
}

const poolOptions = {
  ssl: process.env.NODE_ENV === 'production'
    ? { rejectUnauthorized: true }
    : undefined,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
}

export const pool = new Pool({
  ...poolOptions,
  connectionString: process.env.DATABASE_URL,
})

// Platform administration has a separate, optional connection until its
// routes are introduced. It must never fall back to DATABASE_URL.
export const platformPool = process.env.PLATFORM_DATABASE_URL
  ? new Pool({
      ...poolOptions,
      connectionString: process.env.PLATFORM_DATABASE_URL,
      max: 3,
    })
  : null

pool.on('error', (error) => {
  console.error('Unexpected idle application database connection error:', error.message)
})

platformPool?.on('error', (error) => {
  console.error('Unexpected idle platform database connection error:', error.message)
})

/**
 * Runs school-scoped database work in one transaction.
 * SET LOCAL via set_config(..., true) is cleared automatically at transaction end.
 * The connected role must be a non-superuser without BYPASSRLS.
 */
export async function withSchoolTransaction<T>(
  schoolId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    await client.query(
      "SELECT set_config('app.current_school_id', $1, TRUE)",
      [schoolId],
    )
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
