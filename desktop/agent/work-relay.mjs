import { createHash, createPrivateKey, randomBytes, sign } from 'node:crypto'

const PATHS = new Set(['/api/work/v1/chat/completions', '/api/work/v1/responses', '/api/work/v1/messages'])
const MAX_BODY_BYTES = 64 * 1024 * 1024
const sha256 = (value) => createHash('sha256').update(value).digest('hex')

export function createWorkRelayFetch(server, token, signingKey) {
  const origin = new URL(server).origin
  const key = createPrivateKey(signingKey)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Invalid work relay signing key')
  const tokenDigest = sha256(token)
  return async (input, options) => {
    const request = new Request(input, options)
    const url = new URL(request.url)
    if (url.origin !== origin || url.username || url.password || request.method !== 'POST' || !PATHS.has(url.pathname)) {
      throw new Error('Invalid Aivory work relay destination')
    }
    const body = Buffer.from(await request.arrayBuffer())
    if (body.length > MAX_BODY_BYTES) throw new Error('Aivory work request is too large')
    const timestamp = String(Math.floor(Date.now() / 1000))
    const nonce = randomBytes(18).toString('base64url')
    const bodyDigest = sha256(body)
    const proof = ['aivory/work-proof/v1', timestamp, nonce, request.method, url.pathname + url.search, tokenDigest, bodyDigest].join('\0')
    const headers = new Headers(request.headers)
    headers.delete('authorization')
    headers.delete('x-api-key')
    headers.delete('cookie')
    if (url.pathname.endsWith('/messages')) headers.set('x-api-key', token)
    else headers.set('authorization', `Bearer ${token}`)
    headers.set('x-aivory-work-time', timestamp)
    headers.set('x-aivory-work-nonce', nonce)
    headers.set('x-aivory-work-body-sha256', bodyDigest)
    headers.set('x-aivory-work-proof', sign(null, Buffer.from(proof), key).toString('base64url'))
    return fetch(url, { method: request.method, headers, body, signal: request.signal, redirect: 'error' })
  }
}
