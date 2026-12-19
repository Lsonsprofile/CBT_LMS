import type { ErrorRequestHandler } from 'express'

export const errorHandler: ErrorRequestHandler = (
  error,
  request,
  response,
  _next,
) => {
  // Keep detailed diagnostics in the backend terminal, not in production responses.
  console.error('API request failed:', {
    method: request.method,
    path: request.originalUrl,
    message: error instanceof Error ? error.message : 'Unknown error',
    stack: error instanceof Error ? error.stack : undefined,
  })

  if (process.env.NODE_ENV === 'development') {
    response.status(500).json({
      message: error instanceof Error
        ? error.message
        : 'Unknown server error',
    })
    return
  }

  response.status(500).json({
    message: 'An unexpected server error occurred.',
  })
}
