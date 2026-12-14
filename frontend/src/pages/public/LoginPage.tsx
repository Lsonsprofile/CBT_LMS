import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import './StudentRegistrationPage.css'

const LoginPage = () => {
  const [showPassword, setShowPassword] = useState(false)
  const [notice, setNotice] = useState('')

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice(
      'The sign-in service is not connected yet. Your credentials have not been sent and no one has been signed in.',
    )
  }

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
          <p className="student-auth__eyebrow">Welcome back</p>
          <h1 id="login-brand-heading">Your learning, all in one place.</h1>
          <p>Sign in to continue to your school learning environment, teaching tools or administration workspace.</p>
        </div>
        <p className="student-auth__footnote">One account system for students, teachers and school administrators.</p>
      </section>

      <section className="student-auth__form-panel" aria-labelledby="login-heading">
        <div className="student-auth__form-container">
          <header className="student-auth__form-header">
            <p className="student-auth__eyebrow student-auth__eyebrow--dark">Kids Tech Global account</p>
            <h2 id="login-heading">Sign in</h2>
            <p>Enter your email address or username and password.</p>
          </header>

          <form className="student-register-form" onSubmit={handleSubmit}>
            <div className="student-field">
              <label htmlFor="login-identity">Email address or username</label>
              <input id="login-identity" name="identity" type="text" autoComplete="username" maxLength={254} placeholder="Enter your email or username" required />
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

            <p className="student-signin"><Link to="/forgot-password">Forgot password?</Link></p>

            <label className="student-terms">
              <input type="checkbox" name="rememberMe" />
              <span>Remember me on this device</span>
            </label>

            {notice && <p className="student-form-notice" role="alert">{notice}</p>}

            <button className="student-submit" type="submit">Sign in</button>
          </form>

          <p className="student-signin">New student? <Link to="/register">Create a student account</Link></p>
          <p className="student-back-home"><Link to="/">Back to Kids Tech Global</Link></p>
        </div>
      </section>
    </main>
  )
}

export default LoginPage
