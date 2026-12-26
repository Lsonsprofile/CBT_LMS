import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import './Header.css'

const Header = () => {
  const { pathname } = useLocation()
  const [menuState, setMenuState] = useState({ pathname, open: false })
  const menuOpen = menuState.pathname === pathname && menuState.open

  const navigationLinks = [
    { to: { pathname: '/', hash: '#home' }, label: 'Home' },
    { to: { pathname: '/', hash: '#portal' }, label: 'Portal' },
    { to: { pathname: '/', hash: '#what-we-do' }, label: 'Courses' },
    { to: { pathname: '/', hash: '#contact' }, label: 'Contact' },
  ]

  return (
    <header className="kt-nav">
      <div className="kt-nav__inner">
        <Link to="/" className="kt-logo" aria-label="Kids Tech Global home">
          <svg className="kt-logo__svg" viewBox="0 0 170 56" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Kids Tech Global">
            <text x="0" y="27" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="22" letterSpacing="0.5">
              <tspan fill="#EF4444">K</tspan><tspan fill="#FACC15">I</tspan><tspan fill="#22C55E">D</tspan><tspan fill="#38BDF8">S</tspan><tspan fill="#64748B" dx="4">TECH</tspan>
            </text>
            <text x="16" y="48" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="21" letterSpacing="1.2" fill="#1E3A5F">GLOBAL</text>
          </svg>
        </Link>
        <nav className={`kt-nav__menu${menuOpen ? ' is-open' : ''}`} id="primaryNav" aria-label="Primary navigation">
          {navigationLinks.map(({ to, label }) => (
            <Link key={label} to={to} className="kt-nav__link" onClick={() => setMenuState({ pathname, open: false })}>{label}</Link>
          ))}
        </nav>
        <div className="kt-nav__actions">
          <Link className="kt-nav__login" to="/login">Login</Link>
          <Link className="kt-nav__register" to="/register">Create account</Link>
          <button
            type="button"
            className="kt-nav__toggle"
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-controls="primaryNav"
            aria-expanded={menuOpen}
            onClick={() => setMenuState({ pathname, open: !menuOpen })}
          >
            <span /><span /><span />
          </button>
        </div>
      </div>
    </header>
  )
}

export default Header
