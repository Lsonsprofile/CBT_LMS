import * as Sentry from '@sentry/react'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import App from './App.tsx'

const sentryDsn = import.meta.env.VITE_SENTRY_DSN

if (sentryDsn) {
  Sentry.init({
    dsn: sentryDsn,
    environment: import.meta.env.VITE_SENTRY_ENVIRONMENT || import.meta.env.MODE,
    // KidsTech handles student data; do not collect inferred identity or request data.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      stackFrameVariables: false,
    },
    maxBreadcrumbs: 0,
    beforeSend(event) {
      delete event.user
      delete event.extra

      if (event.request) {
        delete event.request.data
        delete event.request.cookies
        delete event.request.headers
        delete event.request.query_string

        if (event.request.url) {
          try {
            const url = new URL(event.request.url)
            url.search = ''
            url.hash = ''
            event.request.url = url.toString()
          } catch {
            event.request.url = '[Filtered URL]'
          }
        }
      }

      return event
    },
    beforeBreadcrumb() {
      return null
    },
  })
}

const root = createRoot(document.getElementById('root')!)

root.render(
  <StrictMode>
    <Sentry.ErrorBoundary
      fallback={<div role="alert">Something went wrong. Please reload the page.</div>}
    >
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </Sentry.ErrorBoundary>
  </StrictMode>,
)
