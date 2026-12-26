import { createRequire } from 'node:module'

/**
 * Work mode's HTTP requests (account models through the Aivory server, custom
 * providers, connectors) use Chromium's network stack, like the app's pages.
 *
 * Node's own fetch ignores the system proxy and PAC settings and gives up
 * after 10 seconds of connecting. Where a route only works through the
 * system proxy, or connects slowly, the app's pages loaded while work mode
 * failed with "Connect Timeout Error (UND_ERR_CONNECT_TIMEOUT)".
 */

// Chromium sets these itself and refuses requests that try to.
const CHROMIUM_HEADERS = new Set(['content-length', 'host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'expect'])

const isStream = (body) => body != null && typeof body === 'object'
  && (typeof body.getReader === 'function' || typeof body.pipe === 'function' || typeof body[Symbol.asyncIterator] === 'function')

function urlOf(input) {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return typeof input?.url === 'string' ? input.url : ''
}

function withoutChromiumHeaders(headers) {
  if (!headers) return headers
  const out = new Headers(headers)
  for (const name of CHROMIUM_HEADERS) out.delete(name)
  return out
}

const isAbort = (error, signal) => signal?.aborted || error?.name === 'AbortError'
// Chromium's network failures ("net::ERR_TIMED_OUT", "net::ERR_PROXY_CONNECTION_FAILED").
const isNetworkError = (error) => /\bnet::ERR_/.test(String(error?.message ?? error))

/**
 * A fetch that sends http(s) requests through `netFetch` and everything else
 * through `nodeFetch`. A request Chromium refuses before sending it (an option
 * it does not take) goes out through `nodeFetch` instead. Signed Work requests,
 * network failures and cancellations are never resent by this fallback.
 */
export function chromiumFetch(netFetch, nodeFetch, { onFallback } = {}) {
  return function fetch(input, init) {
    const url = urlOf(input)
    // Streamed uploads, Request objects with their own bodies and other schemes stay on Node's fetch.
    if (!/^https?:/i.test(url) || isStream(init?.body) || (typeof input === 'object' && !(input instanceof URL) && input?.body)) {
      return nodeFetch(input, init)
    }
    const options = init ? { ...init, headers: withoutChromiumHeaders(init.headers) } : {}
    delete options.dispatcher
    if (typeof input === 'object' && !(input instanceof URL)) {
      // A bodiless Request: carry over what it holds that init does not override.
      options.method ??= input.method
      options.headers = withoutChromiumHeaders(init?.headers ?? input.headers)
      options.signal ??= input.signal
    }
    return Promise.resolve().then(() => netFetch(url, options)).catch((error) => {
      if (isAbort(error, options.signal) || isNetworkError(error)) throw error
      // An exception alone doesn't establish that the relay never saw the POST.
      if (options.headers?.has('x-aivory-work-proof')) throw error
      onFallback?.(error)
      return nodeFetch(input, init)
    })
  }
}

/** In Electron's utility process, routes the global fetch through Chromium. Returns whether it did. */
export function useChromiumNetwork({ env = process.env, versions = process.versions, parentPort = process.parentPort } = {}) {
  if (!versions.electron || !parentPort || env.AIVORY_NODE_FETCH === '1') return false
  let net
  try {
    ;({ net } = createRequire(import.meta.url)('electron'))
  } catch {
    return false
  }
  if (typeof net?.fetch !== 'function') return false
  let reported = false
  globalThis.fetch = chromiumFetch((url, options) => net.fetch(url, options), globalThis.fetch.bind(globalThis), {
    onFallback: (error) => {
      if (reported) return
      reported = true
      console.error('agent host: a request went through Node fetch instead of Chromium:', error?.message ?? error)
    },
  })
  return true
}
