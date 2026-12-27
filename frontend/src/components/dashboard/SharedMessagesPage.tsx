import { useEffect, useState, type FormEvent } from 'react'
import './SharedMessagesPage.css'

type MessageFolder = 'inbox' | 'sent' | 'starred' | 'archived'
type DirectoryEntry = { id: string; role: string; name: string }
type ConversationParticipant = { id: string; type: string; name: string }
type Conversation = {
  id: string
  conversationType: 'direct' | 'group'
  title: string | null
  participants: ConversationParticipant[]
  lastMessageBody: string | null
  lastMessageAt: string | null
  lastMessageSenderType: string | null
  lastMessageSenderId: string | null
  unreadCount: number
  starredAt: string | null
  archivedAt: string | null
}
type Message = {
  id: string
  senderType: string
  senderId: string
  body: string
  createdAt: string
}
type SchoolOption = { id: string; name: string; status: string }

type SharedMessagesPageProps = {
  role: string
  token: string
  schoolId?: string
  platformAdmin?: boolean
  currentUserId?: string
  canSend?: boolean
  canManage?: boolean
}

const folders: { id: MessageFolder; label: string; icon: string }[] = [
  { id: 'inbox', label: 'Inbox', icon: '✉' },
  { id: 'sent', label: 'Sent', icon: '↗' },
  { id: 'starred', label: 'Starred', icon: '☆' },
  { id: 'archived', label: 'Archived', icon: '▤' },
]

const withSchoolId = (path: string, platformAdmin: boolean, schoolId: string) => {
  if (!platformAdmin || !schoolId) return path
  return path + (path.includes('?') ? '&' : '?') + 'schoolId=' + encodeURIComponent(schoolId)
}

const readMessage = (data: unknown, fallback: string) => (
  typeof data === 'object' && data !== null && 'message' in data && typeof data.message === 'string'
    ? data.message
    : fallback
)

