/**
 * Signing in to remote connectors the way apps connect accounts: the member
 * clicks Sign in, the service's own sign-in page opens in the browser, and the
 * connector works once they approve. No API key to find and paste.
 *
 * This is the MCP authorization flow through the SDK's MCP client: discovery,
 * a client registered under Aivory's name (or the client id in the connector's
 * `oauth` settings), PKCE, and a callback on 127.0.0.1. Tokens go to the
 * credential store Pi's connections read (<agent dir>/mcp-auth.json, the same
 * keys), so tasks use them when they reconnect and refresh them on their own.
 */

const SDK = '@earendil-works/pi-coding-agent'
export const CLIENT_NAME = 'Aivory'
export const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000

/**
 * Whether a connector signs in with OAuth: an HTTP server without an
 * Authorization header or a provider token (Pi's rule for its connections).
 */
export function usesOAuth(config) {
  if (!config || typeof config.url !== 'string' || config.auth) return false
  return !Object.keys(config.headers ?? {}).some((name) => name.toLowerCase() === 'authorization')
}

/** Client settings for a connector's sign-in, from its `oauth` settings in mcp.json. */
export function signInSettings(oauth) {
  const value = oauth && typeof oauth === 'object' ? oauth : {}
  const settings = {}
  if (typeof value.clientId === 'string' && value.clientId) settings.clientId = value.clientId
  // A secret from an environment variable or a command ($NAME, !cmd) is Pi's syntax, not taken here.
  if (typeof value.clientSecret === 'string' && value.clientSecret && !/^[!$]/.test(value.clientSecret)) settings.clientSecret = value.clientSecret
  if (Number.isInteger(value.callbackPort)) settings.callbackPort = value.callbackPort
  if (typeof value.callbackUrl === 'string') settings.callbackUrl = value.callbackUrl
  if (typeof value.scope === 'string') settings.scope = value.scope
  if (typeof value.authServerMetadataUrl === 'string') {
    try { settings.authServerMetadataUrl = new URL(value.authServerMetadataUrl) } catch { /* ignored like an absent value */ }
  }
  settings.clientName = typeof value.clientName === 'string' && value.clientName ? value.clientName : CLIENT_NAME
  // Aivory publishes no client metadata document: services that register clients get one named Aivory.
  if (!settings.clientId) settings.clientRegistration = 'dcr'
  return settings
}

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

