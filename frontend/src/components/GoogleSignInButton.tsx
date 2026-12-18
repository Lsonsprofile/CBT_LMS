import { useEffect, useRef } from 'react'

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
      text: 'continue_with'
      shape: 'rect'
      width: number
      logo_alignment: 'left'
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
  disabled?: boolean
}

const GOOGLE_SCRIPT_ID = 'google-identity-services'
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID

const GoogleSignInButton = ({
  onCredential,
  disabled = false,
}: GoogleSignInButtonProps) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const callbackRef = useRef(onCredential)

  useEffect(() => {
    callbackRef.current = onCredential
  }, [onCredential])

  useEffect(() => {
    const container = containerRef.current
    if (!container || !GOOGLE_CLIENT_ID) return

    let active = true

    const renderGoogleButton = () => {
      const googleIdentity = window.google?.accounts?.id
      if (!active || !googleIdentity || !containerRef.current) return

      googleIdentity.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: (response) => {
          if (response.credential) {
            callbackRef.current(response.credential)
          }
        },
      })
      containerRef.current.replaceChildren()
      googleIdentity.renderButton(containerRef.current, {
        theme: 'outline',
        size: 'large',
        text: 'continue_with',
        shape: 'rect',
        width: 320,
        logo_alignment: 'left',
      })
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
        document.head.appendChild(script)
      }
      script.addEventListener('load', renderGoogleButton)
    }

    return () => {
      active = false
      const script = document.getElementById(GOOGLE_SCRIPT_ID)
      script?.removeEventListener('load', renderGoogleButton)
    }
  }, [])

  if (!GOOGLE_CLIENT_ID) {
    return <p className="google-signin__configuration" role="status">Google sign-in is not configured. Set VITE_GOOGLE_CLIENT_ID in the frontend environment.</p>
  }

  return (
    <div
      className={disabled ? 'google-signin google-signin--disabled' : 'google-signin'}
      ref={containerRef}
      aria-label="Continue with Google"
      aria-disabled={disabled}
    />
  )
}

export default GoogleSignInButton
