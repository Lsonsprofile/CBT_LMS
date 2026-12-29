import type { RequestHandler } from 'express'
import { createHash } from 'node:crypto'
import { pool, withMembershipTransaction, withSchoolMembershipTransaction, isV2DatabaseNotReady } from '../config/database.js'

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

      const identity = await withMembershipTransaction(
        resolved.rows[0].user_id,
        resolved.rows[0].membership_id,
        async (client, context) => {
          if (!['student', 'teacher', 'school_admin'].includes(context.role)) return null
          const account = await client.query<{
            first_name: string
            middle_name: string | null
            last_name: string
            username: string
            email: string | null
          }>(
            `SELECT first_name, middle_name, last_name, username, email
             FROM public.users WHERE id = $1 LIMIT 1`,
            [resolved.rows[0].user_id],
          )
          if (account.rowCount !== 1) return null

          await client.query(
            'UPDATE public.auth_sessions SET last_used_at = NOW() WHERE id = $1',
            [resolved.rows[0].session_id],
          )

          return {
            id: resolved.rows[0].user_id,
            schoolId: context.schoolId ?? '',
            firstName: account.rows[0].first_name,
            middleName: account.rows[0].middle_name,
            lastName: account.rows[0].last_name,
            username: account.rows[0].username,
            email: account.rows[0].email,
            role: context.role as SchoolUserIdentity['role'],
          }
        },
      )

      if (!identity) {
        response.status(403).json({ message: 'This session is not a school-user session.' })
        return
      }
      response.locals.schoolUser = identity satisfies SchoolUserIdentity
      response.locals.schoolSession = { canonical: true, sessionId: resolved.rows[0].session_id, membershipId: resolved.rows[0].membership_id }
      next()
      return
    }

    // Legacy sessions remain readable during the transition.
    // The SECURITY DEFINER function resolves the tenant from the opaque token hash.
    const result = await pool.query(
      'SELECT * FROM app.resolve_legacy_school_user_session($1)',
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

    if (!session.school_id) {
      response.status(403).json({ message: 'An active school membership is required.' })
      return
    }

    const membership = await withSchoolMembershipTransaction(
      session.user_id,
      session.school_id,
      async (client, context) => {
        if (context.role !== session.role) return null
        await client.query(
          'UPDATE school_user_sessions SET last_used_at = NOW() WHERE id = $1 AND user_id = $2',
          [session.session_id, session.user_id],
        )
        return context.membershipId
      },
    )
    if (!membership) {
      response.status(403).json({ message: 'This account no longer has an active membership in the selected school.' })
      return
    }

    response.locals.schoolSession = { canonical: false, sessionId: session.session_id, membershipId: membership }
    response.locals.schoolUser = {
      id: session.user_id,
      schoolId: session.school_id,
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
