import { Router, type RequestHandler } from 'express'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { platformPool, pool, withMembershipTransaction, withPlatformAdminTransaction, withPlatformAdminSchoolTransaction, withSchoolMembershipTransaction, isV2DatabaseNotReady } from '../config/database.js'
import { userHasPermission } from '../middleware/user-permissions.js'

const router = Router()

type ParticipantType = 'student' | 'teacher' | 'school_admin' | 'platform_admin'
type MessagingActor = {
  id: string
  type: ParticipantType
  schoolId: string | null
  membershipId?: string
  canonical?: boolean
}

const tokenSchema = /^Bearer ([A-Za-z0-9_-]{43})$/

const authenticateMessagingActor: RequestHandler = async (request, response, next) => {
  const match = request.get('authorization')?.match(tokenSchema)
  if (!match) {
    response.status(401).json({ message: 'Authentication required.' })
    return
  }

  const tokenHash = createHash('sha256').update(match[1]).digest('hex')

  try {
    // Canonical sessions are authoritative after the v2 identity migration.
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

      const actor = await withMembershipTransaction(
        resolved.rows[0].user_id,
        resolved.rows[0].membership_id,
        async (client, context) => {
          if (!['student', 'teacher', 'school_admin', 'platform_admin'].includes(context.role)) return null
          await client.query(
            'UPDATE public.auth_sessions SET last_used_at = NOW() WHERE id = $1 AND user_id = $2',
            [resolved.rows[0].session_id, resolved.rows[0].user_id],
          )
          return {
            id: resolved.rows[0].user_id,
            type: context.role as ParticipantType,
            schoolId: context.schoolId,
            membershipId: resolved.rows[0].membership_id,
            canonical: true,
          } satisfies MessagingActor
        },
      )
      if (!actor) {
        response.status(403).json({ message: 'This account cannot use school messaging.' })
        return
      }
      if (actor.type !== 'platform_admin' && !actor.schoolId) {
        response.status(403).json({ message: 'An active school membership is required for messaging.' })
        return
      }
      response.locals.messagingActor = actor
      next()
      return
    }

    const schoolSession = await pool.query(
      'SELECT * FROM app.resolve_legacy_school_user_session($1)',
      [tokenHash],
    )

    if (schoolSession.rowCount === 1) {
      const session = schoolSession.rows[0] as {
        session_id: string
        school_id: string
        user_id: string
        role: 'student' | 'teacher' | 'school_admin'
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
      response.locals.messagingActor = {
        id: session.user_id,
        type: session.role,
        schoolId: session.school_id,
        membershipId: membership,
      } satisfies MessagingActor
      next()
      return
    }

    if (!platformPool) {
      response.status(401).json({ message: 'Invalid or expired session.' })
      return
    }

    const teacherSession = await platformPool.query(
      'SELECT * FROM find_teacher_session($1)',
      [tokenHash],
    )

    if (teacherSession.rowCount === 1) {
      const session = teacherSession.rows[0] as {
        session_id: string
        teacher_id: string
        school_id: string | null
      }
      if (!session.school_id) {
        response.status(403).json({ message: 'A teacher must be assigned to an active school before using messages.' })
        return
      }
      const membership = await withSchoolMembershipTransaction(
        session.teacher_id,
        session.school_id,
        async (_client, context) => {
          if (context.role !== 'teacher') return null
          return context.membershipId
        },
      )
      if (!membership) {
        response.status(403).json({ message: 'The teacher no longer has an active membership in this school.' })
        return
      }
      // Legacy teacher sessions belong to platformPool, not the school-user
      // transaction role. Keep the last-used write on the owning connection.
      await platformPool.query(
        'UPDATE teacher_sessions SET last_used_at = NOW() WHERE id = $1',
        [session.session_id],
      )
      response.locals.messagingActor = {
        id: session.teacher_id,
        type: 'teacher',
        schoolId: session.school_id,
        membershipId: membership,
      } satisfies MessagingActor
      next()
      return
    }

    const platformAdmin = await platformPool.query(
      `SELECT admin.id
       FROM platform_admin_sessions AS session
       JOIN platform_admins AS admin ON admin.id = session.platform_admin_id
       WHERE session.token_hash = $1
         AND session.revoked_at IS NULL
         AND session.expires_at > NOW()
         AND admin.status = 'active'
       LIMIT 1`,
      [tokenHash],
    )

    if (platformAdmin.rowCount !== 1) {
      response.status(401).json({ message: 'Invalid or expired session.' })
      return
    }

    await platformPool.query(
      'UPDATE platform_admin_sessions SET last_used_at = NOW() WHERE token_hash = $1',
      [tokenHash],
    )
    response.locals.messagingActor = {
      id: platformAdmin.rows[0].id,
      type: 'platform_admin',
      schoolId: null,
    } satisfies MessagingActor
    next()
  } catch (error) {
    next(error)
  }
}

