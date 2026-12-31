import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import GoogleSignInButton from '../../components/GoogleSignInButton'
import '../public/StudentRegistrationPage.css'

const PlatformAdminLoginPage = () => {
  const navigate = useNavigate()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [email, setEmail] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [notice, setNotice] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [registrationAvailable, setRegistrationAvailable] = useState(false)
  const [showRegistration, setShowRegistration] = useState(false)

  useEffect(() => {
    let active = true
    fetch('/api/platform/auth/registration-status', { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then(async (response) => response.ok ? response.json() as Promise<{ available?: boolean }> : { available: false })
      .then((result) => { if (active) setRegistrationAvailable(result.available === true) })
      .catch(() => { if (active) setRegistrationAvailable(false) })
    return () => { active = false }
  }, [])

  const completeLogin = (result: unknown) => {
    if (typeof result !== 'object' || result === null || !('token' in result) || typeof result.token !== 'string') {
      throw new Error('The sign-in response was invalid.')
    }
    sessionStorage.setItem('kidstech.platform.session', result.token)
    sessionStorage.setItem('kidstech.active.session', 'platform')
    if ('expiresAt' in result && typeof result.expiresAt === 'string') {
      sessionStorage.setItem('kidstech.platform.session.expiresAt', result.expiresAt)
    }
    navigate('/dashboard', { replace: true })
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice('')
    setSubmitting(true)
    try {
      const response = await fetch('/api/platform/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ username: username.trim().toLowerCase(), password }),
      })
      const result: unknown = await response.json()
      if (!response.ok) {
        const message = typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
          ? result.message
          : 'Platform administrator sign-in failed.'
        setNotice(message)
        return
      }
      completeLogin(result)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The sign-in service is unavailable.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleRegistration = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice('')
    setSubmitting(true)
    try {
      const response = await fetch('/api/platform/auth/register-first-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ username: username.trim().toLowerCase(), email: email.trim(), password }),
      })
      const result: unknown = await response.json()
      if (!response.ok) {
        const message = typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
          ? result.message
          : 'Administrator registration failed.'
        setNotice(message)
        if (response.status === 409) {
          setRegistrationAvailable(false)
          setShowRegistration(false)
        }
        return
      }
      setRegistrationAvailable(false)
      setShowRegistration(false)
      setPassword('')
      setNotice('Initial administrator registered. Sign in with the username and password you just created.')
    } catch {
      setNotice('The registration service is unavailable. Try again.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleGoogleLogin = async (credential: string) => {
    setNotice('')
    setSubmitting(true)
    try {
      const response = await fetch('/api/platform/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ googleCredential: credential }),
      })
      const result: unknown = await response.json()
      if (!response.ok) {
        const message = typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
          ? result.message
          : 'Google sign-in failed.'
        setNotice(message)
        return
      }
      completeLogin(result)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Google sign-in is unavailable.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="student-auth">
      <section className="student-auth__brand" aria-labelledby="platform-login-brand">
        <Link className="student-auth__brand-link" to="/" aria-label="Kids Tech Global home">
          <svg className="student-auth__brand-logo" viewBox="0 0 170 56" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Kids Tech Global">
            <text x="0" y="27" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="22" letterSpacing="0.5">
              <tspan fill="#EF4444">K</tspan><tspan fill="#FACC15">I</tspan><tspan fill="#22C55E">D</tspan><tspan fill="#38BDF8">S</tspan><tspan fill="#64748B" dx="4">TECH</tspan>
            </text>
            <text x="16" y="48" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="21" letterSpacing="1.2" fill="#FFFFFF">GLOBAL</text>
          </svg>
        </Link>
        <div className="student-auth__intro">
          <p className="student-auth__eyebrow">Restricted administration access</p>
          <h1 id="platform-login-brand">Kids Tech Global platform control.</h1>
          <p>This sign-in area is reserved for the authorised Platform Administrator.</p>
        </div>
        <p className="student-auth__footnote">Access is monitored and protected by server-side authentication.</p>
      </section>

      <section className="student-auth__form-panel" aria-labelledby="platform-login-heading">
        <div className="student-auth__form-container">
          <header className="student-auth__form-header">
            <h2 id="platform-login-heading">{showRegistration ? 'Register the first Platform Admin' : 'Platform Admin sign in'}</h2>
            <p>{showRegistration ? 'One-time setup: registration closes permanently after this administrator account is created.' : 'Use your Kids Tech username and password, or continue with your linked Google account.'}</p>
          </header>

          {showRegistration ? (
            <form className="student-register-form" onSubmit={handleRegistration}>
              <div className="student-field">
                <label htmlFor="platform-admin-username">Username</label>
                <input id="platform-admin-username" type="text" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+" placeholder="Create administrator username" required />
              </div>
              <div className="student-field">
                <label htmlFor="platform-admin-email">Email (optional)</label>
                <input id="platform-admin-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" maxLength={254} placeholder="Administrator email" />
              </div>
              <div className="student-field">
                <label htmlFor="platform-admin-password">Password (minimum 12 characters)</label>
                <div className="student-password-wrap">
                  <input id="platform-admin-password" type={showPassword ? 'text' : 'password'} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" minLength={12} maxLength={128} placeholder="Create a strong password" required />
                  <button type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>{showPassword ? 'Hide' : 'Show'}</button>
                </div>
              </div>
              {notice && <p className="student-form-notice" role="alert">{notice}</p>}
              <button className="student-submit" type="submit" disabled={submitting || !username.trim() || password.length < 12}>
                {submitting ? 'Registering…' : 'Create the only administrator account'}
              </button>
              <p className="student-back-home"><button type="button" onClick={() => { setShowRegistration(false); setNotice('') }}>Return to sign in</button></p>
            </form>
          ) : (
            <>
              <form className="student-register-form" onSubmit={handleSubmit}>
                <div className="student-field">
                  <label htmlFor="platform-admin-username">Username</label>
                  <input id="platform-admin-username" type="text" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+" placeholder="Enter your administrator username" required />
                </div>
                <div className="student-field">
                  <label htmlFor="platform-admin-password">Password</label>
                  <div className="student-password-wrap">
                    <input id="platform-admin-password" type={showPassword ? 'text' : 'password'} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" maxLength={128} placeholder="Enter your password" required />
                    <button type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>{showPassword ? 'Hide' : 'Show'}</button>
                  </div>
                </div>
                {notice && <p className="student-form-notice" role="alert">{notice}</p>}
                <button className="student-submit" type="submit" disabled={submitting || !username.trim() || !password}>
                  {submitting ? 'Signing in…' : 'Sign in securely'}
                </button>
              </form>
              {registrationAvailable && (
                <p className="student-back-home">
                  <button type="button" onClick={() => { setShowRegistration(true); setNotice(''); setPassword('') }}>Register the first Platform Admin</button>
                </p>
              )}
              <section className="google-signin-section" aria-label="Platform Admin Google sign-in">
                <div className="google-signin-divider"><span>Or</span></div>
                <p className="google-signin-section__label">Continue with your linked Google account</p>
                <GoogleSignInButton onCredential={(credential) => { void handleGoogleLogin(credential) }} />
              </section>
            </>
          )}
          <p className="student-back-home"><Link to="/">Back to Kids Tech Global</Link></p>
        </div>
      </section>
    </main>
  )
}

export default PlatformAdminLoginPage
