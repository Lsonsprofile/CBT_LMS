import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, Navigate } from 'react-router-dom'
import './TeacherManagement.css'

const TeacherRegistrationPage = () => {
  const [checking, setChecking] = useState(true)
  const [authorized, setAuthorized] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState('')
  const [sending, setSending] = useState(false)
  const [invitationUrl, setInvitationUrl] = useState('')
  const [linkCopied, setLinkCopied] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const verifyAdmin = async () => {
      const sessionToken = sessionStorage.getItem('kidstech.platform.session')
      const expiresAt = sessionStorage.getItem('kidstech.platform.session.expiresAt')
      if (!sessionToken || (expiresAt && Date.parse(expiresAt) <= Date.now())) {
        sessionStorage.removeItem('kidstech.platform.session')
        sessionStorage.removeItem('kidstech.platform.session.expiresAt')
        setChecking(false)
        return
      }
      try {
        const response = await fetch('/api/platform/auth/me', {
          headers: { Accept: 'application/json', Authorization: `Bearer ${sessionToken}` },
          cache: 'no-store',
          signal: controller.signal,
        })
        if (response.status === 401 || response.status === 403) {
          sessionStorage.removeItem('kidstech.platform.session')
          sessionStorage.removeItem('kidstech.platform.session.expiresAt')
          return
        }
        if (!response.ok) throw new Error('Your administrator session could not be verified.')
        setAuthorized(true)
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setError(cause instanceof Error ? cause.message : 'Unable to verify administrator access.')
      } finally {
        if (!controller.signal.aborted) setChecking(false)
      }
    }
    void verifyAdmin()
    return () => controller.abort()
  }, [])

  const sendInvitation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSending(true)
    setError('')
    setNotice('')
    setInvitationUrl('')
    setLinkCopied(false)
    try {
      const sessionToken = sessionStorage.getItem('kidstech.platform.session') ?? ''
      const response = await fetch('/api/platform/teachers/invitations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ firstName, lastName, email }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.message ?? 'Teacher invitation could not be created.')
      setNotice(result.message ?? 'Teacher invitation created.')
      setInvitationUrl(typeof result.invitationUrl === 'string' ? result.invitationUrl : '')
      setFirstName('')
      setLastName('')
      setEmail('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Teacher invitation could not be sent.')
    } finally {
      setSending(false)
    }
  }

  if (checking) {
    return <main className="platform-admin__auth-state"><section className="platform-admin__auth-card"><p>Verifying administrator access…</p></section></main>
  }
  if (!authorized) return <Navigate to="/ktg-control-room" replace />

  return (
    <main className="platform-admin__auth-state">
      <section className="platform-admin__auth-card teacher-registration-page">
        <Link className="platform-admin__brand" to="/ktg-control-room/dashboard" aria-label="Kids Tech Global Platform Admin dashboard">
          <img className="platform-admin__home-logo" src="/images/kidstech-logo.png" alt="Kids Tech Global" />
        </Link>
        <p className="platform-admin__eyebrow">PLATFORM ADMINISTRATION</p>
        <h1>Teacher Registration</h1>
        <p>Invite a teacher to create a KidsTech Global account. The teacher will remain unassigned until a school and teaching responsibilities are assigned.</p>
        {notice && <p className="teacher-management__notice" role="status">{notice}</p>}
        {error && <p className="teacher-management__error" role="alert">{error}</p>}
        {invitationUrl && (
          <section aria-label="Secure teacher registration link">
            <h2>Secure registration link</h2>
            <p>Share this one-time link with the invited teacher. It expires after 7 days.</p>
            <p><a href={invitationUrl}>{invitationUrl}</a></p>
            <button type="button" onClick={() => {
              void navigator.clipboard.writeText(invitationUrl).then(() => setLinkCopied(true)).catch(() => setError('The link could not be copied. Select and copy the link above.'))
            }}>{linkCopied ? 'Link copied' : 'Copy registration link'}</button>
          </section>
        )}
        <form className="teacher-registration-page__form" onSubmit={(event) => void sendInvitation(event)}>
          <label>First name<input value={firstName} onChange={(event) => setFirstName(event.target.value)} maxLength={80} autoComplete="given-name" required /></label>
          <label>Last name<input value={lastName} onChange={(event) => setLastName(event.target.value)} maxLength={80} autoComplete="family-name" required /></label>
          <label>Email address<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} autoComplete="email" required /></label>
          <button type="submit" disabled={sending}>{sending ? 'Sending invitation…' : 'Send teacher invitation'}</button>
        </form>
        <p className="teacher-registration-page__note">Invitation links expire after 7 days and can only be accepted once. Email delivery requires the backend SMTP settings to be configured.</p>
        <Link className="teacher-registration-page__back" to="/ktg-control-room/dashboard">Return to Platform Admin</Link>
      </section>
    </main>
  )
}

export default TeacherRegistrationPage