router.use(authenticateMessagingActor)

const createConversationSchema = z.object({
  schoolId: z.string().uuid().optional(),
  participantIds: z.array(z.string().uuid()).min(1).max(49),
  conversationType: z.enum(['direct', 'group']).default('direct'),
  title: z.string().trim().min(1).max(160).optional(),
}).strict().superRefine((value, context) => {
  if (new Set(value.participantIds).size !== value.participantIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Participant IDs must be unique.' })
  }
  if (value.conversationType === 'direct' && value.participantIds.length !== 1) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'A direct conversation must have exactly one other participant.' })
  }
  if (value.conversationType === 'direct' && value.title) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Direct conversations cannot have a title.' })
  }
  if (value.conversationType === 'group' && value.participantIds.length < 2) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'A group conversation must include at least two other participants.' })
  }
})

const messageSchema = z.object({
  body: z.string().min(1).max(10_000).refine((value) => value.trim().length > 0, 'Message cannot be empty.'),
}).strict()

const stateSchema = z.object({
  archived: z.boolean().optional(),
  starred: z.boolean().optional(),
}).strict().refine((value) => value.archived !== undefined || value.starred !== undefined, {
  message: 'Provide archived or starred state.',
})

function getActor(response: Parameters<RequestHandler>[1]): MessagingActor {
  return response.locals.messagingActor as MessagingActor
}

function requireMessagingPermission(permission: 'messages.view' | 'messages.send' | 'messages.manage'): RequestHandler {
  return async (request, response, next) => {
    const actor = getActor(response)
    if (actor.type === 'platform_admin') {
      // Legacy pre-v2 sessions keep their old behavior during the staged rollout.
      // Canonical Platform Admin sessions require explicit access to this school.
      const requestedSchoolId = request.query.schoolId ?? request.body?.schoolId
      if (typeof requestedSchoolId !== 'string' || !isUuid(requestedSchoolId)) {
        response.status(400).json({ message: 'A valid schoolId is required for Platform Admin messaging.' })
        return
      }
      try {
        const allowed = await withPlatformAdminTransaction(actor.id, async (client) => {
          const result = await client.query<{ allowed: boolean }>(
            "SELECT app.has_platform_school_permission($1, 'platform.school.access') AS allowed",
            [requestedSchoolId],
          )
          return result.rows[0]?.allowed === true
        })
        if (!allowed) {
          response.status(403).json({ message: 'This Platform Admin is not authorized to access the selected school.' })
          return
        }
        next()
        return
      } catch (error) {
        next(error)
        return
      }
    }
    try {
      const allowed = await userHasPermission(actor.id, actor.type, permission, actor.membershipId)
      if (!allowed) {
        response.status(403).json({ message: 'This action is not permitted.' })
        return
      }
      next()
    } catch (error) { next(error) }
  }
}

function isUuid(value: string): boolean {
  return z.string().uuid().safeParse(value).success
}

async function withMessagingSchoolTransaction<T>(
  actor: MessagingActor,
  schoolId: string,
  work: (client: import('pg').PoolClient) => Promise<T>,
): Promise<T> {
  if (actor.type === 'platform_admin') {
    return withPlatformAdminSchoolTransaction(actor.id, schoolId, work)
  }
  if (actor.membershipId) {
    return withMembershipTransaction(actor.id, actor.membershipId, async (client, context) => {
      if (context.schoolId !== schoolId) {
        throw new Error('The active membership does not authorize the selected messaging school.')
      }
      return work(client)
    })
  }
  return withSchoolMembershipTransaction(actor.id, schoolId, async (client, context) => {
    if (context.schoolId !== schoolId) {
      throw new Error('The active membership does not authorize the selected messaging school.')
    }
    return work(client)
  })
}

function resolveSchoolId(actor: MessagingActor, requestedSchoolId: unknown): string | null {
  if (actor.type === 'platform_admin') {
    return typeof requestedSchoolId === 'string' && isUuid(requestedSchoolId)
      ? requestedSchoolId
      : null
  }
  if (!actor.schoolId) return null
  if (requestedSchoolId !== undefined && requestedSchoolId !== actor.schoolId) return null
  return actor.schoolId
}