const SharedMessagesPage = ({ role, token, schoolId = '', platformAdmin = false, currentUserId = '', canSend = false, canManage = false }: SharedMessagesPageProps) => {
  const maySend = platformAdmin || canSend
  const mayManage = platformAdmin || canManage
  const [folder, setFolder] = useState<MessageFolder>('inbox')
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [messages, setMessages] = useState<Message[]>([])
  const [loading, setLoading] = useState(false)
  const [messagesLoading, setMessagesLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [composeOpen, setComposeOpen] = useState(false)
  const [directory, setDirectory] = useState<DirectoryEntry[]>([])
  const [directoryQuery, setDirectoryQuery] = useState('')
  const [directoryLoading, setDirectoryLoading] = useState(false)
  const [selectedRecipients, setSelectedRecipients] = useState<string[]>([])
  const [conversationType, setConversationType] = useState<'direct' | 'group'>('direct')
  const [conversationTitle, setConversationTitle] = useState('')
  const [creating, setCreating] = useState(false)
  const [schools, setSchools] = useState<SchoolOption[]>([])
  const [selectedSchoolId, setSelectedSchoolId] = useState('')
  const [schoolsLoading, setSchoolsLoading] = useState(false)

  const activeSchoolId = platformAdmin ? selectedSchoolId : schoolId
  const visibleConversations = token && activeSchoolId ? conversations : []
  const visibleMessages = token && activeSchoolId && selectedId ? messages : []
  const selectedConversation = visibleConversations.find((conversation) => conversation.id === selectedId) ?? null

  useEffect(() => {
    if (!platformAdmin || !token) return
    const controller = new AbortController()
    const loadSchools = async () => {
      setSchoolsLoading(true)
      try {
        const response = await fetch('/api/platform/schools?limit=100&offset=0&status=active', {
          headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
          cache: 'no-store',
          signal: controller.signal,
        })
        const data: unknown = await response.json()
        if (!response.ok) throw new Error(readMessage(data, 'Active schools could not be loaded.'))
        if (typeof data !== 'object' || data === null || !('schools' in data) || !Array.isArray(data.schools)) {
          throw new Error('The school list response is invalid.')
        }
        const available = data.schools.filter((item): item is SchoolOption =>
          typeof item === 'object' && item !== null &&
          'id' in item && typeof item.id === 'string' &&
          'name' in item && typeof item.name === 'string' &&
          'status' in item && typeof item.status === 'string' && item.status === 'active',
        )
        setSchools(available)
        setSelectedSchoolId((current) => current && available.some((school) => school.id === current)
          ? current
          : available[0]?.id ?? '')
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setError(cause instanceof Error ? cause.message : 'Active schools could not be loaded.')
      } finally {
        if (!controller.signal.aborted) setSchoolsLoading(false)
      }
    }
    void loadSchools()
    return () => controller.abort()
  }, [platformAdmin, token])

  useEffect(() => {
    if (!token || !activeSchoolId) return
    const controller = new AbortController()
    const loadConversations = async () => {
      setLoading(true)
      setError('')
      try {
        const response = await fetch(withSchoolId('/api/messages/conversations?folder=' + folder, platformAdmin, activeSchoolId), {
          headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
          cache: 'no-store',
          signal: controller.signal,
        })
        const data: unknown = await response.json()
        if (!response.ok) throw new Error(readMessage(data, 'Conversations could not be loaded.'))
        if (typeof data !== 'object' || data === null || !('conversations' in data) || !Array.isArray(data.conversations)) {
          throw new Error('The inbox response is invalid.')
        }
        const loaded = data.conversations as Conversation[]
        setConversations(loaded)
        setSelectedId((current) => loaded.some((conversation) => conversation.id === current)
          ? current
          : loaded[0]?.id ?? '')
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setError(cause instanceof Error ? cause.message : 'Conversations could not be loaded.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void loadConversations()
    return () => controller.abort()
  }, [token, activeSchoolId, folder, refresh, platformAdmin])

  useEffect(() => {
    if (!token || !activeSchoolId || !selectedId) return
    const controller = new AbortController()
    const loadMessages = async () => {
      setMessagesLoading(true)
      try {
        const response = await fetch(withSchoolId('/api/messages/conversations/' + encodeURIComponent(selectedId) + '/messages', platformAdmin, activeSchoolId), {
          headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
          cache: 'no-store',
          signal: controller.signal,
        })
        const data: unknown = await response.json()
        if (!response.ok) throw new Error(readMessage(data, 'Messages could not be loaded.'))
        if (typeof data !== 'object' || data === null || !('messages' in data) || !Array.isArray(data.messages)) {
          throw new Error('The conversation response is invalid.')
        }
        setMessages(data.messages as Message[])
        setRefresh((count) => count + 1)
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setError(cause instanceof Error ? cause.message : 'Messages could not be loaded.')
      } finally {
        if (!controller.signal.aborted) setMessagesLoading(false)
      }
    }
    void loadMessages()
    return () => controller.abort()
  }, [token, activeSchoolId, selectedId, platformAdmin])

  useEffect(() => {
    if (!composeOpen || !token || !activeSchoolId) return
    const controller = new AbortController()
    const loadDirectory = async () => {
      setDirectoryLoading(true)
      try {
        const params = new URLSearchParams()
        if (directoryQuery.trim()) params.set('q', directoryQuery.trim())
        if (platformAdmin) params.set('schoolId', activeSchoolId)
        const response = await fetch('/api/messages/directory?' + params.toString(), {
          headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
          cache: 'no-store',
          signal: controller.signal,
        })
        const data: unknown = await response.json()
        if (!response.ok) throw new Error(readMessage(data, 'School members could not be loaded.'))
        if (typeof data !== 'object' || data === null || !('directory' in data) || !Array.isArray(data.directory)) {
          throw new Error('The school directory response is invalid.')
        }
        setDirectory(data.directory as DirectoryEntry[])
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setError(cause instanceof Error ? cause.message : 'School members could not be loaded.')
      } finally {
        if (!controller.signal.aborted) setDirectoryLoading(false)
      }
    }
    const delay = window.setTimeout(() => void loadDirectory(), 180)
    return () => {
      window.clearTimeout(delay)
      controller.abort()
    }
  }, [composeOpen, token, activeSchoolId, directoryQuery, platformAdmin])

  const openComposer = () => {
    setError('')
    setNotice('')
    setSelectedRecipients([])
    setDirectoryQuery('')
    setConversationType('direct')
    setConversationTitle('')
    setComposeOpen(true)
  }

  const toggleRecipient = (id: string) => {
    setSelectedRecipients((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id)
      if (conversationType === 'direct') return [id]
      if (current.length >= 49) return current
      return [...current, id]
    })
  }

  const createConversation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (creating || selectedRecipients.length === 0) return
    if (conversationType === 'group' && selectedRecipients.length < 2) {
      setError('Choose at least two people for a group conversation.')
      return
    }
    setCreating(true)
    setError('')
    try {
      const response = await fetch('/api/messages/conversations', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          participantIds: selectedRecipients,
          conversationType,
          ...(conversationType === 'group' ? { title: conversationTitle.trim() || undefined } : {}),
          ...(platformAdmin ? { schoolId: activeSchoolId } : {}),
        }),
      })
      const data: unknown = await response.json()
      if (!response.ok) throw new Error(readMessage(data, 'The conversation could not be created.'))
      if (typeof data !== 'object' || data === null || !('conversation' in data)
        || typeof data.conversation !== 'object' || data.conversation === null
        || !('id' in data.conversation) || typeof data.conversation.id !== 'string') {
        throw new Error('The conversation service returned an invalid response.')
      }
      setComposeOpen(false)
      setFolder('inbox')
      setSelectedId(data.conversation.id)
      setNotice('Conversation created.')
      setRefresh((count) => count + 1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The conversation could not be created.')
    } finally {
      setCreating(false)
    }
  }

  const sendMessage = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!draft.trim() || !selectedId || sending) return
    setSending(true)
    setError('')
    try {
      const response = await fetch(withSchoolId('/api/messages/conversations/' + encodeURIComponent(selectedId) + '/messages', platformAdmin, activeSchoolId), {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ body: draft.trim() }),
      })
      const data: unknown = await response.json()
      if (!response.ok) throw new Error(readMessage(data, 'Your message could not be sent.'))
      setDraft('')
      const refreshed = await fetch(withSchoolId('/api/messages/conversations/' + encodeURIComponent(selectedId) + '/messages', platformAdmin, activeSchoolId), {
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
        cache: 'no-store',
      })
      const refreshedData: unknown = await refreshed.json()
      if (refreshed.ok && typeof refreshedData === 'object' && refreshedData !== null
        && 'messages' in refreshedData && Array.isArray(refreshedData.messages)) {
        setMessages(refreshedData.messages as Message[])
      }
      setRefresh((count) => count + 1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Your message could not be sent.')
    } finally {
      setSending(false)
    }
  }

  const updateConversation = async (change: { archived?: boolean; starred?: boolean }) => {
    if (!selectedId) return
    setError('')
    try {
      const response = await fetch(withSchoolId('/api/messages/conversations/' + encodeURIComponent(selectedId) + '/state', platformAdmin, activeSchoolId), {
        method: 'PATCH',
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(change),
      })
      const data: unknown = await response.json()
      if (!response.ok) throw new Error(readMessage(data, 'Conversation settings could not be updated.'))
      if (change.archived !== undefined && change.archived) setSelectedId('')
      setRefresh((count) => count + 1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Conversation settings could not be updated.')
    }
  }

  const participantNames = (conversation: Conversation) => (
    conversation.title || conversation.participants.map((participant) => participant.name).join(', ') || 'Conversation'
  )

  if (!token) {
    return <section className="ktg-messages" role="alert"><h1>Messages</h1><p>Your session is unavailable. Sign in again to access messages.</p></section>
  }

  return (
    <section className="ktg-messages" aria-labelledby="ktg-messages-title">
      <header className="ktg-messages__heading">
        <div>
          <p className="ktg-messages__eyebrow">COMMUNICATION</p>
          <h1 id="ktg-messages-title">Messages</h1>
          <p>Secure conversations for your {role.toLowerCase()} account.</p>
        </div>
        {maySend && <button type="button" className="ktg-messages__compose-button" onClick={openComposer} disabled={!activeSchoolId}>
          + New message
        </button>}
      </header>

      {platformAdmin && (
        <label className="ktg-messages__school-picker">
          <span>School workspace</span>
          <select value={selectedSchoolId} onChange={(event) => { setSelectedSchoolId(event.target.value); setSelectedId(''); setMessages([]) }} disabled={schoolsLoading}>
            <option value="">{schoolsLoading ? 'Loading active schools…' : 'Select an active school'}</option>
            {schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}
          </select>
        </label>
      )}
      {!platformAdmin && !schoolId && (
        <p className="ktg-messages__notice" role="status">Messaging becomes available after your account is assigned to an active school.</p>
      )}

      {error && <p className="ktg-messages__error" role="alert">{error}</p>}
      {notice && <p className="ktg-messages__notice" role="status">{notice}</p>}

      {maySend && composeOpen && (
        <form className="ktg-messages__composer-panel" onSubmit={(event) => void createConversation(event)}>
          <div className="ktg-messages__panel-heading">
            <div><h2>Start a conversation</h2><p>Only active members of this school can be added.</p></div>
            <button type="button" className="ktg-messages__quiet-button" onClick={() => setComposeOpen(false)}>Close</button>
          </div>
          <div className="ktg-messages__compose-options">
            <label><span>Conversation type</span>
              <select value={conversationType} onChange={(event) => { setConversationType(event.target.value as 'direct' | 'group'); setSelectedRecipients([]) }}>
                <option value="direct">Direct message</option>
                <option value="group">Group conversation</option>
              </select>
            </label>
            {conversationType === 'group' && <label><span>Group title (optional)</span><input value={conversationTitle} onChange={(event) => setConversationTitle(event.target.value)} maxLength={160} placeholder="e.g. Year 8 announcements" /></label>}
          </div>
          <label className="ktg-messages__directory-search"><span>Find school members</span><input value={directoryQuery} onChange={(event) => setDirectoryQuery(event.target.value)} placeholder="Search by name or username" /></label>
          <div className="ktg-messages__directory" aria-live="polite">
            {directoryLoading ? <p>Loading school members…</p> : directory.length === 0 ? <p>No active members found.</p> : directory.map((person) => (
              <label className="ktg-messages__person" key={person.id}>
                <input type="checkbox" checked={selectedRecipients.includes(person.id)} onChange={() => toggleRecipient(person.id)} />
                <span><strong>{person.name}</strong><small>{person.role.replace('_', ' ')}</small></span>
              </label>
            ))}
          </div>
          <div className="ktg-messages__composer-actions">
            <span>{selectedRecipients.length} recipient{selectedRecipients.length === 1 ? '' : 's'} selected</span>
            <button type="submit" disabled={creating || selectedRecipients.length === 0 || (conversationType === 'group' && selectedRecipients.length < 2)}>
              {creating ? 'Creating…' : 'Create conversation'}
            </button>
          </div>
        </form>
      )}

      <div className="ktg-messages__workspace">
        <aside className="ktg-messages__sidebar" aria-label="Message folders">
          {folders.map((item) => (
            <button type="button" key={item.id} className={'ktg-messages__folder' + (folder === item.id ? ' is-active' : '')} onClick={() => { setFolder(item.id); setSelectedId(''); setMessages([]) }}>
              <span aria-hidden="true">{item.icon}</span><span>{item.label}</span>
              {item.id === 'inbox' && <strong>{visibleConversations.reduce((total, conversation) => total + (conversation.unreadCount || 0), 0) || ''}</strong>}
            </button>
          ))}
          <button type="button" className="ktg-messages__folder ktg-messages__refresh" onClick={() => setRefresh((count) => count + 1)}>↻ Refresh</button>
        </aside>

        <div className="ktg-messages__conversation-list" aria-label="Conversations">
          {loading ? <p className="ktg-messages__list-state">Loading conversations…</p>
            : visibleConversations.length === 0 ? <p className="ktg-messages__list-state">No conversations in this folder.</p>
              : visibleConversations.map((conversation) => (
                <button type="button" key={conversation.id} className={'ktg-messages__conversation' + (selectedId === conversation.id ? ' is-selected' : '')} onClick={() => setSelectedId(conversation.id)}>
                  <span className="ktg-messages__conversation-avatar">{participantNames(conversation).slice(0, 1).toUpperCase()}</span>
                  <span className="ktg-messages__conversation-copy">
                    <strong>{participantNames(conversation)}</strong>
                    <small>{conversation.lastMessageBody || 'No messages yet'}</small>
                    <small>{conversation.lastMessageAt ? new Date(conversation.lastMessageAt).toLocaleString() : 'New conversation'}</small>
                  </span>
                  {conversation.unreadCount > 0 && <span className="ktg-messages__unread">{conversation.unreadCount}</span>}
                </button>
              ))}
        </div>

        <section className="ktg-messages__thread" aria-label="Selected conversation">
          {!selectedConversation ? (
            <div className="ktg-messages__thread-empty"><span aria-hidden="true">✉</span><h2>Select a conversation</h2><p>Choose a conversation to read and reply, or start a new message.</p></div>
          ) : (
            <>
              <header className="ktg-messages__thread-heading">
                <div><h2>{participantNames(selectedConversation)}</h2><p>{selectedConversation.conversationType === 'group' ? 'Group conversation' : 'Direct conversation'}</p></div>
                {mayManage && <div className="ktg-messages__thread-actions">
                  <button type="button" onClick={() => void updateConversation({ starred: !selectedConversation.starredAt })}>{selectedConversation.starredAt ? '★ Unstar' : '☆ Star'}</button>
                  <button type="button" onClick={() => void updateConversation({ archived: !selectedConversation.archivedAt })}>{selectedConversation.archivedAt ? 'Unarchive' : 'Archive'}</button>
                </div>}
              </header>
              <div className="ktg-messages__thread-body" aria-live="polite">
                {messagesLoading ? <p>Loading messages…</p> : visibleMessages.length === 0 ? <p className="ktg-messages__list-state">No messages yet. Send the first message below.</p> : visibleMessages.map((message) => {
                  const ownMessage = message.senderId === currentUserId
                  return <article key={message.id} className={'ktg-messages__bubble' + (ownMessage ? ' is-own' : '')}><p>{message.body}</p><time>{new Date(message.createdAt).toLocaleString()}</time></article>
                })}
              </div>
              {maySend && <form className="ktg-messages__send-form" onSubmit={(event) => void sendMessage(event)}>
                <textarea value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={10000} rows={2} placeholder="Write a message…" aria-label="Message text" />
                <button type="submit" disabled={sending || !draft.trim()}>{sending ? 'Sending…' : 'Send'}</button>
              </form>}
            </>
          )}
        </section>
      </div>
    </section>
  )
}

export default SharedMessagesPage
