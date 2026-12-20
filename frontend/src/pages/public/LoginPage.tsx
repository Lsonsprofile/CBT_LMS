import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import GoogleSignInButton from '../../components/GoogleSignInButton'
import './StudentRegistrationPage.css'

type SchoolOption = { id: string; name: string }
type LoginRole = 'student' | 'teacher' | 'school_admin' | 'platform_admin'
type SchoolAdminLoginMethod = 'google' | 'kids_tech'

const LoginPage = () => {
  const navigate = useNavigate()
  const [role, setRole] = useState<LoginRole>('student')
  const [schoolAdminLoginMethod, setSchoolAdminLoginMethod] = useState<SchoolAdminLoginMethod>('google')
  const [schools, setSchools] = useState<SchoolOption[]>([])
  const [schoolsLoading, setSchoolsLoading] = useState(true)
  const [schoolError, setSchoolError] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [notice, setNotice] = useState('')
  const [googleNotice, setGoogleNotice] = useState('')
  const [submitting, setSubmitting] = useState(false)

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
        setSchoolError(options.length ? '' : 'No schools are available.')
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return
        setSchoolError('The school list is unavailable. Please try again later.')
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
    const data = new FormData(event.currentTarget)
    const identity = String(data.get('identity') ?? '').trim()
    const password = String(data.get('password') ?? '')
    const schoolId = String(data.get('schoolId') ?? '')

    if (!identity || !password) {
      setNotice(role === 'student' || (role === 'school_admin' && schoolAdminLoginMethod === 'kids_tech') ? 'Enter your username and password.' : 'Enter your email address and password.')
      return
    }
    if (role === 'student' && !schoolId) {
      setNotice('Select your school.')
      return
    }

    setSubmitting(true)
    try {
      const platformLogin = role === 'platform_admin'
      const endpoint = platformLogin ? '/api/platform/auth/login' : '/api/auth/login'
      const payload = platformLogin
        ? { email: identity, password }
        : role === 'student'
          ? { schoolId, role, identity, password }
          : { role, identity, password }

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      })
      const result: unknown = await response.json()
      const resultObject = typeof result === 'object' && result !== null ? result : {}
      const message = 'message' in resultObject && typeof resultObject.message === 'string'
        ? resultObject.message
        : 'Sign-in could not be completed.'

      if (!response.ok || !('token' in resultObject) || typeof resultObject.token !== 'string') {
        setNotice(message)
        return
      }

      const storageKey = platformLogin ? 'kidstech.platform.session' : 'kidstech.school.session'
      sessionStorage.setItem(storageKey, resultObject.token)
      if ('expiresAt' in resultObject && typeof resultObject.expiresAt === 'string') {
        sessionStorage.setItem(`${storageKey}.expiresAt`, resultObject.expiresAt)
      }
      if (platformLogin) {
        navigate('/platform-admin', { replace: true })
        return
      }
      setNotice('Signed in successfully.')
    } catch {
      setNotice('The sign-in service is unavailable. Please try again later.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleGoogleLogin = async (credential: string) => {
    setGoogleNotice('')
    setSubmitting(true)
    try {
      const platformLogin = role === 'platform_admin'
      const response = await fetch(platformLogin ? '/api/platform/auth/login' : '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(platformLogin ? { googleCredential: credential } : { role, googleCredential: credential }),
      })
      const result: unknown = await response.json()
      const resultObject = typeof result === 'object' && result !== null ? result : {}
      const message = 'message' in resultObject && typeof resultObject.message === 'string'
        ? resultObject.message
        : 'Google sign-in could not be completed.'
      if (!response.ok || !('token' in resultObject) || typeof resultObject.token !== 'string') {
        setGoogleNotice(message)
        return
      }
      const storageKey = platformLogin ? 'kidstech.platform.session' : 'kidstech.school.session'
      sessionStorage.setItem(storageKey, resultObject.token)
      if ('expiresAt' in resultObject && typeof resultObject.expiresAt === 'string') {
        sessionStorage.setItem(`${storageKey}.expiresAt`, resultObject.expiresAt)
      }
      if (platformLogin) {
        navigate('/platform-admin', { replace: true })
        return
      }
      setGoogleNotice('Signed in successfully.')
    } catch {
      setGoogleNotice('Google sign-in is unavailable. Please try again later.')
    } finally {
      setSubmitting(false)
    }
  }

  const usesUsername = role === 'student' || (role === 'school_admin' && schoolAdminLoginMethod === 'kids_tech')
  const identityLabel = usesUsername ? 'Username' : 'Email address'
  const identityPlaceholder = role === 'student' ? 'Enter your school username' : role === 'school_admin' && schoolAdminLoginMethod === 'kids_tech' ? 'Enter your Kids Tech username' : 'name@example.com'

  return (
    <main className="student-auth">
      <section className="student-auth__brand" aria-labelledby="login-brand-heading">
        <Link className="student-auth__brand-link" to="/" aria-label="Kids Tech Global home">
          <svg className="student-auth__brand-logo" viewBox="0 0 170 56" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Kids Tech Global">
            <text x="0" y="27" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="22" letterSpacing="0.5">
              <tspan fill="#EF4444">K</tspan><tspan fill="#FACC15">I</tspan><tspan fill="#22C55E">D</tspan><tspan fill="#38BDF8">S</tspan><tspan fill="#64748B" dx="4">TECH</tspan>
            </text>
            <text x="16" y="48" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="21" letterSpacing="1.2" fill="#FFFFFF">GLOBAL</text>
          </svg>
        </Link>
        <div className="student-auth__intro">
          <p className="student-auth__eyebrow">Kids Tech Global CBT portal</p>
          <h1 id="login-brand-heading">Your learning and assessments, all in one place.</h1>
          <p>Sign in to access student learning, manage a school, or access Kids Tech website administration and staff tools.</p>
        </div>
        <p className="student-auth__footnote">Select your account type to continue. Students use their school username and password. Teachers use Google. School Admins can use Google or their Kids Tech username and password.</p>
      </section>

      <section className="student-auth__form-panel" aria-labelledby="login-heading">
        <div className="student-auth__form-container">
          <header className="student-auth__form-header">
            <h2 id="login-heading">Welcome back</h2>
            <p>{role === 'student' ? 'Use your school username and password to continue.' : role === 'platform_admin' ? 'Use your platform administrator credentials or continue with Google.' : role === 'school_admin' && schoolAdminLoginMethod === 'kids_tech' ? 'Enter the username and password you registered with.' : 'Continue with the Google account linked to your approved staff profile.'}</p>
          </header>

          <fieldset className="account-type-choice">
            <legend>Sign in as</legend>
            <label>
              <input type="radio" name="role" value="student" checked={role === 'student'} onChange={() => { setRole('student'); setNotice('') }} />
              <span>Student</span>
            </label>
            <label>
              <input type="radio" name="role" value="teacher" checked={role === 'teacher'} onChange={() => { setRole('teacher'); setNotice(''); setGoogleNotice('') }} />
              <span>Teacher Login</span>
            </label>
            <label>
              <input type="radio" name="role" value="school_admin" checked={role === 'school_admin'} onChange={() => { setRole('school_admin'); setSchoolAdminLoginMethod('google'); setNotice(''); setGoogleNotice('') }} />
              <span>School Admin</span>
            </label>
            <label>
              <input type="radio" name="role" value="platform_admin" checked={role === 'platform_admin'} onChange={() => { setRole('platform_admin'); setNotice(''); setGoogleNotice('') }} />
              <span>Kids Tech Login</span>
            </label>
          </fieldset>

          {role === 'school_admin' && (
            <fieldset className="account-type-choice">
              <legend>School Admin sign-in method</legend>
              <label>
                <input type="radio" name="schoolAdminLoginMethod" value="google" checked={schoolAdminLoginMethod === 'google'} onChange={() => { setSchoolAdminLoginMethod('google'); setNotice(''); setGoogleNotice('') }} />
                <span>Continue with Google</span>
              </label>
              <label>
                <input type="radio" name="schoolAdminLoginMethod" value="kids_tech" checked={schoolAdminLoginMethod === 'kids_tech'} onChange={() => { setSchoolAdminLoginMethod('kids_tech'); setNotice(''); setGoogleNotice('') }} />
                <span>Use Kids Tech account</span>
              </label>
            </fieldset>
          )}

          {(role === 'student' || role === 'platform_admin' || (role === 'school_admin' && schoolAdminLoginMethod === 'kids_tech')) && (
          <form className="student-register-form" onSubmit={handleSubmit}>
            {role === 'student' && (
              <div className="student-field">
                <label htmlFor="login-school">School</label>
                <select id="login-school" name="schoolId" defaultValue="" required disabled={schoolsLoading || schools.length === 0}>
                  <option value="" disabled>{schoolsLoading ? 'Loading schools…' : 'Select your school'}</option>
                  {schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}
                </select>
                <small role="status">{schoolError || 'Choose the school linked to your student account.'}</small>
              </div>
            )}

            <div className="student-field">
              <label htmlFor="login-identity">{identityLabel}</label>
              <input id="login-identity" name="identity" type={usesUsername ? 'text' : 'email'} autoComplete="username" autoCapitalize="none" maxLength={254} placeholder={identityPlaceholder} required />
            </div>

            <div className="student-field">
              <label htmlFor="login-password">Password</label>
              <div className="student-password-wrap">
                <input id="login-password" name="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" maxLength={128} placeholder="Enter your password" required />
                <button type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>

            {role === 'student' && <p className="student-signin"><Link to="/forgot-password">Forgot password?</Link></p>}

            {notice && (
              <p
                className={`student-form-notice ${notice === 'Signed in successfully.' ? 'student-form-notice--success' : ''}`}
                role="status"
                aria-live="polite"
              >
                {notice}
              </p>
            )}

            <button className="student-submit" type="submit" disabled={submitting || (role === 'student' && (schoolsLoading || schools.length === 0))}>
              {submitting ? 'Logging in…' : 'Log in'}
            </button>
          </form>
          )}

          {role !== 'student' && (role !== 'school_admin' || schoolAdminLoginMethod === 'google') && (
            <section className="google-signin-section" aria-label="Staff Google sign-in">
              {role === 'platform_admin' && <div className="google-signin-divider"><span>Or</span></div>}
              <p className="google-signin-section__label">Log in with your signed-in Google account</p>
              <GoogleSignInButton onCredential={(credential) => { void handleGoogleLogin(credential) }} />
              {googleNotice && (
                <p
                  className={`student-form-notice ${googleNotice === 'Signed in successfully.' ? 'student-form-notice--success' : ''}`}
                  role="status"
                  aria-live="polite"
                >
                  {googleNotice}
                </p>
              )}
              <small>Use the Google account associated with your approved staff profile.</small>
            </section>
          )}

          <p className="student-signin">New to Kids Tech Global? <Link to="/register">Create an account</Link></p>
          <p className="student-back-home"><Link to="/">Back to home page</Link></p>
        </div>
      </section>
    </main>
  )
}

export default LoginPage