router.get('/directory', requireMessagingPermission('messages.view'), async (request, response, next) => {
  const actor = getActor(response)
  const schoolId = resolveSchoolId(actor, request.query.schoolId)
  if (!schoolId) {
    response.status(400).json({ message: 'Provide a valid schoolId for this messaging request.' })
    return
  }
  const query = z.string().trim().max(80).optional().safeParse(request.query.q)
  if (!query.success) {
    response.status(400).json({ message: 'Directory search must be 80 characters or fewer.' })
    return
  }
  try {
    const result = await withMessagingSchoolTransaction(actor, schoolId, async (client) => client.query(
      `SELECT id, role,
              COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', first_name, last_name)), ''), username) AS name
       FROM public.users
       WHERE school_id = $1
         AND status = 'active'
         AND role IN ('student', 'teacher', 'school_admin')
         AND id <> $2
         AND ($3::text IS NULL OR first_name ILIKE '%' || $3 || '%'
              OR last_name ILIKE '%' || $3 || '%' OR username ILIKE '%' || $3 || '%')
       ORDER BY first_name, last_name, username
       LIMIT 50`,
      [schoolId, actor.id, query.data || null],
    ))
    response.setHeader('Cache-Control', 'no-store')
    response.json({ directory: result.rows })
  } catch (error) {
    next(error)
  }
})

router.get('/conversations', requireMessagingPermission('messages.view'), async (request, response, next) => {
  const actor = getActor(response)
  const folder = z.enum(['inbox', 'sent', 'starred', 'archived']).safeParse(request.query.folder ?? 'inbox')
  if (!folder.success) {
    response.status(400).json({ message: 'Choose inbox, sent, starred, or archived.' })
    return
  }

  const schoolId = resolveSchoolId(actor, request.query.schoolId)
  if (!schoolId) {
    response.status(400).json({ message: 'Provide a valid schoolId for this messaging request.' })
    return
  }

  try {
    const conversations = await withMessagingSchoolTransaction(actor, schoolId, async (client) => {
      const result = await client.query(
        `SELECT conversation.id, conversation.conversation_type AS "conversationType",
                conversation.title, conversation.created_at AS "createdAt",
                conversation.updated_at AS "updatedAt",
                participant.last_read_at AS "lastReadAt",
                participant.archived_at AS "archivedAt",
                participant.starred_at AS "starredAt",
                last_message.id AS "lastMessageId",
                last_message.body AS "lastMessageBody",
                last_message.sender_type AS "lastMessageSenderType",
                last_message.sender_id AS "lastMessageSenderId",
                last_message.created_at AS "lastMessageAt",
                other_participants.participants AS participants,
                (
                  SELECT COUNT(*)::INTEGER
                  FROM public.messages AS unread
                  WHERE unread.conversation_id = conversation.id
                    AND unread.school_id = conversation.school_id
                    AND unread.deleted_at IS NULL
                    AND unread.created_at > COALESCE(participant.last_read_at, participant.joined_at)
                    AND NOT (unread.sender_type = $2 AND unread.sender_id = $3)
                ) AS "unreadCount"
         FROM public.conversation_participants AS participant
         JOIN public.conversations AS conversation
           ON conversation.id = participant.conversation_id
          AND conversation.school_id = participant.school_id
         LEFT JOIN LATERAL (
           SELECT message.id, message.body, message.sender_type, message.sender_id, message.created_at
           FROM public.messages AS message
           WHERE message.conversation_id = conversation.id
             AND message.school_id = conversation.school_id
             AND message.deleted_at IS NULL
           ORDER BY message.created_at DESC, message.id DESC
           LIMIT 1
         ) AS last_message ON TRUE
         LEFT JOIN LATERAL (
           SELECT COALESCE(
             json_agg(
               json_build_object(
                 'id', member.participant_id,
                 'type', member.participant_type,
                 'name', CASE
                   WHEN member.participant_type = 'platform_admin' THEN 'Platform Admin'
                   ELSE COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', account.first_name, account.last_name)), ''), 'School member')
                 END
               )
               ORDER BY account.first_name, account.last_name, member.participant_id
             ),
             '[]'::JSON
           ) AS participants
           FROM public.conversation_participants AS member
           LEFT JOIN public.users AS account
             ON account.id = member.school_user_id
            AND account.school_id = member.school_id
           WHERE member.conversation_id = conversation.id
             AND member.school_id = conversation.school_id
             AND NOT (member.participant_type = $2 AND member.participant_id = $3)
         ) AS other_participants ON TRUE
         WHERE participant.school_id = $1
           AND participant.participant_type = $2
           AND participant.participant_id = $3
           AND (
             ($4 = 'inbox' AND participant.archived_at IS NULL)
             OR ($4 = 'archived' AND participant.archived_at IS NOT NULL)
             OR ($4 = 'starred' AND participant.starred_at IS NOT NULL)
             OR ($4 = 'sent' AND EXISTS (
               SELECT 1 FROM public.messages AS sent
               WHERE sent.conversation_id = conversation.id
                 AND sent.school_id = conversation.school_id
                 AND sent.sender_type = $2 AND sent.sender_id = $3
             ))
           )
         ORDER BY conversation.updated_at DESC
         LIMIT 100`,
        [schoolId, actor.type, actor.id, folder.data],
      )
      return result.rows
    })

    response.setHeader('Cache-Control', 'no-store')
    response.json({ conversations })
  } catch (error) {
    next(error)
  }
})

