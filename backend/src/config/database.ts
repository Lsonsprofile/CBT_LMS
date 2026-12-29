import pg, { type PoolClient } from 'pg'
import 'dotenv/config'

const { Pool } = pg

/** True only when the v2 schema/function has not been installed yet. */
export function isV2DatabaseNotReady(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === '3F000' || code === '42883' || code === '42P01'
}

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
      "SELECT set_config('app.current_user_id', '', TRUE), set_config('app.current_school_id', $1, TRUE), set_config('app.current_membership_id', '', TRUE), set_config('app.registration_user_id', '', TRUE)",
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

/**
 * Runs school-scoped work under the canonical membership for a legacy
 * authenticated school session. The caller supplies only the authenticated
 * principal and school context; the database resolves and validates the role.
 */
export async function withSchoolMembershipTransaction<T>(
  userId: string,
  schoolId: string,
  work: (client: PoolClient, context: { schoolId: string; role: string; membershipId: string }) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    await client.query(
      "SELECT set_config('app.current_user_id', $1, TRUE), set_config('app.current_school_id', $2, TRUE), set_config('app.current_membership_id', '', TRUE)",
      [userId, schoolId],
    )

    const membership = await client.query<{ id: string; role_key: string }>(
      `SELECT membership.id, role.key AS role_key
       FROM public.school_memberships AS membership
       JOIN public.users AS account ON account.id = membership.user_id
       JOIN public.roles AS role ON role.id = membership.role_id
       JOIN public.schools AS school ON school.id = membership.school_id
       WHERE membership.user_id = $1
         AND membership.school_id = $2
         AND membership.status = 'active'
         AND account.status = 'active'
         AND school.status = 'active'
       LIMIT 1`,
      [userId, schoolId],
    )

    if (membership.rowCount !== 1) {
      throw new Error('The authenticated user does not have an active membership in this school.')
    }

    const context = membership.rows[0]
    await client.query(
      "SELECT set_config('app.current_membership_id', $1, TRUE)",
      [context.id],
    )

    const result = await work(client, { schoolId, role: context.role_key, membershipId: context.id })
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

async function createLegacyAuthSession(
  userId: string,
  schoolId: string | null,
  roleKey: string,
  tokenHash: string,
): Promise<{ expiresAt: Date }> {
  if (roleKey === 'student' || roleKey === 'school_admin') {
    if (!schoolId) throw new Error('A school is required for this legacy school-user session.')
    const result = await pool.query<{ expires_at: Date }>(
      `INSERT INTO public.school_user_sessions
         (school_id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '8 hours')
       RETURNING expires_at`,
      [schoolId, userId, tokenHash],
    )
    return { expiresAt: result.rows[0].expires_at }
  }

  if ((roleKey === 'teacher' || roleKey === 'platform_admin') && platformPool) {
    const table = roleKey === 'teacher' ? 'teacher_sessions' : 'platform_admin_sessions'
    const idColumn = roleKey === 'teacher' ? 'teacher_id' : 'platform_admin_id'
    const result = await platformPool.query<{ expires_at: Date }>(
      `INSERT INTO public.${table} (${idColumn}, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '8 hours')
       RETURNING expires_at`,
      [userId, tokenHash],
    )
    return { expiresAt: result.rows[0].expires_at }
  }

  throw new Error(`Cannot create a legacy session for role ${roleKey}.`)
}

/**
 * Creates a canonical eight-hour session for an already authenticated account.
 * The requested school and role are matched against an active database membership;
 * they are not trusted as authority supplied by the browser.
 */
export async function createAuthSession(
  userId: string,
  schoolId: string | null,
  roleKey: string,
  tokenHash: string,
): Promise<{ expiresAt: Date }> {
  const v2Ready = await pool.query<{ ready: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS procedure
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
       WHERE namespace.nspname = 'app'
         AND procedure.proname = 'resolve_auth_session'
     ) AS ready`,
  )
  if (v2Ready.rows[0]?.ready !== true) {
    return createLegacyAuthSession(userId, schoolId, roleKey, tokenHash)
  }

  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    await client.query(
      "SELECT set_config('app.current_user_id', $1, TRUE), set_config('app.current_school_id', '', TRUE), set_config('app.current_membership_id', '', TRUE)",
      [userId],
    )

    const membership = await client.query<{ id: string }>(
      `SELECT membership.id
       FROM public.school_memberships AS membership
       JOIN public.roles AS role ON role.id = membership.role_id
       JOIN public.users AS account ON account.id = membership.user_id
       LEFT JOIN public.schools AS school ON school.id = membership.school_id
       WHERE membership.user_id = $1
         AND membership.school_id IS NOT DISTINCT FROM $2
         AND role.key = $3
         AND membership.status = 'active'
         AND account.status = 'active'
         AND (membership.school_id IS NULL OR school.status = 'active')
       ORDER BY membership.joined_at ASC, membership.id ASC
       LIMIT 1`,
      [userId, schoolId, roleKey],
    )

    if (membership.rowCount !== 1) {
      throw new Error('No active canonical membership matches the authenticated account and role.')
    }

    await client.query(
      "SELECT set_config('app.current_school_id', $1, TRUE), set_config('app.current_membership_id', $2, TRUE)",
      [schoolId ?? '', membership.rows[0].id],
    )

    const session = await client.query<{ expires_at: Date }>(
      `INSERT INTO public.auth_sessions
         (user_id, membership_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '8 hours')
       RETURNING expires_at`,
      [userId, membership.rows[0].id, tokenHash],
    )

    await client.query('COMMIT')
    return { expiresAt: session.rows[0].expires_at }
  } catch (error) {
    await client.query('ROLLBACK')
    if (!isV2DatabaseNotReady(error)) throw error
    return createLegacyAuthSession(userId, schoolId, roleKey, tokenHash)
  } finally {
    client.release()
  }
}

/**
 * Runs a privileged Platform Admin operation with a transaction-local,
 * server-authenticated actor identity. Database functions must independently
 * verify the active global Platform Admin membership before changing data.
 */
export async function withPlatformAdminTransaction<T>(
  adminUserId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!platformPool) throw new Error('Platform administration is not configured.')
  const client = await platformPool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      "SELECT set_config('app.current_user_id', $1, TRUE), set_config('app.current_school_id', '', TRUE), set_config('app.current_membership_id', '', TRUE)",
      [adminUserId],
    )
    const membership = await client.query<{ id: string }>(
      `SELECT membership.id
         FROM public.school_memberships AS membership
         JOIN public.roles AS role ON role.id = membership.role_id
         JOIN public.users AS account ON account.id = membership.user_id
        WHERE membership.user_id = $1
          AND membership.school_id IS NULL
          AND membership.status = 'active'
          AND role.key = 'platform_admin'
          AND account.role = 'platform_admin'
          AND account.status = 'active'
        LIMIT 1`,
      [adminUserId],
    )
    if (membership.rowCount !== 1) {
      const error = new Error('An active global Platform Admin membership is required.') as Error & { code: string }
      error.code = '42501'
      throw error
    }
    await client.query(
      "SELECT set_config('app.current_membership_id', $1, TRUE)",
      [membership.rows[0].id],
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

/**
 * Runs an explicitly authorized Platform Admin operation inside one school.
 * The Platform Admin keeps a global membership; school scope is set only after
 * the database confirms the per-user platform.school.access override.
 */
export async function withPlatformAdminSchoolTransaction<T>(
  adminUserId: string,
  schoolId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!platformPool) throw new Error('Platform administration is not configured.')
  const client = await platformPool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      "SELECT set_config('app.current_user_id', $1, TRUE), set_config('app.current_school_id', '', TRUE), set_config('app.current_membership_id', '', TRUE)",
      [adminUserId],
    )
    const membership = await client.query<{ id: string }>(
      `SELECT membership.id
       FROM public.school_memberships AS membership
       JOIN public.roles AS role ON role.id = membership.role_id
       JOIN public.users AS account ON account.id = membership.user_id
       WHERE membership.user_id = $1
         AND membership.school_id IS NULL
         AND membership.status = 'active'
         AND role.key = 'platform_admin'
         AND account.role = 'platform_admin'
         AND account.status = 'active'
       LIMIT 1`,
      [adminUserId],
    )
    if (membership.rowCount !== 1) {
      const error = new Error('An active global Platform Admin membership is required.') as Error & { code: string }
      error.code = '42501'
      throw error
    }

    await client.query(
      "SELECT set_config('app.current_school_id', $1, TRUE), set_config('app.current_membership_id', $2, TRUE)",
      [schoolId, membership.rows[0].id],
    )
    const access = await client.query<{ allowed: boolean }>(
      "SELECT app.has_platform_school_permission($1, 'platform.school.access') AS allowed",
      [schoolId],
    )
    if (access.rows[0]?.allowed !== true) {
      const error = new Error('This Platform Admin is not authorized to access the selected school.') as Error & { code: string }
      error.code = '42501'
      throw error
    }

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

/**
 * Runs v2 database work under a verified canonical membership.
 *
 * The membership is resolved from the database, never from a browser-supplied
 * school or role. Both identity settings are transaction-local and therefore
 * cannot leak through pooled connections. This helper is intentionally
 * additive: legacy routes continue using withSchoolTransaction until they
 * have been migrated to canonical sessions and permissions.
 *
 * Requires the v2 identity migration (roles, school_memberships, users.status).
 */
export async function withMembershipTransaction<T>(
  userId: string,
  membershipId: string,
  work: (client: PoolClient, context: { schoolId: string | null; role: string }) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    // Establish the verified principal before reading membership rows: Stage 10
    // forces RLS on school_memberships and permits users to read their own rows.
    await client.query(
      "SELECT set_config('app.current_user_id', $1, TRUE), set_config('app.current_school_id', '', TRUE), set_config('app.current_membership_id', '', TRUE)",
      [userId],
    )
    const membership = await client.query<{
      school_id: string | null
      role_key: string
    }>(
      `SELECT membership.school_id, role.key AS role_key
       FROM public.school_memberships AS membership
       JOIN public.users AS account ON account.id = membership.user_id
       JOIN public.roles AS role ON role.id = membership.role_id
       LEFT JOIN public.schools AS school ON school.id = membership.school_id
       WHERE membership.id = $1
         AND membership.user_id = $2
         AND membership.status = 'active'
         AND account.status = 'active'
         AND (membership.school_id IS NULL OR school.status = 'active')
       LIMIT 1`,
      [membershipId, userId],
    )

    if (membership.rowCount !== 1) {
      throw new Error('The active user membership could not be verified.')
    }

    const context = membership.rows[0]
    await client.query(
      "SELECT set_config('app.current_user_id', $1, TRUE), set_config('app.current_school_id', $2, TRUE), set_config('app.current_membership_id', $3, TRUE)",
      [userId, context.school_id ?? '', membershipId],
    )

    const result = await work(client, {
      schoolId: context.school_id,
      role: context.role_key,
    })
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
