import type { RequestHandler } from 'express'
import { createHash } from 'node:crypto'
import { platformPool } from '../config/database.js'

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
    next()
  } catch (error) {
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