router.post('/conversations', requireMessagingPermission('messages.send'), async (request, response, next) => {
  const actor = getActor(response)
  const parsed = createConversationSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Conversation details are invalid.', issues: parsed.error.issues })
    return
  }

  if (parsed.data.participantIds.includes(actor.id)) {
    response.status(400).json({ message: 'The authenticated account is added automatically and must not be listed as a recipient.' })
    return
  }

  const schoolId = actor.type === 'platform_admin' ? parsed.data.schoolId : actor.schoolId
  if (!schoolId || (actor.type !== 'platform_admin' && parsed.data.schoolId && parsed.data.schoolId !== actor.schoolId)) {
    response.status(400).json({ message: 'A valid school is required for this conversation.' })
    return
  }

  try {
    const conversation = await withMessagingSchoolTransaction(actor, schoolId, async (client) => {
      const recipientResult = await client.query<{ id: string; role: ParticipantType }>(
        `SELECT id, role
         FROM public.users
         WHERE school_id = $1 AND id = ANY($2::UUID[]) AND status = 'active'
           AND role IN ('student', 'teacher', 'school_admin')
         ORDER BY id`,
        [schoolId, parsed.data.participantIds],
      )
      if (recipientResult.rowCount !== parsed.data.participantIds.length) {
        return null
      }

      // Let PostgreSQL apply the protected ID default. Serialize creates
      // per actor, then retrieve the inserted row in a fresh statement snapshot.
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [actor.id],
      )
      await client.query(
        `INSERT INTO public.conversations
           (school_id, conversation_type, title, created_by_type, created_by_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [schoolId, parsed.data.conversationType, parsed.data.title ?? null, actor.type, actor.id],
      )
      const createdConversation = await client.query<{ id: string }>(
        `SELECT id
           FROM public.conversations
          WHERE school_id = $1
            AND created_by_type = $2
            AND created_by_id = $3
            AND created_at = transaction_timestamp()
          ORDER BY id DESC
          LIMIT 1`,
        [schoolId, actor.type, actor.id],
      )
      if (createdConversation.rowCount !== 1) {
        throw new Error('The newly created conversation could not be retrieved.')
      }
      const conversationId = createdConversation.rows[0].id

      const participants: Array<{ id: string; type: ParticipantType }> = [
        { id: actor.id, type: actor.type },
        ...recipientResult.rows.map((recipient) => ({ id: recipient.id, type: recipient.role })),
      ]

      for (const participant of participants) {
        await client.query(
          `INSERT INTO public.conversation_participants
             (conversation_id, school_id, participant_type, participant_id, school_user_id, platform_admin_id)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            conversationId,
            schoolId,
            participant.type,
            participant.id,
            participant.type === 'platform_admin' ? null : participant.id,
            participant.type === 'platform_admin' ? participant.id : null,
          ],
        )
      }

      return {
        id: conversationId,
        schoolId,
        conversationType: parsed.data.conversationType,
        title: parsed.data.title ?? null,
        participants,
      }
    })

    if (!conversation) {
      response.status(400).json({ message: 'One or more participants are not active members of the selected school.' })
      return
    }

    response.status(201).json({ conversation })
  } catch (error) {
    next(error)
  }
})

