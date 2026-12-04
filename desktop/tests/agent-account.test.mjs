import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { fork } from 'node:child_process'
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AgentBridge } from '../agent-bridge.cjs'

const hostPath = fileURLToPath(new URL('../agent/host.mjs', import.meta.url))

function startHost(agentDir) {
  const child = fork(hostPath, [], {
    env: { ...process.env, AIVORY_AGENT_HOST: '1', AIVORY_AGENT_DIR: agentDir },
    execArgv: ['--max-old-space-size=384'],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  })
  const events = []
  const waiters = []
  const pending = new Map()
  let nextId = 0
  const ready = new Promise((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`host exited early (${code})`)))
    child.on('message', (message) => {
      if (message.type === 'ready') resolve(message)
      else if (message.type === 'response') {
        const request = pending.get(message.id)
        pending.delete(message.id)
        if (message.ok) request?.resolve(message.result)
        else request?.reject(Object.assign(new Error(message.error.message), { code: message.error.code }))
      } else if (message.type === 'event') {
        events.push(message)
        for (const waiter of [...waiters]) {
          if (waiter.match(message)) {
            waiters.splice(waiters.indexOf(waiter), 1)
            waiter.resolve(message)
          }
        }
      }
    })
  })
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject })
    child.send({ type: 'request', id, method, params })
  })
  const waitFor = (match, timeoutMs = 20_000) => new Promise((resolve, reject) => {
    const existing = events.find(match)
    if (existing) return resolve(existing)
    const timer = setTimeout(() => reject(new Error('timed out waiting for event')), timeoutMs)
    waiters.push({ match, resolve: (value) => { clearTimeout(timer); resolve(value) } })
  })
  return { child, ready, call, waitFor }
}

