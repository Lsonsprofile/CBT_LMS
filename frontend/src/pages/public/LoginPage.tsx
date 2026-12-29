import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import GoogleSignInButton from '../../components/GoogleSignInButton'
import VerificationCodeInput from '../../components/VerificationCodeInput'
import { loginStudent, verifySchoolCode } from '../../services/authService'
import './StudentRegistrationPage.css'
import './AuthPageDesign.css'

type LoginRole = 'student' | 'teacher' | 'school_admin'
type SchoolAdminLoginMethod = 'google' | 'kids_tech'
type TeacherLoginMethod = 'google' | 'kids_tech'

const LoginPage = () => {
  const navigate = useNavigate()
  const [role, setRole] = useState<LoginRole>('student')
  const [step, setStep] = useState<1 | 2>(1)
  const [schoolCode, setSchoolCode] = useState('')
  const [schoolId, setSchoolId] = useState('')
  const [schoolVerifiedName, setSchoolVerifiedName] = useState('')
  const [schoolVerifying, setSchoolVerifying] = useState(false)
  const [schoolAdminLoginMethod, setSchoolAdminLoginMethod] = useState<SchoolAdminLoginMethod>('google')
  const [teacherLoginMethod, setTeacherLoginMethod] = useState<TeacherLoginMethod>('google')
  const [showPassword, setShowPassword] = useState(false)
  const [notice, setNotice] = useState('')
  const [googleNotice, setGoogleNotice] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice('')
    const data = new FormData(event.currentTarget)
    const identity = String(data.get('identity') ?? '').trim()
    const password = String(data.get('password') ?? '')

    if (!identity || !password) {
      setNotice(role === 'student' || (role === 'school_admin' && schoolAdminLoginMethod === 'kids_tech') ? 'Enter your username and password.' : 'Enter your email address and password.')
      return
    }
    if (role === 'student' && !schoolId) {
      setNotice('Enter and verify your six-digit school code.')
      return
    }

    setSubmitting(true)
    try {
      if (role === 'student') {
        const result = await loginStudent({ schoolId, username: identity, password })
        setNotice(result.message)
        if (result.ok) {
          sessionStorage.setItem('kidstech.active.session', 'school')
          navigate('/dashboard', { replace: true })
        }
        return
      }

      const payload = role === 'teacher' ? { identity, password } : { role, identity, password }
      const isTeacherPasswordLogin = role === 'teacher' && teacherLoginMethod === 'kids_tech'

      const response = await fetch(isTeacherPasswordLogin ? '/api/platform/teachers/login' : '/api/auth/login', {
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

      const storageKey = role === 'teacher' ? 'kidstech.teacher.session' : 'kidstech.school.session'
      sessionStorage.setItem(storageKey, resultObject.token)
      sessionStorage.setItem('kidstech.active.session', role === 'teacher' ? 'teacher' : 'school')
      if ('expiresAt' in resultObject && typeof resultObject.expiresAt === 'string') {
        sessionStorage.setItem(`${storageKey}.expiresAt`, resultObject.expiresAt)
      }
      setNotice('Signed in successfully.')
      if (role === 'teacher') navigate('/dashboard', { replace: true })
      if (role === 'school_admin') navigate('/dashboard', { replace: true })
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
      const response = await fetch(role === 'teacher' ? '/api/platform/teachers/login' : '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(role === 'teacher' ? { googleCredential: credential } : { role, googleCredential: credential }),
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
      const storageKey = role === 'teacher' ? 'kidstech.teacher.session' : 'kidstech.school.session'
      sessionStorage.setItem(storageKey, resultObject.token)
      sessionStorage.setItem('kidstech.active.session', role === 'teacher' ? 'teacher' : 'school')
      if ('expiresAt' in resultObject && typeof resultObject.expiresAt === 'string') {
        sessionStorage.setItem(`${storageKey}.expiresAt`, resultObject.expiresAt)
      }
      setGoogleNotice('Signed in successfully.')
      if (role === 'teacher') navigate('/dashboard', { replace: true })
      if (role === 'school_admin') navigate('/dashboard', { replace: true })
    } catch {
      setGoogleNotice('Google sign-in is unavailable. Please try again later.')
    } finally {
      setSubmitting(false)
    }
  }

  const usesUsername = role === 'student' || (role === 'school_admin' && schoolAdminLoginMethod === 'kids_tech')
  const identityLabel = usesUsername ? 'Username' : 'Email address'
  const identityPlaceholder = role === 'student' ? 'Enter your school username' : role === 'school_admin' && schoolAdminLoginMethod === 'kids_tech' ? 'Enter your Keystech username' : 'name@example.com'

  return (
    <main className="student-auth student-auth--login">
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
          <p>Sign in to access student learning or manage your school.</p>
        </div>
        <p className="student-auth__footnote">Select your account type to continue. Students use their school username and password. Teachers accept a Platform Admin invitation and can use Google or an email and password. School Admins can use Google or their Keystech username and password.</p>
      </section>

      <section className="student-auth__form-panel" aria-labelledby="login-heading">
        <div className={`student-auth__form-container student-auth__form-container--step-${step}`}>
          <header className="student-auth__form-header">
            <h2 id="login-heading">{step === 1 ? 'Welcome back' : 'Sign in to your account'}</h2>
            <p>
              {step === 1
                ? role === 'student'
                  ? 'Use your school username and password to continue.'
                  : role === 'teacher' && teacherLoginMethod === 'kids_tech'
                    ? 'Enter the invited email address and the password you created.'
                    : role === 'school_admin' && schoolAdminLoginMethod === 'kids_tech'
                      ? 'Enter the username and password you registered with.'
                      : 'Continue with the Google account linked to your teacher or School Admin profile.'
                : 'Enter your login credentials to continue.'}
            </p>
          </header>

          {step === 1 && (
            <div className="login-step-panel" aria-label="Account selection">
              <fieldset className="account-type-choice">
                <legend>Sign in as</legend>
                <label>
                  <input
                    type="radio"
                    name="role"
                    value="student"
                    checked={role === 'student'}
                    onChange={() => {
                      setRole('student')
                      setNotice('')
                      setGoogleNotice('')
                    }}
                  />
                  <span>Student</span>
                </label>
                <label>
                  <input
                    type="radio"
                    name="role"
                    value="teacher"
                    checked={role === 'teacher'}
                    onChange={() => {
                      setRole('teacher')
                      setNotice('')
                      setGoogleNotice('')
                    }}
                  />
                  <span>Teacher Login</span>
                </label>
                <label>
                  <input
                    type="radio"
                    name="role"
                    value="school_admin"
                    checked={role === 'school_admin'}
                    onChange={() => {
                      setRole('school_admin')
                      setSchoolAdminLoginMethod('google')
                      setNotice('')
                      setGoogleNotice('')
                    }}
                  />
                  <span>School Admin</span>
                </label>
              </fieldset>

              {role === 'student' && (
                <div className="student-field">
                  <label htmlFor="login-school-code">School code</label>
                  <VerificationCodeInput
                    idPrefix="login-school-code"
                    length={6}
                    className="verification-code--login"
                    value={schoolCode}
                    onChange={(value) => {
                      setSchoolCode(value)
                      setSchoolId('')
                      setSchoolVerifiedName('')
                      setNotice('')
                    }}
                    label="Six-digit school code"
                  />
                  <small role="status" aria-live="polite">
                    {schoolVerifiedName ? `Verified: ${schoolVerifiedName}` : 'Enter the six-digit code provided by your school. Select Next to verify it.'}
                  </small>
                </div>
              )}

              {role === 'teacher' && (
                <fieldset className="account-type-choice login-admin-method">
                  <legend>Teacher sign-in method</legend>
                  <label>
                    <input
                      type="radio"
                      name="teacherLoginMethod"
                      value="google"
                      checked={teacherLoginMethod === 'google'}
                      onChange={() => {
                        setTeacherLoginMethod('google')
                        setNotice('')
                        setGoogleNotice('')
                      }}
                    />
                    <span>Continue with Google</span>
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="teacherLoginMethod"
                      value="kids_tech"
                      checked={teacherLoginMethod === 'kids_tech'}
                      onChange={() => {
                        setTeacherLoginMethod('kids_tech')
                        setNotice('')
                        setGoogleNotice('')
                      }}
                    />
                    <span>Use email and password</span>
                  </label>
                </fieldset>
              )}

              {role === 'school_admin' && (
                <fieldset className="account-type-choice login-admin-method">
                  <legend>School Admin sign-in method</legend>
                  <small className="login-admin-method__help">Select the same method you chose during registration. The server verifies that it matches your account.</small>
                  <small className="login-admin-method__help">If you cannot access your original sign-in method, contact Kids Tech Global support for account recovery.</small>
                  <label>
                    <input
                      type="radio"
                      name="schoolAdminLoginMethod"
                      value="google"
                      checked={schoolAdminLoginMethod === 'google'}
                      onChange={() => {
                        setSchoolAdminLoginMethod('google')
                        setNotice('')
                        setGoogleNotice('')
                      }}
                    />
                    <span>Continue with Google</span>
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="schoolAdminLoginMethod"
                      value="kids_tech"
                      checked={schoolAdminLoginMethod === 'kids_tech'}
                      onChange={() => {
                        setSchoolAdminLoginMethod('kids_tech')
                        setNotice('')
                        setGoogleNotice('')
                      }}
                    />
                    <span>Use Keystech authentication</span>
                  </label>
                </fieldset>
              )}

              <button
                className="student-submit login-step-next"
                type="button"
                disabled={role === 'student' && (schoolCode.length !== 6 || schoolVerifying)}
                onClick={async () => {
                  if (role === 'student') {
                    setSchoolVerifying(true)
                    setNotice('')
                    try {
                      const result = await verifySchoolCode(schoolCode)
                      if (!result.ok || !result.schoolId) {
                        setSchoolId('')
                        setSchoolVerifiedName('')
                        setNotice(result.message || 'The school code is invalid. Check it and try again.')
                        return
                      }
                      setSchoolId(result.schoolId)
                      setSchoolVerifiedName(result.schoolName ?? '')
                    } catch {
                      setSchoolId('')
                      setSchoolVerifiedName('')
                      setNotice('School code could not be verified. Try again.')
                      return
                    } finally {
                      setSchoolVerifying(false)
                    }
                  }
                  setNotice('')
                  setGoogleNotice('')
                  setStep(2)
                }}
              >
                {role === 'student' && schoolVerifying ? 'Verifying…' : <>Next <span aria-hidden="true">→</span></>}
              </button>
              {notice && (
                <p className="student-form-notice" role="status" aria-live="polite">
                  {notice}
                </p>
              )}
            </div>
          )}

          {step === 2 && (
            <>
              {(role === 'student' || (role === 'teacher' && teacherLoginMethod === 'kids_tech') || (role === 'school_admin' && schoolAdminLoginMethod === 'kids_tech')) && (
                <form className="student-register-form login-credentials-form" onSubmit={handleSubmit}>
                  <div className="student-field">
                    <label htmlFor="login-identity">{identityLabel}</label>
                    <input
                      id="login-identity"
                      name="identity"
                      type={usesUsername ? 'text' : 'email'}
                      autoComplete="username"
                      autoCapitalize="none"
                      maxLength={254}
                      placeholder={identityPlaceholder}
                      required
                    />
                  </div>

                  <div className="student-field">
                    <label htmlFor="login-password">Password</label>
                    <div className="student-password-wrap">
                      <input
                        id="login-password"
                        name="password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        maxLength={128}
                        placeholder="Enter your password"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((visible) => !visible)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        aria-pressed={showPassword}
                      >
                        {showPassword ? 'Hide' : 'Show'}
                      </button>
                    </div>
                  </div>

                  {role === 'student' && (
                    <p className="student-signin login-forgot-password">
                      <Link to="/forgot-password">Forgot password?</Link>
                    </p>
                  )}

                  {notice && (
                    <p
                      className={`student-form-notice ${notice === 'Signed in successfully.' ? 'student-form-notice--success' : ''}`}
                      role="status"
                      aria-live="polite"
                    >
                      {notice}
                    </p>
                  )}

                  <button className="student-submit" type="submit" disabled={submitting}>
                    {submitting ? 'Please wait…' : 'Log in'}
                  </button>
                </form>
              )}

              {role !== 'student' && (role === 'teacher' ? teacherLoginMethod === 'google' : schoolAdminLoginMethod === 'google') && (
                <section className="google-signin-section" aria-label="Staff Google sign-in">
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

              <div className="login-step-footer">
                <button
                  className="student-submit student-submit--secondary"
                  type="button"
                  onClick={() => {
                    setNotice('')
                    setGoogleNotice('')
                    setStep(1)
                  }}
                  disabled={submitting}
                >
                  <span aria-hidden="true">←</span> Previous
                </button>
                <div className="login-step-footer__links">
                  {role === 'teacher' ? <p className="student-signin">Teacher accounts are created through invitations sent by the Platform Admin.</p> : <p className="student-signin">New to Kids Tech Global? <Link to="/register">Create an account</Link></p>}
                  <p className="student-back-home"><Link to="/">Back to home page</Link></p>
                </div>
              </div>
            </>
          )}
        </div>
      </section>

      <footer className="student-auth__footer">
        <p>© 2026 Kids Tech Global. All rights reserved.</p>
      </footer>
    </main>
  )
}

export default LoginPage
