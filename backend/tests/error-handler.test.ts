import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { NextFunction, Request, Response } from 'express'
import { errorHandler } from '../src/middleware/error-handler.js'

function invokeErrorHandler(error: unknown) {
  const request = {
    method: 'GET',
    originalUrl: '/api/dashboard/identity',
  } as Request
  const result: {
    statusCode: number
    body: unknown
    headers: Record<string, string>
  } = {
    statusCode: 0,
    body: undefined,
    headers: {},
  }
  const response = {
    headersSent: false,
    setHeader(name: string, value: string) {
      result.headers[name] = value
      return this
    },
    status(code: number) {
      result.statusCode = code
      return this
    },
    json(body: unknown) {
      result.body = body
      return this
    },
  } as unknown as Response

  const originalConsoleError = console.error
  console.error = () => undefined
  try {
    errorHandler(error, request, response, (() => undefined) as NextFunction)
  } finally {
    console.error = originalConsoleError
  }

  return result
}

test('database schema, function and table readiness errors return 503 without leaking internals', () => {
  for (const code of ['3F000', '42883', '42P01']) {
    const result = invokeErrorHandler(Object.assign(new Error('private database detail'), { code }))
    assert.equal(result.statusCode, 503)
    assert.deepEqual(result.body, {
      message: 'The service is temporarily unavailable because required database components are not ready.',
    })
    assert.equal(result.headers['Retry-After'], '30')
    assert.equal(JSON.stringify(result.body).includes('private database detail'), false)
  }
})

test('unexpected errors remain generic 500 responses', () => {
  const result = invokeErrorHandler(new Error('private application detail'))
  assert.equal(result.statusCode, 500)
  assert.deepEqual(result.body, {
    message: 'An unexpected server error occurred.',
  })
  assert.equal(JSON.stringify(result.body).includes('private application detail'), false)
})
