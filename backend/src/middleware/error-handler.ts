import type { ErrorRequestHandler, RequestHandler } from 'express'

const DATABASE_NOT_READY_CODES = new Set(['3F000', '42883', '42P01'])
const CONFLICT_DATABASE_CODES = new Set(['23505', '23503', '23P01'])
const INVALID_INPUT_DATABASE_CODES = new Set(['23502', '23514', '22P02', '22001'])
const TRANSIENT_DATABASE_CODES = new Set(['40001', '40P01'])

function getErrorProperty(error: unknown, key: string): unknown {
  if (!error || typeof error !== 'object') return undefined
  return (error as Record<string, unknown>)[key]
}

function getDatabaseErrorCode(error: unknown): string | undefined {
  const code = getErrorProperty(error, 'code')
  return typeof code === 'string' ? code : undefined
}

function getSafeStatusCode(error: unknown): number {
  const databaseCode = getDatabaseErrorCode(error)
  if (DATABASE_NOT_READY_CODES.has(databaseCode ?? '')) return 503
  if (CONFLICT_DATABASE_CODES.has(databaseCode ?? '')) return 409
  if (INVALID_INPUT_DATABASE_CODES.has(databaseCode ?? '')) return 400
  if (TRANSIENT_DATABASE_CODES.has(databaseCode ?? '') || databaseCode?.startsWith('08')) return 503

  const type = getErrorProperty(error, 'type')
  if (type === 'entity.parse.failed') return 400
  if (type === 'entity.too.large') return 413
  if (error instanceof Error && error.name === 'ZodError') return 400

  const status = getErrorProperty(error, 'status') ?? getErrorProperty(error, 'statusCode')
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599) {
    return status
  }

  return 500
}

function getPublicMessage(status: number): string {
  switch (status) {
    case 400: return 'The request is invalid. Check the submitted information and try again.'
    case 401: return 'Authentication is required. Sign in and try again.'
    case 403: return 'You do not have permission to perform this action.'
    case 404: return 'The requested resource was not found.'
    case 409: return 'The request conflicts with the current information. Review it and try again.'
    case 413: return 'The submitted request is too large.'
    case 415: return 'The submitted content type is not supported.'
    case 422: return 'The submitted information could not be processed.'
    case 429: return 'Too many requests. Wait a moment and try again.'
    case 503: return 'The service is temporarily unavailable. Please try again shortly.'
    default: return 'An unexpected server error occurred.'
  }
}

export const notFoundHandler: RequestHandler = (request, response) => {
  response.status(404).json({
    message: 'API endpoint not found.',
    path: request.path,
  })
}

export const errorHandler: ErrorRequestHandler = (
  error,
  request,
  response,
  next,
) => {
  // Do not log query strings: they may contain credentials or personal data.
  console.error('API request failed:', {
    method: request.method,
    path: request.path,
    status: getSafeStatusCode(error),
    message: error instanceof Error ? error.message : 'Unknown error',
    stack: error instanceof Error ? error.stack : undefined,
  })

  if (response.headersSent) {
    next(error)
    return
  }

  const status = getSafeStatusCode(error)
  if (status === 503) response.setHeader('Retry-After', '30')

  response.status(status).json({
    message: getPublicMessage(status),
  })
}