router.get('/conversations/:conversationId/messages', requireMessagingPermission('messages.view'), async (request, response, next) => {
  const actor = getActor(response)
  const conversationId = request.params.conversationId
  if (!isUuid(conversationId)) {
    response.status(400).json({ message: 'Conversation ID is invalid.' })
    return
  }
  const schoolId = resolveSchoolId(actor, request.query.schoolId)
  if (!schoolId) {
    response.status(400).json({ message: 'Provide a valid schoolId for this messaging request.' })
    return
  }

  try {
    const messages = await withMessagingSchoolTransaction(actor, schoolId, async (client) => {
      const membership = await client.query(
        `SELECT 1 FROM public.conversation_participants
         WHERE conversation_id = $1 AND school_id = $2
           AND participant_type = $3 AND participant_id = $4`,
        [conversationId, schoolId, actor.type, actor.id],
      )
      if (!membership.rowCount) return null

      await client.query(
        `UPDATE public.conversation_participants
         SET last_read_at = NOW()
         WHERE conversation_id = $1 AND school_id = $2
           AND participant_type = $3 AND participant_id = $4`,
        [conversationId, schoolId, actor.type, actor.id],
      )
      const result = await client.query(
        `SELECT id, sender_type AS "senderType", sender_id AS "senderId",
                body, created_at AS "createdAt", edited_at AS "editedAt"
         FROM public.messages
         WHERE conversation_id = $1 AND school_id = $2 AND deleted_at IS NULL
         ORDER BY created_at ASC, id ASC
         LIMIT 200`,
        [conversationId, schoolId],
      )
      return result.rows
    })

    if (!messages) {
      response.status(404).json({ message: 'Conversation not found.' })
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    response.json({ messages })
  } catch (error) {
    next(error)
  }
})

router.post('/conversations/:conversationId/messages', requireMessagingPermission('messages.send'), async (request, response, next) => {
  const actor = getActor(response)
  const conversationId = request.params.conversationId
  if (!isUuid(conversationId)) {
    response.status(400).json({ message: 'Conversation ID is invalid.' })
    return
  }
  const parsed = messageSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Message must contain between 1 and 10,000 non-whitespace characters.' })
    return
  }
  const schoolId = resolveSchoolId(actor, request.query.schoolId)
  if (!schoolId) {
    response.status(400).json({ message: 'Provide a valid schoolId for this messaging request.' })
    return
  }

  try {
    const message = await withMessagingSchoolTransaction(actor, schoolId, async (client) => {
      const membership = await client.query(
        `SELECT 1 FROM public.conversation_participants
         WHERE conversation_id = $1 AND school_id = $2
           AND participant_type = $3 AND participant_id = $4`,
        [conversationId, schoolId, actor.type, actor.id],
      )
      if (!membership.rowCount) return null

      const inserted = await client.query(
        `INSERT INTO public.messages
           (conversation_id, school_id, sender_type, sender_id, body)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, sender_type AS "senderType", sender_id AS "senderId",
                   body, created_at AS "createdAt"`,
        [conversationId, schoolId, actor.type, actor.id, parsed.data.body.trim()],
      )
      await client.query(
        'UPDATE public.conversations SET updated_at = NOW() WHERE id = $1 AND school_id = $2',
        [conversationId, schoolId],
      )
      return inserted.rows[0]
    })

    if (!message) {
      response.status(404).json({ message: 'Conversation not found.' })
      return
    }
    response.status(201).json({ message })
  } catch (error) {
    next(error)
  }
})

router.patch('/conversations/:conversationId/state', requireMessagingPermission('messages.manage'), async (request, response, next) => {
  const actor = getActor(response)
  const conversationId = request.params.conversationId
  if (!isUuid(conversationId)) {
    response.status(400).json({ message: 'Conversation ID is invalid.' })
    return
  }
  const parsed = stateSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Provide a valid archived or starred state.' })
    return
  }
  const schoolId = resolveSchoolId(actor, request.query.schoolId)
  if (!schoolId) {
    response.status(400).json({ message: 'Provide a valid schoolId for this messaging request.' })
    return
  }

  try {
    const updated = await withMessagingSchoolTransaction(actor, schoolId, async (client) => {
      const result = await client.query(
        `UPDATE public.conversation_participants
         SET archived_at = CASE WHEN $5::BOOLEAN IS NULL THEN archived_at
                                WHEN $5 THEN COALESCE(archived_at, NOW()) ELSE NULL END,
             starred_at = CASE WHEN $6::BOOLEAN IS NULL THEN starred_at
                               WHEN $6 THEN COALESCE(starred_at, NOW()) ELSE NULL END
         WHERE conversation_id = $1 AND school_id = $2
           AND participant_type = $3 AND participant_id = $4
         RETURNING conversation_id AS "conversationId",
                   archived_at AS "archivedAt", starred_at AS "starredAt"`,
        [
          conversationId,
          schoolId,
          actor.type,
          actor.id,
          parsed.data.archived ?? null,
          parsed.data.starred ?? null,
        ],
      )
      return result.rows[0] ?? null
    })

    if (!updated) {
      response.status(404).json({ message: 'Conversation not found.' })
      return
    }
    response.json({ participant: updated })
  } catch (error) {
    next(error)
  }
})

export default router
