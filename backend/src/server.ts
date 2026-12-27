import './instrument.js'
import * as Sentry from '@sentry/node'
import app from './app.js'
import { platformPool, pool } from './config/database.js'

const port = Number(process.env.PORT ?? 4000)

const server = app.listen(port, () => {
  console.log(`Kids Tech API listening on port ${port}`)
})

const shutdown = async () => {
  server.close(async () => {
    await Promise.all([
      pool.end(),
      platformPool?.end(),
      Sentry.flush(2000),
    ])
    process.exit(0)
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
