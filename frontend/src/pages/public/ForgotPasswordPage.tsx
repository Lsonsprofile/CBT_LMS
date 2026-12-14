import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import './StudentRegistrationPage.css'

const ForgotPasswordPage = () => {
  const [notice, setNotice] = useState('')

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice('Password recovery is not connected yet. No recovery request has been sent.')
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
          <p>Use the email address or username connected to your Kids Tech Global account.</p>
        </div>
        <p className="student-auth__footnote">Your password is never displayed or sent back to you.</p>
      </section>

      <section className="student-auth__form-panel" aria-labelledby="recovery-heading">
        <div className="student-auth__form-container">
          <header className="student-auth__form-header">
            <p className="student-auth__eyebrow student-auth__eyebrow--dark">Secure account recovery</p>
            <h2 id="recovery-heading">Forgot password?</h2>
            <p>Enter your email address or username to begin recovery.</p>
          </header>
          <form className="student-register-form" onSubmit={handleSubmit}>
            <div className="student-field">
              <label htmlFor="recovery-identity">Email address or username</label>
              <input id="recovery-identity" name="identity" type="text" autoComplete="username" maxLength={254} placeholder="Enter your email or username" required />
            </div>
            {notice && <p className="student-form-notice" role="status">{notice}</p>}
            <button className="student-submit" type="submit">Continue</button>
          </form>
          <p className="student-signin"><Link to="/login">Back to sign in</Link></p>
          <p className="student-back-home"><Link to="/">Back to Kids Tech Global</Link></p>
        </div>
      </section>
    </main>
  )
}

export default ForgotPasswordPage
