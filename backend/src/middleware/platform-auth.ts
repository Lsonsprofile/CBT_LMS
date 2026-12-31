import type { RequestHandler } from 'express'
import { createHash } from 'node:crypto'
import { pool, platformPool, withMembershipTransaction, withPlatformAdminTransaction, isV2DatabaseNotReady } from '../config/database.js'

export type PlatformAdminIdentity = {
  id: string
  username: string
  email: string | null
  isSuperAdmin: boolean
}

export const requirePlatformAdmin: RequestHandler = async (request, response, next) => {
  if (!platformPool) {
    response.status(503).json({ message: 'Platform administration is not configured.' })
    return
  }

  const authorization = request.get('authorization')
  const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)
  if (!match) {
    response.status(401).json({ message: 'Authentication required.' })
    return
  }

  const tokenHash = createHash('sha256').update(match[1]).digest('hex')

  try {
    let canonicalExists = false
    try {
      const canonical = await pool.query<{ exists: boolean }>(
        'SELECT app.auth_session_exists($1) AS exists',
        [tokenHash],
      )
      canonicalExists = canonical.rows[0]?.exists === true
    } catch (error) {
      if (!isV2DatabaseNotReady(error)) throw error
    }

    if (canonicalExists) {
      const resolved = await pool.query<{
        session_id: string
        user_id: string
        membership_id: string
      }>('SELECT * FROM app.resolve_auth_session($1)', [tokenHash])

      if (resolved.rowCount !== 1) {
        response.status(401).json({ message: 'Invalid or expired session.' })
        return
      }

      const isPlatformMembership = await withMembershipTransaction(
        resolved.rows[0].user_id,
        resolved.rows[0].membership_id,
        async (client, context) => {
          if (context.role !== 'platform_admin') return false
          await client.query(
            'UPDATE public.auth_sessions SET last_used_at = NOW() WHERE id = $1',
            [resolved.rows[0].session_id],
          )
          return true
        },
      )
      if (!isPlatformMembership) {
        response.status(403).json({ message: 'Platform Admin access is required.' })
        return
      }

      const admin = await platformPool.query<PlatformAdminIdentity>(
        `SELECT id, username, email, is_super_admin AS "isSuperAdmin"
         FROM platform_admins
         WHERE id = $1 AND status = 'active'
         LIMIT 1`,
        [resolved.rows[0].user_id],
      )
      if (admin.rowCount !== 1) {
        response.status(401).json({ message: 'Platform administrator account is inactive.' })
        return
      }
      response.locals.platformAdmin = admin.rows[0]
      response.locals.platformSession = { canonical: true, sessionId: resolved.rows[0].session_id, membershipId: resolved.rows[0].membership_id }
      next()
      return
    }

    // Existing Platform Admin sessions remain valid until they expire or are revoked.
    const result = await platformPool.query<PlatformAdminIdentity>(
      `SELECT admin.id, admin.username, admin.email, admin.is_super_admin AS "isSuperAdmin"
       FROM platform_admin_sessions AS session
       JOIN platform_admins AS admin
         ON admin.id = session.platform_admin_id
       WHERE session.token_hash = $1
         AND session.revoked_at IS NULL
         AND session.expires_at > NOW()
         AND admin.status = 'active'
       LIMIT 1`,
      [tokenHash],
    )

    if (result.rowCount !== 1) {
      response.status(401).json({ message: 'Invalid or expired session.' })
      return
    }

    await platformPool.query(
      'UPDATE platform_admin_sessions SET last_used_at = NOW() WHERE token_hash = $1',
      [tokenHash],
    )

    response.locals.platformAdmin = result.rows[0]
    response.locals.platformSession = { canonical: false }
    next()
  } catch (error) {
    next(error)
  }
}

export const requirePlatformPermission = (permissionKey: string): RequestHandler => async (_request, response, next) => {
  const admin = response.locals.platformAdmin as PlatformAdminIdentity | undefined
  if (!admin?.id) {
    response.status(401).json({ message: 'Authentication required.' })
    return
  }

  try {
    const allowed = await withPlatformAdminTransaction(admin.id, async (client) => {
      const result = await client.query<{ allowed: boolean }>(
        'SELECT app.has_platform_permission($1) AS allowed',
        [permissionKey],
      )
      return result.rows[0]?.allowed === true
    })
    if (!allowed) {
      response.status(403).json({ message: 'You are not authorized to perform this platform operation.' })
      return
    }
    next()
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501') {
      response.status(403).json({ message: 'You are not authorized to perform this platform operation.' })
      return
    }
    next(error)
  }
}

export const requireSuperAdmin: RequestHandler = (_request, response, next) => {
  const admin = response.locals.platformAdmin as PlatformAdminIdentity | undefined
  if (!admin?.isSuperAdmin) {
    response.status(403).json({ message: 'Super Admin access required.' })
    return
  }
  next()
}
