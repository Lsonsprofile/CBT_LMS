import { createPublicKey, createVerify } from 'node:crypto'

type GoogleJwk = {
  kid: string
  n: string
  e: string
  kty: 'RSA'
  alg?: string
  use?: string
}

export type VerifiedGoogleIdentity = {
  subject: string
  email: string
}

const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs'
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com'])
let cachedKeys: GoogleJwk[] = []
let keysExpireAt = 0
let refreshInFlight: Promise<GoogleJwk[]> | null = null

function decodeBase64UrlJson<T>(value: string): T {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as T
}

async function loadGoogleKeys(forceRefresh = false): Promise<GoogleJwk[]> {
  if (!forceRefresh && cachedKeys.length > 0 && Date.now() < keysExpireAt) {
    return cachedKeys
  }

  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const response = await fetch(GOOGLE_CERTS_URL, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      })
      if (!response.ok) {
        throw new Error('Google signing certificates could not be retrieved.')
      }

      const data: { keys?: GoogleJwk[] } = await response.json()
      if (!Array.isArray(data.keys) || data.keys.length === 0) {
        throw new Error('Google returned an invalid signing certificate set.')
      }

      const cacheControl = response.headers.get('cache-control') ?? ''
      const maxAge = Number(cacheControl.match(/max-age=(\d+)/i)?.[1] ?? 300)
      cachedKeys = data.keys
      keysExpireAt = Date.now() + Math.max(60, Math.min(maxAge, 3600)) * 1000
      return cachedKeys
    })().finally(() => {
      refreshInFlight = null
    })
  }

  return refreshInFlight
}

export async function verifyGoogleIdentity(
  credential: string,
): Promise<VerifiedGoogleIdentity> {
  const clientId = process.env.GOOGLE_CLIENT_ID
  if (!clientId) {
    throw new Error('Google authentication is not configured on the server.')
  }

  if (credential.length > 10_000) {
    throw new Error('Invalid Google credential.')
  }

  const segments = credential.split('.')
  if (segments.length !== 3) {
    throw new Error('Invalid Google credential.')
  }

  const [encodedHeader, encodedPayload, encodedSignature] = segments
  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(encodedHeader)
  const payload = decodeBase64UrlJson<{
    iss?: string
    aud?: string | string[]
    azp?: string
    exp?: number
    iat?: number
    sub?: string
    email?: string
    email_verified?: boolean | string
  }>(encodedPayload)

  if (
    header.alg !== 'RS256' ||
    typeof header.kid !== 'string' ||
    header.kid.length === 0 ||
    header.kid.length > 256
  ) {
    throw new Error('Google credential uses an unsupported signature.')
  }

  let keys = await loadGoogleKeys()
  let signingKey = keys.find((key) =>
    key.kid === header.kid &&
    key.kty === 'RSA' &&
    (key.alg === undefined || key.alg === 'RS256') &&
    (key.use === undefined || key.use === 'sig') &&
    typeof key.n === 'string' &&
    typeof key.e === 'string',
  )
  if (!signingKey) {
    keys = await loadGoogleKeys(true)
    signingKey = keys.find((key) =>
      key.kid === header.kid &&
      key.kty === 'RSA' &&
      (key.alg === undefined || key.alg === 'RS256') &&
      (key.use === undefined || key.use === 'sig') &&
      typeof key.n === 'string' &&
      typeof key.e === 'string',
    )
  }
  if (!signingKey) {
    throw new Error('Google credential signing key is not recognised.')
  }

  const verifier = createVerify('RSA-SHA256')
  verifier.update(`${encodedHeader}.${encodedPayload}`)
  verifier.end()

  const signatureIsValid = verifier.verify(
    createPublicKey({
    key: signingKey as unknown as import('node:crypto').JsonWebKey,
    format: 'jwk',
  }),
    Buffer.from(encodedSignature, 'base64url'),
  )

  const audienceMatches = Array.isArray(payload.aud)
    ? payload.aud.includes(clientId) && payload.azp === clientId
    : payload.aud === clientId
  const now = Math.floor(Date.now() / 1000)
  const emailVerified = payload.email_verified === true || payload.email_verified === 'true'

  if (
    !signatureIsValid ||
    !payload.iss ||
    !GOOGLE_ISSUERS.has(payload.iss) ||
    !audienceMatches ||
    typeof payload.exp !== 'number' ||
    !Number.isSafeInteger(payload.exp) ||
    payload.exp <= now ||
    typeof payload.iat !== 'number' ||
    !Number.isSafeInteger(payload.iat) ||
    payload.iat > now + 60 ||
    payload.iat > payload.exp ||
    typeof payload.sub !== 'string' ||
    payload.sub.length === 0 ||
    payload.sub.length > 255 ||
    typeof payload.email !== 'string' ||
    payload.email.trim().length === 0 ||
    payload.email.length > 320 ||
    !emailVerified
  ) {
    throw new Error('Google sign-in could not be verified. Try again.')
  }

  return {
    subject: payload.sub,
    email: payload.email.trim().toLowerCase(),
  }
}
