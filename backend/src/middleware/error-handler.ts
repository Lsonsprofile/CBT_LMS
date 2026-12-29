import type { ErrorRequestHandler } from 'express'

const DATABASE_NOT_READY_CODES = new Set(['3F000', '42883', '42P01'])

function getDatabaseErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

export const errorHandler: ErrorRequestHandler = (
  error,
  request,
  response,
  next,
) => {
  // Detailed diagnostics stay in the backend terminal; never expose SQL,
  // schema names, database messages, or stack traces to the browser.
  console.error('API request failed:', {
    method: request.method,
    path: request.originalUrl,
    message: error instanceof Error ? error.message : 'Unknown error',
    stack: error instanceof Error ? error.stack : undefined,
  })

  if (response.headersSent) {
    next(error)
    return
  }

  if (DATABASE_NOT_READY_CODES.has(getDatabaseErrorCode(error) ?? '')) {
    response.setHeader('Retry-After', '30')
    response.status(503).json({
      message: 'The service is temporarily unavailable because required database components are not ready.',
    })
    return
  }

  response.status(500).json({
    message: 'An unexpected server error occurred.',
  })
}
