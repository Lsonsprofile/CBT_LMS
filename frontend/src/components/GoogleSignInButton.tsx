import { useEffect, useRef, useState } from 'react'

type GoogleCredentialResponse = {
  credential: string
}

type GoogleIdentityApi = {
  initialize: (options: {
    client_id: string
    callback: (response: GoogleCredentialResponse) => void
  }) => void
  renderButton: (
    element: HTMLElement,
    options: {
      theme: 'outline'
      size: 'large'
      text: 'signin_with' | 'continue_with'
      shape: 'rect'
      width: number
      logo_alignment: 'left' | 'center'
    },
  ) => void
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleIdentityApi
      }
    }
  }
}

type GoogleSignInButtonProps = {
  onCredential: (credential: string) => void
}

const GOOGLE_SCRIPT_ID = 'google-identity-services'
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID

// Google Identity Services has a page-wide initialize() API.
// Keep one callback and initialize once, including during React Strict Mode.
let initializedClientId: string | null = null
let activeCredentialCallback: ((credential: string) => void) | null = null

const GoogleSignInButton = ({ onCredential }: GoogleSignInButtonProps) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    activeCredentialCallback = onCredential
    return () => {
      if (activeCredentialCallback === onCredential) {
        activeCredentialCallback = null
      }
    }
  }, [onCredential])

  useEffect(() => {
    const container = containerRef.current
    if (!container || !GOOGLE_CLIENT_ID) return

    let active = true
    let lastRenderedWidth = 0

    const renderGoogleButton = () => {
      const googleIdentity = window.google?.accounts?.id
      if (!active || !googleIdentity) {
        if (active) setLoadError('Google sign-in could not load. Refresh the page and try again.')
        return
      }

      if (initializedClientId !== GOOGLE_CLIENT_ID) {
        googleIdentity.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: (response) => {
            if (response.credential) {
              activeCredentialCallback?.(response.credential)
            }
          },
        })
        initializedClientId = GOOGLE_CLIENT_ID
      }

      const availableWidth = Math.floor(container.clientWidth)
      const buttonWidth = Math.min(320, Math.max(120, availableWidth))
      if (buttonWidth === lastRenderedWidth) return

      lastRenderedWidth = buttonWidth
      container.replaceChildren()
      googleIdentity.renderButton(container, {
        theme: 'outline',
        size: 'large',
        text: 'signin_with',
        shape: 'rect',
        width: buttonWidth,
        logo_alignment: 'left',
      })
      setLoadError('')
    }

    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => renderGoogleButton())
      : null
    resizeObserver?.observe(container)
    const handleWindowResize = () => renderGoogleButton()
    window.addEventListener('resize', handleWindowResize)

    const handleScriptLoad = () => {
      const script = document.getElementById(GOOGLE_SCRIPT_ID)
      if (script) script.dataset.loaded = 'true'
      renderGoogleButton()
    }

    const handleScriptError = () => {
      if (active) setLoadError('Google sign-in could not load. Check your internet connection and refresh.')
    }

    if (window.google?.accounts?.id) {
      renderGoogleButton()
    } else {
      let script = document.getElementById(GOOGLE_SCRIPT_ID) as HTMLScriptElement | null
      if (!script) {
        script = document.createElement('script')
        script.id = GOOGLE_SCRIPT_ID
        script.src = 'https://accounts.google.com/gsi/client'
        script.async = true
        script.defer = true
      }

      if (script.dataset.loaded === 'true') {
        renderGoogleButton()
      } else {
        script.addEventListener('load', handleScriptLoad, { once: true })
        script.addEventListener('error', handleScriptError, { once: true })
        if (!script.isConnected) document.head.appendChild(script)
      }
    }

    return () => {
      active = false
      resizeObserver?.disconnect()
      window.removeEventListener('resize', handleWindowResize)
      const script = document.getElementById(GOOGLE_SCRIPT_ID)
      script?.removeEventListener('load', handleScriptLoad)
      script?.removeEventListener('error', handleScriptError)
    }
  }, [])

  if (!GOOGLE_CLIENT_ID) {
    return <p className="google-signin__configuration" role="status">Google sign-in is not configured. Set VITE_GOOGLE_CLIENT_ID in the frontend environment.</p>
  }

  return (
    <div className="google-signin-control">
      <div className="google-signin" ref={containerRef} aria-label="Sign in with Google" />
      {loadError && <p className="google-signin__error" role="alert">{loadError}</p>}
    </div>
  )
}

export default GoogleSignInButton
