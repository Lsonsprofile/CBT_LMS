import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import VerificationCodeInput from '../../components/VerificationCodeInput'
import './StudentRegistrationPage.css'

type SchoolOption = { id: string; name: string }

const ForgotPasswordPage = () => {
  const [schools, setSchools] = useState<SchoolOption[]>([])
  const [schoolsLoading, setSchoolsLoading] = useState(true)
  const [schoolsError, setSchoolsError] = useState('')
  const [notice, setNotice] = useState('')
  const [success, setSuccess] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [resetCode, setResetCode] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    const loadSchools = async () => {
      try {
        const response = await fetch('/api/schools/registration-options', {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        })
        if (!response.ok) throw new Error('School list unavailable.')
        const data: unknown = await response.json()
        if (typeof data !== 'object' || data === null || !('schools' in data) || !Array.isArray(data.schools)) {
          throw new Error('Invalid school list.')
        }
        const options = data.schools.filter(
          (item): item is SchoolOption =>
            typeof item === 'object' && item !== null &&
            'id' in item && typeof item.id === 'string' &&
            'name' in item && typeof item.name === 'string',
        )
        setSchools(options)
        setSchoolsError(options.length ? '' : 'No active schools are available.')
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return
        setSchoolsError('The school list is unavailable. Please try again later.')
      } finally {
        if (!controller.signal.aborted) setSchoolsLoading(false)
      }
    }
    void loadSchools()
    return () => controller.abort()
  }, [])

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice('')
    setSuccess(false)

    const form = event.currentTarget
    const data = new FormData(form)
    const schoolId = String(data.get('schoolId') ?? '')
    const username = String(data.get('username') ?? '').trim()
    const code = String(data.get('code') ?? '').trim()
    const password = String(data.get('password') ?? '')
    const confirmPassword = String(data.get('confirmPassword') ?? '')

    if (!schoolId || !username || !/^\d{10}$/.test(code)) {
      setNotice('Select your school and enter your username and 10-digit reset code.')
      return
    }
    if (password.length < 10 || password.length > 128 || password !== confirmPassword) {
      setNotice('Your new password must contain 10–128 characters, and both password entries must match.')
      return
    }

    setSubmitting(true)
    try {
      const response = await fetch('/api/auth/password-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ schoolId, username, code, password }),
      })
      const result: unknown = await response.json()
      const message =
        typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
          ? result.message
          : 'Password recovery could not be completed.'
      if (!response.ok) {
        setNotice(message)
        return
      }
      setSuccess(true)
      setNotice(message)
      form.reset()
      setResetCode('')
      setShowResetCode(false)
    } catch {
      setNotice('The password recovery service is unavailable. Please try again later.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="student-auth">
      <section className="student-auth__brand" aria-labelledby="recovery-brand-heading">
        <Link className="student-auth__brand-link" to="/" aria-label="Kids Tech Global home">
          <svg className="student-auth__brand-logo" viewBox="0 0 170 56" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Kids Tech Global">
            <text x="0" y="27" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="22" letterSpacing="0.5">
              <tspan fill="#EF4444">K</tspan><tspan fill="#FACC15">I</tspan><tspan fill="#22C55E">D</tspan><tspan fill="#38BDF8">S</tspan><tspan fill="#64748B" dx="4">TECH</tspan>
            </text>
            <text x="16" y="48" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="21" letterSpacing="1.2" fill="#FFFFFF">GLOBAL</text>
          </svg>
        </Link>
        <div className="student-auth__intro">
          <p className="student-auth__eyebrow">Account recovery</p>
          <h1 id="recovery-brand-heading">Get back to learning.</h1>
          <p>Use the one-time reset code supplied by your school administrator to create a new password.</p>
        </div>
        <p className="student-auth__footnote">Reset codes expire after 15 minutes and become invalid immediately after successful use.</p>
      </section>

      <section className="student-auth__form-panel" aria-labelledby="recovery-heading">
        <div className="student-auth__form-container">
          <header className="student-auth__form-header">
            <p className="student-auth__eyebrow student-auth__eyebrow--dark">Secure account recovery</p>
            <h2 id="recovery-heading">Reset your password</h2>
            <p>Ask your school administrator for a reset code before continuing.</p>
          </header>
          <form className="student-register-form" onSubmit={handleSubmit}>
            <div className="student-field">
              <label htmlFor="recovery-school">School</label>
              <select id="recovery-school" name="schoolId" defaultValue="" required disabled={schoolsLoading || schools.length === 0}>
                <option value="" disabled>{schoolsLoading ? 'Loading schools…' : 'Select your school'}</option>
                {schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}
              </select>
              <small role="status">{schoolsError || 'Choose the school connected to your student account.'}</small>
            </div>
            <div className="student-field">
              <label htmlFor="recovery-username">Student username</label>
              <input id="recovery-username" name="username" type="text" autoComplete="username" autoCapitalize="none" maxLength={64} placeholder="Enter your school username" required />
            </div>
            <div className="student-field recovery-code-field">
              <label htmlFor="recovery-code-0">10-digit reset code</label>
              <input type="hidden" name="code" value={resetCode} />
              <VerificationCodeInput
                idPrefix="recovery-code-0"
                length={10}
                value={resetCode}
                onChange={setResetCode}
                label="Ten-digit password reset code"
              />
              <small>The code can only be used once and expires after 15 minutes. Paste the full code into any box.</small>
            </div>
            <div className="student-field">
              <label htmlFor="recovery-password">New password</label>
              <input id="recovery-password" name="password" type="password" autoComplete="new-password" minLength={10} maxLength={128} placeholder="Create a new password" required />
            </div>
            <div className="student-field">
              <label htmlFor="recovery-confirm-password">Confirm new password</label>
              <input id="recovery-confirm-password" name="confirmPassword" type="password" autoComplete="new-password" minLength={10} maxLength={128} placeholder="Enter your new password again" required />
            </div>
            {notice && <p className={`student-form-notice ${success ? 'student-form-notice--success' : ''}`} role="status" aria-live="polite">{notice}</p>}
            <button className="student-submit" type="submit" disabled={submitting || schoolsLoading || schools.length === 0}>
              {submitting ? 'Resetting password…' : 'Reset password'}
            </button>
          </form>
          <p className="student-signin"><Link to="/login">Back to sign in</Link></p>
          <p className="student-back-home"><Link to="/">Back to Kids Tech Global</Link></p>
        </div>
      </section>
    </main>
  )
}

export default ForgotPasswordPage
