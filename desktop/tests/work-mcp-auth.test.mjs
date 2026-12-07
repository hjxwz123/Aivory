import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { askForAccount, callbackPage, CLIENT_NAME, McpSignIn, signInSettings, usesOAuth } from '../agent/work-mcp-auth.mjs'

// An MCP server with its own authorization server, as remote connectors publish them.
async function oauthService() {
  const seen = { registrations: [], authorizations: [], tokens: [] }
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const base = `http://127.0.0.1:${server.address().port}`
    const url = new URL(req.url, base)
    const json = (status, value, headers = {}) => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value))
    if (url.pathname === '/mcp') return json(401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` })
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(200, { resource: `${base}/mcp`, authorization_servers: [base] })
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return json(200, {
        issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      })
    }
    if (url.pathname === '/register') {
      const registration = JSON.parse(body)
      seen.registrations.push(registration)
      return json(201, { ...registration, client_id: 'client-1' })
    }
    if (url.pathname === '/authorize') {
      seen.authorizations.push(Object.fromEntries(url.searchParams))
      const back = new URL(url.searchParams.get('redirect_uri'))
      back.searchParams.set('code', 'code-1')
      back.searchParams.set('state', url.searchParams.get('state'))
      return res.writeHead(302, { location: back.href }).end()
    }
    if (url.pathname === '/token') {
      seen.tokens.push(Object.fromEntries(new URLSearchParams(body)))
      return json(200, { access_token: 'access-1', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-1' })
    }
    res.writeHead(404).end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, seen, url: `http://127.0.0.1:${server.address().port}/mcp` }
}

test('which connectors sign in with an account, and with what client settings', () => {
  assert.equal(usesOAuth({ url: 'https://mcp.example/mcp' }), true)
  assert.equal(usesOAuth({ url: 'https://mcp.example/mcp', headers: { Authorization: 'Bearer key' } }), false)
  assert.equal(usesOAuth({ url: 'https://mcp.example/mcp', auth: { provider: 'x' } }), false)
  assert.equal(usesOAuth({ command: 'npx', args: ['server'] }), false)
  assert.deepEqual(signInSettings(undefined), { clientName: CLIENT_NAME, clientRegistration: 'dcr' })
  assert.deepEqual(signInSettings({ clientId: 'gh-app', clientSecret: '$SECRET', scope: 'repo' }), { clientId: 'gh-app', scope: 'repo', clientName: CLIENT_NAME })
  assert.match(callbackPage({ ok: false, message: '<script>' }), /&lt;script&gt;/)
})

test('signing in registers Aivory, opens the service page, and stores tokens where connections read them', { timeout: 20_000 }, async (t) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-mcp-auth-'))
  const previous = process.env.PI_CODING_AGENT_DIR
  process.env.PI_CODING_AGENT_DIR = agentDir
  const service = await oauthService()
  t.after(() => {
    service.server.close()
    rmSync(agentDir, { recursive: true, force: true })
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previous
  })
  const opened = []
  // The member approves in the browser: follow the service's redirect back to this computer.
  const auth = new McpSignIn({
    openUrl: (url) => {
      opened.push(url)
      void fetch(url, { redirect: 'manual' }).then((reply) => fetch(reply.headers.get('location')))
    },
  })
  const config = { url: service.url }
  assert.equal(await auth.status('docs', config), 'signed-out')
  await auth.signIn('docs', config)

  assert.equal(opened.length, 1)
  assert.equal(service.seen.registrations[0].client_name, 'Aivory')
  assert.match(service.seen.registrations[0].redirect_uris[0], /^http:\/\/127\.0\.0\.1:\d+\/callback$/)
  assert.equal(service.seen.authorizations[0].code_challenge_method, 'S256')
  assert.equal(service.seen.tokens[0].code, 'code-1')
  assert.equal(await auth.status('docs', config), 'signed-in')
  const stored = JSON.parse(readFileSync(path.join(agentDir, 'mcp-auth.json'), 'utf8'))
  assert.equal(Object.values(stored)[0].tokens.access_token, 'access-1')

  assert.equal(await auth.signOut('docs', config), true)
  assert.equal(await auth.status('docs', config), 'signed-out')
})

test('a sign-in can be cancelled or run out of time, and starting again replaces the earlier one', async () => {
  let release
  const waiting = new Promise((resolve) => { release = resolve })
  const flow = {
    listenForLoopbackSignIn: async () => ({ callback: { close: async () => {} }, redirectUrl: 'http://127.0.0.1:1/callback' }),
    startMcpSignIn: async () => ({ kind: 'redirect', authorizationUrl: 'https://auth.example/authorize', state: 's', redirectUrl: 'http://127.0.0.1:1/callback' }),
    waitForLoopbackSignIn: ({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      void waiting
    }),
    completeMcpSignIn: async () => {},
  }
  const store = { forServer: () => ({}), tokens: () => undefined, remove: () => false }
  // Public servers need no account: no sign-in button for them.
  let probes = 0
  const answers = { 'https://public.example/mcp': false, 'https://mcp.example/mcp': true, 'https://down.example/mcp': null }
  const probing = new McpSignIn({ openUrl: () => {}, loadFlow: async () => flow, loadStore: async () => store, probe: async (url) => { probes++; return answers[url] } })
  assert.equal(await probing.status('public', { url: 'https://public.example/mcp' }), null)
  assert.equal(await probing.status('docs', { url: 'https://mcp.example/mcp' }), 'signed-out')
  assert.equal(await probing.status('docs', { url: 'https://mcp.example/mcp' }), 'signed-out')
  assert.equal(await probing.status('down', { url: 'https://down.example/mcp' }), null)
  await new Promise((resolve) => setImmediate(resolve))
  await probing.status('down', { url: 'https://down.example/mcp' })
  assert.equal(probes, 4, 'answers are remembered; an unreachable server is asked again')
  const auth = new McpSignIn({ openUrl: () => {}, loadFlow: async () => flow, loadStore: async () => store, timeoutMs: 50 })
  const config = { url: 'https://mcp.example/mcp' }

  await assert.rejects(auth.signIn('docs', config), { code: 'mcp_signin_timeout' })
  const slow = new McpSignIn({ openUrl: () => {}, loadFlow: async () => flow, loadStore: async () => store, timeoutMs: 60_000 })
  const first = slow.signIn('docs', config)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(slow.signingIn('docs'), true)
  const second = slow.signIn('docs', config)
  await assert.rejects(first, { code: 'mcp_signin_cancelled' })
  assert.equal(slow.cancel('docs'), true)
  await assert.rejects(second, { code: 'mcp_signin_cancelled' })
  assert.equal(slow.signingIn('docs'), false)
  await assert.rejects(slow.signIn('local', { command: 'npx' }), { code: 'mcp_no_oauth' })
  release()
})

test('a server asks for an account when it refuses a request without one', async () => {
  const reply = (status, headers = {}) => async () => new Response('{}', { status, headers })
  assert.equal(await askForAccount('https://x/mcp', { fetch: reply(401) }), true)
  assert.equal(await askForAccount('https://x/mcp', { fetch: reply(403, { 'www-authenticate': 'Bearer realm="x"' }) }), true)
  assert.equal(await askForAccount('https://x/mcp', { fetch: reply(403) }), false)
  assert.equal(await askForAccount('https://x/mcp', { fetch: reply(400) }), false)
  assert.equal(await askForAccount('https://x/mcp', { fetch: async () => { throw new Error('offline') } }), null)
})
