import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import GoogleSignInButton from '../../components/GoogleSignInButton'
import './TeacherInvitationAcceptancePage.css'

type Invitation = { first_name: string; last_name: string; email: string; expires_at: string }

const TeacherInvitationAcceptancePage = () => {
  const { token = '' } = useParams()
  const [invitation, setInvitation] = useState<Invitation | null>(null)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void fetch(`/api/platform/teachers/accept/${encodeURIComponent(token)}`, { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json()
        if (!response.ok) throw new Error(data.message ?? 'This invitation is invalid or expired.')
        if (active) setInvitation(data.invitation)
      })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : 'Invitation could not be verified.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [token])

  const acceptInvitation = async (googleCredential: string) => {
    setSubmitting(true); setError('')
    try {
      const response = await fetch(`/api/platform/teachers/accept/${encodeURIComponent(token)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ googleCredential }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.message ?? 'Invitation could not be accepted.')
      setAccepted(true)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Invitation could not be accepted.') }
    finally { setSubmitting(false) }
  }

  return (
    <main className="teacher-invitation">
      <section className="teacher-invitation__card">
        <Link to="/" className="teacher-invitation__brand">KIDS TECH GLOBAL</Link>
        {loading ? <p>Verifying your invitation…</p> : accepted ? <>
          <h1>Teacher account created</h1>
          <p>Your account is active. You can sign in immediately, even though the Platform Admin has not assigned you to a school yet.</p>
          <Link className="teacher-invitation__link" to="/login">Continue to teacher login</Link>
        </> : invitation ? <>
          <p className="teacher-invitation__eyebrow">TEACHER INVITATION</p>
          <h1>Accept your invitation</h1>
          <p>You have been invited to join KidsTech Global as a teacher.</p>
          <dl><div><dt>Name</dt><dd>{invitation.first_name} {invitation.last_name}</dd></div><div><dt>Email</dt><dd>{invitation.email}</dd></div><div><dt>Expires</dt><dd>{new Date(invitation.expires_at).toLocaleString()}</dd></div></dl>
          <p className="teacher-invitation__instruction">Continue with the Google account for <strong>{invitation.email}</strong>. Your teacher account will be created without a school assignment.</p>
          <div className={submitting ? 'is-disabled' : ''}><GoogleSignInButton onCredential={(credential) => { if (!submitting) void acceptInvitation(credential) }} /></div>
          {submitting && <p>Creating your teacher account…</p>}
        </> : <>
          <h1>Invitation unavailable</h1><p>{error || 'This invitation cannot be used.'}</p><Link to="/login">Go to login</Link>
        </>}
        {error && invitation && <p className="teacher-invitation__error" role="alert">{error}</p>}
      </section>
    </main>
  )
}

export default TeacherInvitationAcceptancePage