test('account models go to the server relay with the work key and report credits as cost', { timeout: 30_000 }, async (t) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-account-'))
  const requests = []
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const signingKey = privateKey.export({ type: 'pkcs8', format: 'pem' })
  const digest = (data) => createHash('sha256').update(data).digest('hex')
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const parsed = JSON.parse(body || '{}')
    const token = req.headers['x-api-key'] ?? req.headers.authorization?.slice(7)
    const timestamp = req.headers['x-aivory-work-time']
    const nonce = req.headers['x-aivory-work-nonce']
    const signature = req.headers['x-aivory-work-proof']
    const message = ['aivory/work-proof/v1', timestamp, nonce, req.method, req.url, digest(token ?? ''), digest(body)].join('\0')
    const signed = signature && req.headers['x-aivory-work-body-sha256'] === digest(body)
      && verify(null, Buffer.from(message), publicKey, Buffer.from(signature, 'base64url'))
    requests.push({ url: req.url, auth: req.headers.authorization, key: req.headers['x-api-key'], body: parsed, nonce, signed })
    if (!signed) {
      res.writeHead(401, { 'content-type': 'application/json' })
      return res.end('{"error":{"message":"No valid work proof"}}')
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (req.url.startsWith('/api/work/v1/messages')) {
      const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      event('message_start', { message: { id: 'm1', type: 'message', role: 'assistant', model: parsed.model, content: [], usage: { input_tokens: 1000, output_tokens: 1 } } })
      event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
      event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Claude says hi' } })
      event('content_block_stop', { index: 0 })
      event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 500 } })
      event('message_stop', {})
      return res.end()
    }
    const send = (chunk) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', ...chunk })}\n\n`)
    send({ choices: [{ index: 0, delta: { role: 'assistant', content: 'Account hello' } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    send({ choices: [], usage: { prompt_tokens: 2000, completion_tokens: 1000, total_tokens: 3000 } })
    res.end('data: [DONE]\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const host = startHost(agentDir)
  t.after(() => {
    host.child.kill()
    server.closeAllConnections()
    server.close()
    rmSync(agentDir, { recursive: true, force: true })
  })
  await host.ready

  await assert.rejects(host.call('providers.registerCustom', {
    id: 'aivory', api: 'openai-completions', baseUrl: 'https://x.example.test/v1', models: [{ id: 'm' }],
  }), { code: 'provider_exists' })

  const registered = await host.call('providers.registerAccount', {
    server: origin + '/', apiKey: 'work-key-1', signingKey,
    models: [
      { id: 'aivory-chat', name: 'Aivory Chat', api: 'openai-completions', contextWindow: 256000, maxTokens: 32000, cost: { input: 2, output: 8 } },
      { id: 'aivory-claude', name: 'Aivory Claude', api: 'anthropic-messages', reasoning: true, thinkingLevels: ['off', 'low', 'high'], vision: true, contextWindow: 200000, cost: { input: 30, output: 150 } },
      { id: 'gemini-x', api: 'google-generative-ai' },
    ],
  })
  assert.deepEqual(registered, { ok: true, models: 2 })
  const models = (await host.call('models.list')).filter(({ provider }) => provider === 'aivory')
  assert.deepEqual(models.map(({ id, name, contextWindow }) => [id, name, contextWindow]),
    [['aivory-chat', 'Aivory Chat', 256000], ['aivory-claude', 'Aivory Claude', 200000]])
  assert.deepEqual(models[1].thinkingLevels.filter((level) => level !== 'off'), ['low', 'high'])
  const provider = (await host.call('providers.list')).find(({ id }) => id === 'aivory')
  assert.equal(provider.account, true)

  // Chat Completions go to /api/work/v1 with a bearer key; the reported usage
  // is priced at the account's credit rates (2 and 8 credits per million).
  const chat = await host.call('sessions.create', { provider: 'aivory', modelId: 'aivory-chat' })
  await host.call('session.prompt', { sessionId: chat.sessionId, text: 'Hello account' })
  const chatView = (await host.waitFor(({ event, data }) => event === 'session.view' && data.sessionId === chat.sessionId && !data.running && data.messages.some((m) => m.role === 'assistant'))).data
  const chatReply = chatView.messages.findLast((m) => m.role === 'assistant')
  assert.ok(chatReply.blocks.some((block) => block.text === 'Account hello'))
  assert.equal(chatReply.model, 'aivory/aivory-chat')
  assert.equal(chatReply.usage.input, 2000)
  assert.equal(chatReply.usage.output, 1000)
  assert.ok(Math.abs(chatReply.usage.cost - (2000 * 2 + 1000 * 8) / 1e6) < 1e-9, String(chatReply.usage.cost))
  const chatRequest = requests.find(({ url }) => url === '/api/work/v1/chat/completions')
  assert.equal(chatRequest.auth, 'Bearer work-key-1')
  assert.equal(chatRequest.signed, true)
  assert.equal(chatRequest.body.model, 'aivory-chat')

  // Anthropic models use /api/work so the SDK's /v1/messages lands on the relay.
  const claude = await host.call('sessions.create', { provider: 'aivory', modelId: 'aivory-claude', thinkingLevel: 'off' })
  await host.call('session.prompt', { sessionId: claude.sessionId, text: 'Hello Claude' })
  const claudeView = (await host.waitFor(({ event, data }) => event === 'session.view' && data.sessionId === claude.sessionId && !data.running && data.messages.some((m) => m.role === 'assistant'))).data
  const claudeReply = claudeView.messages.findLast((m) => m.role === 'assistant')
  assert.ok(claudeReply.blocks.some((block) => block.text === 'Claude says hi'), JSON.stringify(claudeReply))
  assert.ok(Math.abs(claudeReply.usage.cost - (1000 * 30 + 500 * 150) / 1e6) < 1e-9, String(claudeReply.usage.cost))
  const claudeRequest = requests.find(({ url }) => url.startsWith('/api/work/v1/messages'))
  assert.equal(claudeRequest.key, 'work-key-1')
  assert.equal(claudeRequest.signed, true)
  assert.notEqual(chatRequest.nonce, claudeRequest.nonce)
  assert.equal(claudeRequest.body.model, 'aivory-claude')

  // A new key replaces the old one; clearing the account removes its models.
  await host.call('providers.registerAccount', { server: origin, apiKey: 'work-key-2', signingKey, models: [{ id: 'aivory-chat', api: 'openai-completions' }] })
  assert.deepEqual((await host.call('models.list')).filter(({ provider }) => provider === 'aivory').map(({ id }) => id), ['aivory-chat'])
  await host.call('providers.unregisterAccount', {})
  assert.equal((await host.call('models.list')).some(({ provider }) => provider === 'aivory'), false)
})

test('the bridge keeps the synced account for the connected server and replays it', async () => {
  const calls = []
  let server = 'https://aivory.example.test'
  let minted
  const expiresAt = Math.floor(Date.now() / 1000) + 900
  const bridge = new AgentBridge({
    fork: () => { throw new Error('not started') }, hostPath: '', agentDir: '/nonexistent', pickDirectory: async () => null,
    send: () => {}, log: { warn: () => {} }, serverBaseUrl: () => server,
    fetchWorkKey: async (url, options) => {
      minted = { url: url.href, ...options }
      return Response.json({ key: 'work-key', expires_at: expiresAt })
    },
  })
  bridge.loadCredentials = async () => ({ keys: {}, oauth: {}, custom: [] })
  bridge.send_ = async (_child, method, params) => { calls.push([method, params]) }

  // Without a running host, nothing starts; the account is kept for replay.
  const { publicKey } = await bridge.request('account.binding')
  const headers = Object.fromEntries(['authorization', 'x-device-id', 'x-client-id', 'x-req-ts', 'x-req-nonce', 'x-req-content-sha256', 'x-req-token']
    .map((name) => [name, `fixture-${name}`]))
  const result = await bridge.request('account.sync', {
    headers: { ...headers, 'x-untrusted': 'drop this' }, server: 'https://other.example.test',
    models: [{ id: 'aivory-chat', name: 'Chat', api: 'openai-responses', contextWindow: 400000, cost: { input: 1.25, output: -3 } }, { id: 'bad', api: 'gemini' }],
  })
  assert.deepEqual(result, { ok: true, models: 1, expiresAt })
  assert.equal(minted.url, 'https://aivory.example.test/api/work/key')
  assert.equal(minted.redirect, 'error')
  assert.deepEqual(JSON.parse(minted.body), { public_key: publicKey })
  assert.equal(minted.headers['x-untrusted'], undefined)
  await bridge.replayCredentials({})
  const [[method, account]] = calls
  assert.equal(method, 'providers.registerAccount')
  assert.equal(account.server, 'https://aivory.example.test')
  assert.equal(account.apiKey, 'work-key')
  assert.equal(createPublicKey(account.signingKey).export({ format: 'jwk' }).x, publicKey)
  assert.deepEqual(account.models[0].cost, { input: 1.25, output: 0, cacheRead: 0, cacheWrite: 0 })
  assert.equal(account.models[0].contextWindow, 400000)

  // After switching servers the old account is not replayed.
  server = 'https://other.example.test'
  calls.length = 0
  await bridge.replayCredentials({})
  assert.equal(calls.length, 0)

  await assert.rejects(bridge.request('account.sync', { key: '', models: [] }), { code: 'invalid_input' })
  server = ''
  await assert.rejects(bridge.request('account.sync', { key: 'k', models: [] }), { code: 'unavailable' })
  assert.deepEqual(await bridge.request('account.clear', {}), { ok: true })
  assert.equal(bridge.account, null)
})
