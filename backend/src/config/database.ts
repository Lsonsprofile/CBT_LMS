import pg, { type PoolClient } from 'pg'
import 'dotenv/config'

const { Pool } = pg

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required.')
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production'
    ? { rejectUnauthorized: true }
    : undefined,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
})

pool.on('error', (error) => {
  console.error('Unexpected idle database connection error:', error.message)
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