/** The page the browser shows after the service sends it back to this computer. */
export function callbackPage(page) {
  const [title, lines] = page.ok
    ? ['Aivory', ['已登录，可以关闭此页面并回到 Aivory。', 'Signed in. You can close this page and return to Aivory.']]
    : ['Aivory', ['登录没有完成，请回到 Aivory 重试。', 'Sign-in did not complete. Return to Aivory and try again.', page.message, page.details].filter(Boolean)]
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>`
    + '<style>body{font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#f7f6f3;color:#1f1e1c}'
    + 'main{max-width:28rem;padding:2rem}p{margin:.25rem 0}p+p{color:#6b6862;font-size:13px}@media(prefers-color-scheme:dark){body{background:#1b1a18;color:#ece9e4}p+p{color:#a39f97}}</style>'
    + `</head><body><main>${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}</main></body></html>`
}

const PROBE_TIMEOUT_MS = 5_000

/**
 * Whether a server asks for an account: a request without credentials is
 * refused with 401 (or 403 with a Bearer challenge). Null when the server
 * could not be reached. The request is a JSON-RPC ping, which opens no session.
 */
export async function askForAccount(url, { fetch: request = globalThis.fetch } = {}) {
  try {
    const reply = await request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'ping' }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    await reply.body?.cancel().catch(() => {})
    return reply.status === 401 || (reply.status === 403 && /\bbearer\b/i.test(reply.headers.get('www-authenticate') ?? ''))
  } catch {
    return null
  }
}

export class SignInCancelled extends Error {
  constructor() {
    super('Sign-in cancelled')
    this.code = 'mcp_signin_cancelled'
  }
}

/** Connector sign-ins of this computer: one at a time per connector, cancellable, with a time limit. */
export class McpSignIn {
  #pending = new Map()
  #store = null
  #probes = new Map()

  /**
   * `openUrl` shows the service's sign-in page. `loadStore` and `loadFlow`
   * stand in for the SDK's credential store and the MCP client's OAuth module in tests.
   */
  constructor({ openUrl, loadStore, loadFlow, probe = askForAccount, timeoutMs = SIGN_IN_TIMEOUT_MS }) {
    this.openUrl = openUrl
    this.probe = probe
    this.loadStore = loadStore ?? (async () => {
      // Not among the SDK's public exports; loaded by file, as sdk-identity.mjs reaches its prompt builder.
      const { McpOAuthCredentialStore } = await import(new URL('./extensions/mcp/oauth.js', import.meta.resolve(SDK)).href)
      return new McpOAuthCredentialStore()
    })
    this.loadFlow = loadFlow ?? (() => import('@earendil-works/pi-mcp/oauth'))
    this.timeoutMs = timeoutMs
  }

  store() {
    this.#store ??= this.loadStore()
    return this.#store
  }

  /**
   * `signed-in` when tokens are stored for the connector, `signed-out` when its
   * server asks for an account, null when it needs none (or cannot be reached).
   */
  async status(name, config) {
    if (!usesOAuth(config)) return null
    try {
      if ((await this.store()).tokens(name, config.url)) return 'signed-in'
    } catch { /* an unreadable store counts as no account */ }
    return (await this.asksForAccount(config.url)) ? 'signed-out' : null
  }

  /** The probe of a server, once per address while it answers. */
  asksForAccount(url) {
    let probe = this.#probes.get(url)
    if (!probe) {
      probe = Promise.resolve(this.probe(url))
      this.#probes.set(url, probe)
      void probe.then((answer) => { if (answer === null && this.#probes.get(url) === probe) this.#probes.delete(url) })
    }
    return probe
  }

  signingIn(name) {
    return this.#pending.has(name)
  }

  /** Runs the browser sign-in; resolves when tokens are saved. Starting again cancels the earlier attempt. */
  async signIn(name, config) {
    if (!usesOAuth(config)) throw Object.assign(new Error('This connector does not sign in with an account'), { code: 'mcp_no_oauth' })
    this.cancel(name)
    const controller = new AbortController()
    this.#pending.set(name, controller)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.timeoutMs)])
    let callback
    try {
      const [flow, credentials] = await Promise.all([this.loadFlow(), this.store()])
      const store = credentials.forServer(name, config.url)
      const settings = signInSettings(config.oauth)
      const loopback = await flow.listenForLoopbackSignIn({ serverUrl: config.url, store, settings, renderPage: callbackPage })
      callback = loopback.callback
      const options = { serverUrl: config.url, store, settings, redirectUrl: loopback.redirectUrl, signal, clientName: CLIENT_NAME }
      const authorization = await flow.startMcpSignIn(options)
      if (authorization.kind === 'authorized') return
      this.openUrl(authorization.authorizationUrl)
      const response = await flow.waitForLoopbackSignIn({ callback, authorization, signal })
      await flow.completeMcpSignIn({ ...options, authorization, response })
    } catch (error) {
      if (controller.signal.aborted) throw new SignInCancelled()
      if (signal.aborted) throw Object.assign(new Error('The sign-in was not completed in time'), { code: 'mcp_signin_timeout' })
      throw Object.assign(new Error(String(error?.message ?? error).slice(0, 400)), { code: 'mcp_signin_failed' })
    } finally {
      await callback?.close().catch(() => {})
      if (this.#pending.get(name) === controller) this.#pending.delete(name)
    }
  }

  cancel(name) {
    const controller = this.#pending.get(name)
    if (!controller) return false
    this.#pending.delete(name)
    controller.abort()
    return true
  }

  /** Forgets the connector's account on this computer. Returns whether one was stored. */
  async signOut(name, config) {
    this.cancel(name)
    if (!usesOAuth(config)) return false
    return (await this.store()).remove(name, config.url)
  }

  cancelAll() {
    for (const name of [...this.#pending.keys()]) this.cancel(name)
  }
}
