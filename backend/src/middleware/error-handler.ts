import type { ErrorRequestHandler } from 'express'

export const errorHandler: ErrorRequestHandler = (
  error,
  request,
  response,
  next,
) => {
  // Keep the four-argument Express error-handler signature.
  void next
  // Detailed diagnostics stay in the backend terminal.
  console.error('API request failed:', {
    method: request.method,
    path: request.originalUrl,
    message: error instanceof Error ? error.message : 'Unknown error',
    stack: error instanceof Error ? error.stack : undefined,
  })

  // Never expose database or server internals to the browser.
  response.status(500).json({
    message: 'An unexpected server error occurred.',
  })
}
