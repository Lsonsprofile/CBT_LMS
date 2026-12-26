import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import GoogleSignInButton from '../../components/GoogleSignInButton'
import { loginStudent, verifySchoolCode, verifyStudentPin } from '../../services/authService'
import './StudentRegistrationPage.css'
import './AuthPageDesign.css'

type LoginRole = 'student' | 'teacher' | 'school_admin'
type SchoolAdminLoginMethod = 'google' | 'kids_tech'

const LoginPage = () => {
  const navigate = useNavigate()
  const [role, setRole] = useState<LoginRole>('student')
  const [step, setStep] = useState<1 | 2>(1)
  const [schoolCode, setSchoolCode] = useState('')
  const [schoolId, setSchoolId] = useState('')
  const [schoolVerifiedName, setSchoolVerifiedName] = useState('')
  const [schoolVerifying, setSchoolVerifying] = useState(false)
  const schoolCodeInputs = useRef<Array<HTMLInputElement | null>>([])
  const [schoolAdminLoginMethod, setSchoolAdminLoginMethod] = useState<SchoolAdminLoginMethod>('google')
  const [showPassword, setShowPassword] = useState(false)
  const [showSchoolCode, setShowSchoolCode] = useState(false)
  const [showStudentPin, setShowStudentPin] = useState(false)
  const [showIssuedStudentPin, setShowIssuedStudentPin] = useState(false)
  const [notice, setNotice] = useState('')
  const [googleNotice, setGoogleNotice] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [studentPinChallenge, setStudentPinChallenge] = useState('')
  const [studentPin, setStudentPin] = useState('')
  const [issuedStudentPin, setIssuedStudentPin] = useState('')

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice('')
    const data = new FormData(event.currentTarget)
    const identity = String(data.get('identity') ?? '').trim()
    const password = String(data.get('password') ?? '')

    if (!(role === 'student' && studentPinChallenge) && (!identity || !password)) {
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
        if (studentPinChallenge) {
          const pinResult = await verifyStudentPin({
            schoolId,
            challengeToken: studentPinChallenge,
            pin: String(data.get('studentPin') ?? '').trim(),
          })
          setNotice(pinResult.message)
          if (pinResult.ok) navigate('/student/dashboard', { replace: true })
          return
        }
        const result = await loginStudent({ schoolId, username: identity, password })
        setNotice(result.message)
        if (result.requiresPin && result.challengeToken) {
          setStudentPinChallenge(result.challengeToken)
          setStudentPin('')
          return
        }
        if (result.studentPin) {
          setIssuedStudentPin(result.studentPin)
          return
        }
        if (result.ok) navigate('/student/dashboard', { replace: true })
        return
      }

      const payload = { role, identity, password }

      const response = await fetch('/api/auth/login', {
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

      const storageKey = 'kidstech.school.session'
      sessionStorage.setItem(storageKey, resultObject.token)
      if ('expiresAt' in resultObject && typeof resultObject.expiresAt === 'string') {
        sessionStorage.setItem(`${storageKey}.expiresAt`, resultObject.expiresAt)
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
      if ('expiresAt' in resultObject && typeof resultObject.expiresAt === 'string') {
        sessionStorage.setItem(`${storageKey}.expiresAt`, resultObject.expiresAt)
      }
      setGoogleNotice('Signed in successfully.')
      if (role === 'teacher') navigate('/teacher/dashboard', { replace: true })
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
        <p className="student-auth__footnote">Select your account type to continue. Students use their school username and password. Teachers accept a Platform Admin invitation and use Google. School Admins can use Google or their Kids Tech username and password.</p>
      </section>

      <section className="student-auth__form-panel" aria-labelledby="login-heading">
        <div className={`student-auth__form-container student-auth__form-container--step-${step}`}>
          <header className="student-auth__form-header">
            <h2 id="login-heading">{step === 1 ? 'Welcome back' : 'Sign in to your account'}</h2>
            <p>
              {step === 1
                ? role === 'student'
                  ? 'Use your school username and password to continue.'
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
                      setStudentPinChallenge('')
                      setStudentPin('')
                      setIssuedStudentPin('')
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
                      setIssuedStudentPin('')
                      setStudentPinChallenge('')
                      setStudentPin('')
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
                      setIssuedStudentPin('')
                      setStudentPinChallenge('')
                      setStudentPin('')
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
                  <div
                    className="login-school-code-inputs"
                    role="group"
                    aria-label="Six-digit school code"
                    onPaste={(event) => {
                      const pasted = event.clipboardData.getData('text').replace(/\\D/g, '').slice(0, 6)
                      if (!pasted) return
                      event.preventDefault()
                      setSchoolCode(pasted)
                      setSchoolId('')
                      setSchoolVerifiedName('')
                      setNotice('')
                      schoolCodeInputs.current[Math.min(pasted.length, 5)]?.focus()
                    }}
                  >
                    {Array.from({ length: 6 }, (_, index) => {
                      const digitInput = (
                        <input
                          ref={(element) => { schoolCodeInputs.current[index] = element }}
                          id={index === 0 ? 'login-school-code' : undefined}
                          type={showSchoolCode ? 'text' : 'password'}
                          inputMode="numeric"
                          autoComplete={index === 0 ? 'one-time-code' : 'off'}
                          pattern="[0-9]"
                          maxLength={1}
                          value={schoolCode[index] ?? ''}
                          aria-label={`School code digit ${index + 1}`}
                          onChange={(event) => {
                            const digit = event.target.value.replace(/\\D/g, '').slice(-1)
                            const next = schoolCode.split('')
                            next[index] = digit
                            const updated = next.join('').slice(0, 6)
                            setSchoolCode(updated)
                            setSchoolId('')
                            setSchoolVerifiedName('')
                            setNotice('')
                            if (digit && index < 5) schoolCodeInputs.current[index + 1]?.focus()
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Backspace' && !schoolCode[index] && index > 0) {
                              schoolCodeInputs.current[index - 1]?.focus()
                            } else if (event.key === 'ArrowLeft' && index > 0) {
                              event.preventDefault()
                              schoolCodeInputs.current[index - 1]?.focus()
                            } else if (event.key === 'ArrowRight' && index < 5) {
                              event.preventDefault()
                              schoolCodeInputs.current[index + 1]?.focus()
                            }
                          }}
                          required
                        />
                      )
                      return index === 5 ? (
                        <div className="login-school-code-last-cell" key={index}>
                          {digitInput}
                          <button
                            className="login-code-visibility login-school-code-toggle"
                            type="button"
                            onClick={() => setShowSchoolCode((visible) => !visible)}
                            aria-label={showSchoolCode ? 'Hide school code' : 'Show school code'}
                            aria-pressed={showSchoolCode}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                              <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
                              <circle cx="12" cy="12" r="3" />
                              {showSchoolCode ? <path d="M3 3l18 18" /> : null}
                            </svg>
                          </button>
                        </div>
                      ) : <React.Fragment key={index}>{digitInput}</React.Fragment>
                    })}
                  </div>
                  <button
                    className="student-submit"
                    type="button"
                    disabled={schoolCode.length !== 6 || schoolVerifying}
                    onClick={async () => {
                      setSchoolVerifying(true)
                      setNotice('')
                      try {
                        const result = await verifySchoolCode(schoolCode)
                        if (result.ok && result.schoolId) {
                          setSchoolId(result.schoolId)
                          setSchoolVerifiedName(result.schoolName ?? '')
                          setNotice(result.message)
                        } else {
                          setSchoolId('')
                          setSchoolVerifiedName('')
                          setNotice(result.message)
                        }
                      } catch {
                        setSchoolId('')
                        setSchoolVerifiedName('')
                        setNotice('School code could not be verified. Try again.')
                      } finally {
                        setSchoolVerifying(false)
                      }
                    }}
                  >
                    {schoolVerifying ? 'Verifying…' : 'Verify school code'}
                  </button>
                  <small role="status">
                    {schoolVerifiedName ? `Verified: ${schoolVerifiedName}` : 'Enter the six-digit code provided by your school, then verify it.'}
                  </small>
                </div>
              )}

              {role === 'school_admin' && (
                <fieldset className="account-type-choice login-admin-method">
                  <legend>School Admin sign-in method</legend>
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
                    <span>Use Kids Tech account</span>
                  </label>
                </fieldset>
              )}

              <button
                className="student-submit login-step-next"
                type="button"
                disabled={role === 'student' && !schoolId}
                onClick={() => {
                  if (role === 'student' && !schoolId) {
                    setNotice('Enter and verify your six-digit school code.')
                    return
                  }
                  setNotice('')
                  setGoogleNotice('')
                  setStep(2)
                }}
              >
                Next <span aria-hidden="true">→</span>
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
              {(role === 'student' || (role === 'school_admin' && schoolAdminLoginMethod === 'kids_tech')) && (
                <form className="student-register-form login-credentials-form" onSubmit={handleSubmit}>
                  {role === 'student' && studentPinChallenge ? (
                    <div className="student-field">
                      <label htmlFor="login-student-pin">Student PIN</label>
                      <div className="login-secret-field">
                      <input
                        id="login-student-pin"
                        name="studentPin"
                        type={showStudentPin ? 'text' : 'password'}
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9]{6}"
                        maxLength={6}
                        value={studentPin}
                        onChange={(event) => setStudentPin(event.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="Enter your 6-digit Student PIN"
                        required
                      />
                      <button className="login-code-visibility" type="button" onClick={() => setShowStudentPin((visible) => !visible)} aria-label={showStudentPin ? 'Hide Student PIN' : 'Show Student PIN'} aria-pressed={showStudentPin}>
                        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
                      <circle cx="12" cy="12" r="3" />
                      {showStudentPin ? <path d="M3 3l18 18" /> : null}
                    </svg>
                        {showStudentPin ? 'Hide' : 'Show'}
                      </button>
                      </div>
                      <small>This device is not recognised. Enter your Student PIN to continue. A verified device will be remembered for 30 days.</small>
                    </div>
                  ) : (
                    <>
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
                    </>
                  )}

                  {role === 'student' && !studentPinChallenge && (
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

                  {role === 'student' && issuedStudentPin && (
                    <div className="student-form-notice login-issued-pin" role="status">
                      <span>Your Student PIN was created. Save it securely; it will only be shown once.</span>
                      <div className="login-issued-pin__value">
                        <strong>{showIssuedStudentPin ? issuedStudentPin : '••••••'}</strong>
                        <button className="login-code-visibility" type="button" onClick={() => setShowIssuedStudentPin((visible) => !visible)} aria-label={showIssuedStudentPin ? 'Hide Student PIN' : 'Show Student PIN'} aria-pressed={showIssuedStudentPin}>
                          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
                      <circle cx="12" cy="12" r="3" />
                      {showIssuedStudentPin ? <path d="M3 3l18 18" /> : null}
                    </svg>
                          {showIssuedStudentPin ? 'Hide' : 'Show'}
                        </button>
                      </div>
                    </div>
                  )}
                  {role === 'student' && issuedStudentPin ? (
                    <button className="student-submit" type="button" onClick={() => navigate('/student/dashboard', { replace: true })}>
                      Continue to student dashboard
                    </button>
                  ) : (
                    <button className="student-submit" type="submit" disabled={submitting || (role === 'student' && studentPinChallenge ? studentPin.length !== 6 : false)}>
                      {submitting ? 'Please wait…' : studentPinChallenge ? 'Verify Student PIN' : 'Log in'}
                    </button>
                  )}
                </form>
              )}

              {role !== 'student' && (role !== 'school_admin' || schoolAdminLoginMethod === 'google') && (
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
                    setStudentPinChallenge('')
                    setStudentPin('')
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
