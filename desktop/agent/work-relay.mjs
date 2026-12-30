import { createHash, createPrivateKey, randomBytes, sign } from 'node:crypto'

const PATHS = new Set(['/api/work/v1/chat/completions', '/api/work/v1/responses', '/api/work/v1/messages'])
const GEMINI_PATH = /^\/api\/work\/v1beta\/models\/([A-Za-z0-9][A-Za-z0-9._-]{0,127}):(streamGenerateContent|generateContent)$/
const MAX_BODY_BYTES = 64 * 1024 * 1024
const MAX_CLOCK_CORRECTION_RTT_MS = 30_000
const SIGN_IN_MESSAGE = 'Sign in to Aivory again to use account models.'
// The conversation a request belongs to, so the relay can keep it on the
// channel whose prompt cache is warm (channel affinity). Not secret: it only
// steers the signed-in user's own requests.
const SESSION = /^[A-Za-z0-9._:-]{1,128}$/
const sha256 = (value) => createHash('sha256').update(value).digest('hex')

export function createWorkRelayFetch(server, token, signingKey, clockOffsetMs) {
  const origin = new URL(server).origin
  const key = createPrivateKey(signingKey)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Invalid work relay signing key')
  const tokenDigest = sha256(token)
  let clockOffset = Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0
  return async (input, options, { session, title, renew } = {}) => {
    const request = new Request(input, options)
    const url = new URL(request.url)
    const gemini = GEMINI_PATH.exec(url.pathname)
    const allowedGemini = gemini && !gemini[1].includes('..') && url.search === (gemini[2] === 'streamGenerateContent' ? '?alt=sse' : '')
    if (url.origin !== origin || url.username || url.password || request.method !== 'POST' || (!PATHS.has(url.pathname) && !allowedGemini)) {
      throw new Error('Invalid Aivory work relay destination')
    }
    const body = Buffer.from(await request.arrayBuffer())
    if (body.length > MAX_BODY_BYTES) throw new Error('Aivory work request is too large')
    const nonce = randomBytes(18).toString('base64url')
    const bodyDigest = sha256(body)
    const target = url.pathname + url.search
    const headers = new Headers(request.headers)
    headers.delete('authorization')
    headers.delete('x-api-key')
    headers.delete('x-goog-api-key')
    headers.delete('cookie')
    headers.delete('x-aivory-work-session')
    headers.delete('x-aivory-work-title')
    if (typeof session === 'string' && SESSION.test(session)) {
      headers.set('x-aivory-work-session', session)
      if (typeof title === 'string') headers.set('x-aivory-work-title', encodeURIComponent(Array.from(title.trim()).slice(0, 120).join('')))
    }
    if (url.pathname.endsWith('/messages')) headers.set('x-api-key', token)
    else headers.set('authorization', `Bearer ${token}`)
    headers.set('x-aivory-work-nonce', nonce)
    headers.set('x-aivory-work-body-sha256', bodyDigest)
    headers.delete('x-aivory-work-target')
    if (target.length <= 2048) headers.set('x-aivory-work-target', target)
    const send = () => {
      const timestamp = String(Math.floor((Date.now() + clockOffset) / 1000))
      const proof = ['aivory/work-proof/v1', timestamp, nonce, request.method, target, tokenDigest, bodyDigest].join('\0')
      headers.set('x-aivory-work-time', timestamp)
      headers.set('x-aivory-work-proof', sign(null, Buffer.from(proof), key).toString('base64url'))
      return fetch(url, { method: request.method, headers, body, signal: request.signal, redirect: 'error', credentials: 'omit' })
    }
    const sentAt = Date.now()
    const started = performance.now()
    const response = await send()
    const receivedAt = Date.now()
    // A matching correction confirms the relay rejected the request before calling the model.
    const correction = response.headers.get('x-aivory-work-time-correction')
    if (response.status === 401 && correction?.startsWith(nonce + ':') && !request.signal.aborted) {
      const serverTime = Number(correction.slice(nonce.length + 1))
      if (Number.isSafeInteger(serverTime) && serverTime > 0) {
        // A slow response can still confirm rejection, but its clock sample may be stale.
        if (receivedAt >= sentAt && Math.max(receivedAt - sentAt, performance.now() - started) <= MAX_CLOCK_CORRECTION_RTT_MS) {
          clockOffset = serverTime - receivedAt
        }
        void response.body?.cancel().catch(() => {})
        // Keep the credential and nonce so the replay guard covers both deliveries.
        return send()
      }
    }
    // The relay generates this response during authentication, before it
    // sends a model request. Upstream authentication errors get a 502.
    if (renew && response.status === 401 && !request.signal.aborted &&
        /(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('cache-control') ?? '') &&
        response.headers.get('content-type')?.includes('application/json')) {
      const payload = await response.clone().json().catch(() => null)
      if (payload?.error?.message === SIGN_IN_MESSAGE) {
        const refreshedFetch = await renew(request.signal)
        if (refreshedFetch && !request.signal.aborted) {
          void response.body?.cancel().catch(() => {})
          return refreshedFetch(url, { method: request.method, headers, body, signal: request.signal }, { session, title })
        }
      }
    }
    return response
  }
}

// The SDK selects Gemini thinking and tool formats by model name. Adapt the
// name at the SDK boundary so the relay and saved transcripts keep the alias
// and same-model history still carries its thought signatures.
export function streamGeminiAlias(streamSimple, model, geminiModel, context, options) {
  const messages = context.messages.map((message) => {
    if (message.role !== 'assistant' || message.provider !== model.provider) return message
    if (message.model === model.id) return { ...message, model: geminiModel }
    if (message.model === geminiModel) return { ...message, model: model.id }
    return message
  })
  const stream = streamSimple({ ...model, id: geminiModel }, { ...context, messages }, {
    ...options,
    onPayload: async (payload) => {
      const request = { ...payload, model: model.id }
      return (await options.onPayload?.(request, model)) ?? request
    },
  })
  const alias = (message) => ({ ...message, model: model.id })
  return {
    result: async () => alias(await stream.result()),
    async *[Symbol.asyncIterator]() {
      for await (const event of stream) {
        if (event.type === 'done') yield { ...event, message: alias(event.message) }
        else if (event.type === 'error') yield { ...event, error: alias(event.error) }
        else yield { ...event, partial: alias(event.partial) }
      }
    },
  }
}
