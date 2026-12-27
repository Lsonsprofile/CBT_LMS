import 'dotenv/config'
import * as Sentry from '@sentry/node'

const dsn = process.env.SENTRY_DSN?.trim()

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? 'development',
    release: process.env.SENTRY_RELEASE,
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

      if (event.request) {
        delete event.request.data
        delete event.request.headers
        delete event.request.cookies
        delete event.request.query_string

        const requestUrl = event.request.url
        if (requestUrl) {
          try {
            const parsedUrl = new URL(requestUrl)
            event.request.url = `${parsedUrl.origin}${parsedUrl.pathname}`
          } catch {
            event.request.url = requestUrl.split('?')[0]
          }
        }
      }

      delete event.extra
      return event
    },
    beforeBreadcrumb() {
      return null
    },
  })
}
