import { useEffect, useState } from 'react'
import './CookieConsent.css'

const STORAGE_KEY = 'kidstech_cookie_consent_v1'

type ConsentPreferences = {
  necessary: true
  analytics: boolean
  marketing: boolean
}

type ConsentRecord = {
  version: 1
  preferences: ConsentPreferences
  updatedAt: string
}

const readConsent = (): ConsentRecord | null => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null

    const value = JSON.parse(raw) as Partial<ConsentRecord>
    if (
      value.version !== 1 ||
      typeof value.preferences?.analytics !== 'boolean' ||
      typeof value.preferences?.marketing !== 'boolean'
    ) return null

    return {
      version: 1,
      preferences: {
        necessary: true,
        analytics: value.preferences.analytics,
        marketing: value.preferences.marketing,
      },
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
    }
  } catch {
    return null
  }
}

const CookieConsent = () => {
  const [consent, setConsent] = useState<ConsentRecord | null>(readConsent)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [analytics, setAnalytics] = useState(() => readConsent()?.preferences.analytics ?? false)
  const [marketing, setMarketing] = useState(() => readConsent()?.preferences.marketing ?? false)

  const openSettings = () => {
    setAnalytics(consent?.preferences.analytics ?? false)
    setMarketing(consent?.preferences.marketing ?? false)
    setSettingsOpen(true)
  }

  useEffect(() => {
    const handleFooterSettingsRequest = () => {
      setAnalytics(consent?.preferences.analytics ?? false)
      setMarketing(consent?.preferences.marketing ?? false)
      setSettingsOpen(true)
    }

    window.addEventListener('kidstech:open-cookie-settings', handleFooterSettingsRequest)
    return () => window.removeEventListener('kidstech:open-cookie-settings', handleFooterSettingsRequest)
  }, [consent])

  const saveConsent = (allowAnalytics: boolean, allowMarketing: boolean) => {
    const record: ConsentRecord = {
      version: 1,
      preferences: {
        necessary: true,
        analytics: allowAnalytics,
        marketing: allowMarketing,
      },
      updatedAt: new Date().toISOString(),
    }

    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(record))
    } catch {
      // Keep the current choice for this page view if browser storage is unavailable.
    }

    setConsent(record)
    setSettingsOpen(false)
    window.dispatchEvent(new CustomEvent<ConsentRecord>('kidstech:cookie-consent', { detail: record }))
  }

  return (
    <>
      {!consent && (
        <section className="cookie-banner" aria-label="Cookie consent">
          <div className="cookie-banner__copy">
            <span className="cookie-banner__eyebrow">KIDS TECH GLOBAL · PRIVACY</span>
            <h2> Your privacy matters</h2>
            <p>
              We use essential browser storage to keep KidsTech secure and working.
              With your permission, we can also use optional analytics and marketing cookies.
              You can change your choices at any time.
            </p>
            <a href="/legal/privacy#cookies">Read our Privacy Policy</a>
          </div>
          <div className="cookie-banner__actions">
            <button className="cookie-button cookie-button--primary" onClick={() => saveConsent(true, true)}>
              Accept All
            </button>
            <button className="cookie-button cookie-button--secondary" onClick={() => saveConsent(false, false)}>
              Reject Optional
            </button>
            <button className="cookie-button cookie-button--text" onClick={openSettings}>
              Cookie Settings
            </button>
          </div>
        </section>
      )}

      {settingsOpen && (
        <div
          className="cookie-dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSettingsOpen(false)
          }}
        >
          <section
            className="cookie-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cookie-dialog-title"
            onKeyDown={(event) => {
              if (event.key === 'Escape') setSettingsOpen(false)
            }}
          >
            <div className="cookie-dialog__header">
              <div>
                <span className="cookie-banner__eyebrow">PRIVACY PREFERENCES</span>
                <h2 id="cookie-dialog-title">Cookie settings</h2>
              </div>
              <button className="cookie-dialog__close" onClick={() => setSettingsOpen(false)} aria-label="Close cookie settings">
                ×
              </button>
            </div>
            <p className="cookie-dialog__intro">
              Choose which optional cookies KidsTech may use. Essential storage is always active
              because it supports core platform functions and security.
            </p>

            <div className="cookie-category">
              <div>
                <strong>Strictly necessary</strong>
                <p>Authentication, security and core platform functionality.</p>
              </div>
              <span className="cookie-category__required">Always active</span>
            </div>

            <label className="cookie-category" htmlFor="cookie-analytics">
              <span>
                <strong>Analytics</strong>
                <p>Helps us understand platform usage and improve the service.</p>
              </span>
              <input
                id="cookie-analytics"
                type="checkbox"
                checked={analytics}
                onChange={(event) => setAnalytics(event.target.checked)}
              />
            </label>

            <label className="cookie-category" htmlFor="cookie-marketing">
              <span>
                <strong>Marketing</strong>
                <p>Allows optional marketing measurement and personalisation.</p>
              </span>
              <input
                id="cookie-marketing"
                type="checkbox"
                checked={marketing}
                onChange={(event) => setMarketing(event.target.checked)}
              />
            </label>

            <div className="cookie-dialog__actions">
              <button className="cookie-button cookie-button--primary" onClick={() => saveConsent(analytics, marketing)}>
                Save my choices
              </button>
              <button className="cookie-button cookie-button--secondary" onClick={() => saveConsent(false, false)}>
                Reject Optional
              </button>
              <button className="cookie-button cookie-button--text" onClick={() => saveConsent(true, true)}>
                Accept All
              </button>
            </div>
            <a className="cookie-dialog__policy" href="/legal/privacy#cookies">Read the Privacy Policy</a>
          </section>
        </div>
      )}
    </>
  )
}

export default CookieConsent
