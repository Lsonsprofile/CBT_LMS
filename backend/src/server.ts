import './instrument.js'
import * as Sentry from '@sentry/node'
import app from './app.js'
import { platformPool, pool } from './config/database.js'

const port = Number(process.env.PORT ?? 4000)

const server = app.listen(port, () => {
  console.log(`Kids Tech API listening on port ${port}`)
})

let shutdownStarted = false

const shutdown = async (exitCode = 0) => {
  if (shutdownStarted) return
  shutdownStarted = true

  const forceCloseTimer = setTimeout(() => {
    console.error('Graceful shutdown timed out; closing remaining HTTP connections.')
    server.closeAllConnections()
  }, 10_000)
  forceCloseTimer.unref()

  server.close(async () => {
    clearTimeout(forceCloseTimer)
    const results = await Promise.allSettled([
      pool.end(),
      ...(platformPool ? [platformPool.end()] : []),
      Sentry.flush(2_000),
    ])

    for (const result of results) {
      if (result.status === 'rejected') {
        console.error('A resource failed to close during shutdown:', result.reason)
        exitCode = 1
      }
    }

    process.exitCode = exitCode
  })
}

const handleFatalError = (kind: string, error: unknown) => {
  console.error(`Fatal process error (${kind}); shutting down.`, error)
  Sentry.captureException(error instanceof Error ? error : new Error(String(error)))
  void shutdown(1)
}

process.on('SIGINT', () => { void shutdown(0) })
process.on('SIGTERM', () => { void shutdown(0) })
process.on('unhandledRejection', (reason) => handleFatalError('unhandledRejection', reason))
process.on('uncaughtException', (error) => handleFatalError('uncaughtException', error))
