import type { RequestHandler } from 'express'
import { createHash } from 'node:crypto'
import { pool, withSchoolTransaction } from '../config/database.js'

export type SchoolUserIdentity = {
  id: string
  schoolId: string
  firstName: string
  middleName: string | null
  lastName: string
  username: string
  email: string | null
  role: 'student' | 'teacher' | 'school_admin'
}

export const requireSchoolUser: RequestHandler = async (request, response, next) => {
  const authorization = request.get('authorization')
  const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)
  if (!match) {
    response.status(401).json({ message: 'Authentication required.' })
    return
  }

  const tokenHash = createHash('sha256').update(match[1]).digest('hex')

  try {
    // The SECURITY DEFINER function resolves the tenant from the opaque token hash.
    const result = await pool.query(
      'SELECT * FROM find_school_user_session($1)',
      [tokenHash],
    )

    if (result.rowCount !== 1) {
      response.status(401).json({ message: 'Invalid or expired session.' })
      return
    }

    const session = result.rows[0] as {
      session_id: string
      school_id: string | null
      user_id: string
      first_name: string
      middle_name: string | null
      last_name: string
      role: SchoolUserIdentity['role']
      username: string
      email: string | null
    }

    if (session.school_id) {
      await withSchoolTransaction(session.school_id, async (client) => {
        await client.query(
          'UPDATE school_user_sessions SET last_used_at = NOW() WHERE id = $1',
          [session.session_id],
        )
      })
    }

    response.locals.schoolUser = {
      id: session.user_id,
      schoolId: session.school_id ?? '',
      firstName: session.first_name,
      middleName: session.middle_name,
      lastName: session.last_name,
      username: session.username,
      email: session.email,
      role: session.role,
    } satisfies SchoolUserIdentity
    next()
  } catch (error) {
    next(error)
  }
}


export const requireSchoolRole = (...roles: SchoolUserIdentity['role'][]): RequestHandler =>
  (_request, response, next) => {
    const user = response.locals.schoolUser as SchoolUserIdentity | undefined
    if (!user || !roles.includes(user.role)) {
      response.status(403).json({ message: 'Your account role is not permitted to access this resource.' })
      return
    }
    next()
  }
