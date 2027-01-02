import * as Sentry from '@sentry/react'
import { Component, type ErrorInfo, type ReactNode } from 'react'

type RouteErrorBoundaryProps = {
  children: ReactNode
}

type RouteErrorBoundaryState = {
  hasError: boolean
}

class RouteErrorBoundary extends Component<RouteErrorBoundaryProps, RouteErrorBoundaryState> {
  state: RouteErrorBoundaryState = { hasError: false }

  static getDerivedStateFromError(): RouteErrorBoundaryState {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    Sentry.captureException(error, {
      extra: { componentStack: info.componentStack },
    })
  }

  render() {
    if (this.state.hasError) {
      return (
        <main
          role='alert'
          aria-live='assertive'
          style={{
            minHeight: '100vh',
            display: 'grid',
            placeContent: 'center',
            gap: '1rem',
            padding: '2rem',
            textAlign: 'center',
            color: '#f8fafc',
            background: '#081f10',
          }}
        >
          <h1>We could not load this page</h1>
          <p role='status'>An unexpected error interrupted this page. Your saved information has not been changed by this error screen.</p>
          <div style={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: '.75rem' }}>
            <button type='button' onClick={() => window.location.reload()}>Reload page</button>
            <a href='/' style={{ padding: '.65rem 1rem', border: '1px solid currentColor', borderRadius: '.5rem' }}>Go to homepage</a>
          </div>
        </main>
      )
    }

    return this.props.children
  }
}

export default RouteErrorBoundary
