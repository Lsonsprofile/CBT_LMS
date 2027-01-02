import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { NextFunction, Request, Response } from 'express'
import { errorHandler, notFoundHandler } from '../src/middleware/error-handler.js'

function invokeErrorHandler(error: unknown) {
  const request = {
    method: 'GET',
    path: '/api/dashboard/identity',
    originalUrl: '/api/dashboard/identity?token=must-not-be-logged',
  } as Request
  const result: {
    statusCode: number
    body: unknown
    headers: Record<string, string>
    nextCalled: boolean
  } = {
    statusCode: 0,
    body: undefined,
    headers: {},
    nextCalled: false,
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
    errorHandler(error, request, response, (() => { result.nextCalled = true }) as NextFunction)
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
      message: 'The service is temporarily unavailable. Please try again shortly.',
    })
    assert.equal(result.headers['Retry-After'], '30')
    assert.equal(JSON.stringify(result.body).includes('private database detail'), false)
  }
})

test('database constraint conflicts return 409', () => {
  const result = invokeErrorHandler(Object.assign(new Error('private constraint detail'), { code: '23505' }))
  assert.equal(result.statusCode, 409)
  assert.deepEqual(result.body, {
    message: 'The request conflicts with the current information. Review it and try again.',
  })
})

test('malformed JSON and validation errors return 400', () => {
  assert.equal(invokeErrorHandler(Object.assign(new Error('bad JSON'), { type: 'entity.parse.failed' })).statusCode, 400)
  assert.equal(invokeErrorHandler(Object.assign(new Error('invalid input'), { name: 'ZodError' })).statusCode, 400)
})

test('unexpected errors remain generic 500 responses', () => {
  const result = invokeErrorHandler(new Error('private application detail'))
  assert.equal(result.statusCode, 500)
  assert.deepEqual(result.body, {
    message: 'An unexpected server error occurred.',
  })
  assert.equal(JSON.stringify(result.body).includes('private application detail'), false)
})

test('errors after headers are sent are delegated to Express', () => {
  const request = { method: 'GET', path: '/api/test', originalUrl: '/api/test' } as Request
  let nextCalled = false
  const response = { headersSent: true } as Response
  const originalConsoleError = console.error
  console.error = () => undefined
  try {
    errorHandler(new Error('late error'), request, response, (() => { nextCalled = true }) as NextFunction)
  } finally {
    console.error = originalConsoleError
  }
  assert.equal(nextCalled, true)
})

test('unknown API paths return a deliberate 404 response', () => {
  const result: { statusCode: number; body: unknown } = { statusCode: 0, body: undefined }
  const request = { path: '/api/not-a-real-route' } as Request
  const response = {
    status(code: number) { result.statusCode = code; return this },
    json(body: unknown) { result.body = body; return this },
  } as unknown as Response
  notFoundHandler(request, response, (() => undefined) as NextFunction)
  assert.equal(result.statusCode, 404)
  assert.deepEqual(result.body, {
    message: 'API endpoint not found.',
    path: '/api/not-a-real-route',
  })
})
