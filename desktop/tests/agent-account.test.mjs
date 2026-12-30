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
import { createWorkRelayFetch } from '../agent/work-relay.mjs'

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
  const clockOffsetMs = -120_000
  let serverClockOffsetMs = clockOffsetMs
  let rejectedKey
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
    const now = Date.now() + serverClockOffsetMs
    const signed = signature && req.headers['x-aivory-work-body-sha256'] === digest(body)
      && verify(null, Buffer.from(message), publicKey, Buffer.from(signature, 'base64url'))
    requests.push({ url: req.url, target: req.headers['x-aivory-work-target'], auth: req.headers.authorization, key: req.headers['x-api-key'], googleKey: req.headers['x-goog-api-key'], session: req.headers['x-aivory-work-session'], title: req.headers['x-aivory-work-title'], body: parsed, nonce, signed })
    if (!signed) {
      res.writeHead(401, { 'content-type': 'application/json' })
      return res.end('{"error":{"message":"No valid work proof"}}')
    }
    if (token === rejectedKey) {
      res.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      return res.end(JSON.stringify({ error: { message: 'Sign in to Aivory again to use account models.', code: 'authentication_error' } }))
    }
    if (Math.abs(Number(timestamp) - Math.floor(now / 1000)) > 60) {
      res.writeHead(401, { 'content-type': 'application/json', 'x-aivory-work-time-correction': `${nonce}:${now}` })
      return res.end('{"error":{"message":"Work proof outside time window"}}')
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (req.url.startsWith('/api/work/v1beta/models/')) {
      const send = (parts, finishReason) => res.write(`data: ${JSON.stringify({
        candidates: [{ index: 0, content: { role: 'model', parts }, finishReason }],
        usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 100, candidatesTokenCount: 300, thoughtsTokenCount: 200, totalTokenCount: 1500 },
      })}\n\n`)
      const followUp = parsed.contents.some(({ role, parts }) => role === 'user' && parts.some((part) => part.text?.includes('Follow up Gemini')))
      send([{ thought: true, text: 'Gemini thought', thoughtSignature: 'dGhvdWdodA==' }])
      send([{ text: followUp ? 'Gemini follow-up' : 'Gemini says hi', thoughtSignature: 'YW5zd2Vy' }], 'STOP')
      return res.end()
    }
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
    server: origin + '/', apiKey: 'work-key-1', signingKey, clockOffsetMs, identity: 'same-login',
    models: [
      { id: 'aivory-chat', name: 'Aivory Chat', api: 'openai-completions', contextWindow: 256000, maxTokens: 32000, cost: { input: 2, output: 8 } },
      { id: 'aivory-claude', name: 'Aivory Claude', api: 'anthropic-messages', reasoning: true, thinkingLevels: ['off', 'low', 'high'], vision: true, contextWindow: 200000, cost: { input: 30, output: 150 } },
      { id: 'studio-pro', name: 'Gemini Pro', api: 'google-generative-ai', geminiModel: 'gemini-3.1-pro-preview', reasoning: true, thinkingLevels: ['low', 'medium', 'high'], vision: true, contextWindow: 1000000, maxTokens: 64000, cost: { input: 2, output: 8, cacheRead: 0.5 } },
      { id: 'studio-flash', name: 'Gemini Flash', api: 'google-generative-ai', geminiModel: 'gemini-2.5-flash', reasoning: true, thinkingLevels: ['off', 'low', 'high'] },
    ],
  })
  assert.deepEqual(registered, { ok: true, models: 4 })
  const models = (await host.call('models.list')).filter(({ provider }) => provider === 'aivory')
  assert.deepEqual(models.map(({ id, name, contextWindow }) => [id, name, contextWindow]),
    [['aivory-chat', 'Aivory Chat', 256000], ['aivory-claude', 'Aivory Claude', 200000], ['studio-pro', 'Gemini Pro', 1000000], ['studio-flash', 'Gemini Flash', 1048576]])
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
  // Each request names its task so the relay can keep it on one channel.
  assert.equal(chatRequest.session, chat.sessionId)
  assert.equal(decodeURIComponent(chatRequest.title), 'Hello account')

  const title = await host.waitFor(({ event, data }) => event === 'tool.call' && data.name === 'aivory:generate_title')
  assert.deepEqual(title.data.arguments, { text: 'Hello account', session_id: chat.sessionId, session_title: 'Hello account' })
  await host.call('tools.respond', { requestId: title.data.requestId, ok: true, result: { title: 'Account greeting' } })
  await host.waitFor(({ event, data }) => event === 'session.state' && data.sessionId === chat.sessionId && data.name === 'Account greeting')
  assert.equal(requests.length, 1)

  // Anthropic models use /api/work so the SDK's /v1/messages lands on the relay.
  serverClockOffsetMs += 120_000
  const claude = await host.call('sessions.create', { provider: 'aivory', modelId: 'aivory-claude', thinkingLevel: 'off' })
  await host.call('session.prompt', { sessionId: claude.sessionId, text: 'Hello Claude' })
  const claudeView = (await host.waitFor(({ event, data }) => event === 'session.view' && data.sessionId === claude.sessionId && !data.running && data.messages.some((m) => m.role === 'assistant'))).data
  const claudeReply = claudeView.messages.findLast((m) => m.role === 'assistant')
  assert.ok(claudeReply.blocks.some((block) => block.text === 'Claude says hi'), JSON.stringify(claudeReply))
  assert.ok(Math.abs(claudeReply.usage.cost - (1000 * 30 + 500 * 150) / 1e6) < 1e-9, String(claudeReply.usage.cost))
  const claudeAttempts = requests.filter(({ url }) => url.startsWith('/api/work/v1/messages'))
  assert.equal(claudeAttempts.length, 2)
  const [staleRequest, claudeRequest] = claudeAttempts
  assert.deepEqual(staleRequest, claudeRequest)
  assert.equal(claudeRequest.key, 'work-key-1')
  assert.equal(claudeRequest.signed, true)
  assert.equal(claudeRequest.session, claude.sessionId)
  assert.notEqual(claude.sessionId, chat.sessionId)
  assert.notEqual(chatRequest.nonce, claudeRequest.nonce)
  assert.equal(claudeRequest.body.model, 'aivory-claude')

  const pro = await host.call('sessions.create', { provider: 'aivory', modelId: 'studio-pro', thinkingLevel: 'medium' })
  const image = { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==' }
  const reply = (sessionId, text) => host.waitFor(({ event, data }) => event === 'session.view' && data.sessionId === sessionId && !data.running &&
    data.messages.at(-1)?.blocks.some((block) => block.text === text))
  await host.call('session.prompt', { sessionId: pro.sessionId, text: 'Hello Gemini', images: [image] })
  const appended = await host.waitFor(({ event, data }) =>
    event === 'session.append' && data.sessionId === pro.sessionId && data.message.role === 'user')
  const messageId = appended.data.message.id
  assert.deepEqual(await host.call('session.image', { sessionId: pro.sessionId, messageId, index: 0 }), image)
  const proView = (await reply(pro.sessionId, 'Gemini says hi')).data
  assert.equal(proView.messages.find(({ role }) => role === 'user').id, messageId)
  const proReply = proView.messages.at(-1)
  assert.equal(proReply.model, 'aivory/studio-pro')
  assert.ok(proReply.blocks.some((block) => block.kind === 'thinking' && block.text === 'Gemini thought'))
  assert.deepEqual([proReply.usage.input, proReply.usage.output, proReply.usage.cacheRead], [900, 500, 100])
  assert.ok(Math.abs(proReply.usage.cost - 0.00585) < 1e-9)
  const proRequest = requests.find(({ url }) => url.startsWith('/api/work/v1beta/models/studio-pro:'))
  assert.equal(proRequest.url, '/api/work/v1beta/models/studio-pro:streamGenerateContent?alt=sse')
  assert.equal(proRequest.target, proRequest.url)
  assert.equal(proRequest.auth, 'Bearer work-key-1')
  assert.equal(proRequest.googleKey, undefined)
  assert.equal(proRequest.signed, true)
  assert.equal(proRequest.session, pro.sessionId)
  assert.deepEqual(proRequest.body.generationConfig.thinkingConfig, { includeThoughts: true, thinkingLevel: 'MEDIUM' })
  assert.equal(proRequest.body.generationConfig.maxOutputTokens, 64000)
  assert.deepEqual(proRequest.body.contents.flatMap(({ parts }) => parts).find(({ inlineData }) => inlineData)?.inlineData, image)
  assert.ok(proRequest.body.tools[0].functionDeclarations.length > 0)

  await host.call('session.prompt', { sessionId: pro.sessionId, text: 'Follow up Gemini' })
  await reply(pro.sessionId, 'Gemini follow-up')
  const followUp = requests.find(({ body }) => body.contents?.some(({ role, parts }) => role === 'user' && parts.some((part) => part.text?.includes('Follow up Gemini'))))
  assert.ok(followUp.body.contents.find(({ role }) => role === 'model').parts.some(({ thoughtSignature }) => thoughtSignature === 'YW5zd2Vy'))

  const flash = await host.call('sessions.create', { provider: 'aivory', modelId: 'studio-flash', thinkingLevel: 'low' })
  await host.call('session.prompt', { sessionId: flash.sessionId, text: 'Hello Flash' })
  await reply(flash.sessionId, 'Gemini says hi')
  const flashRequest = requests.find(({ url }) => url.startsWith('/api/work/v1beta/models/studio-flash:'))
  assert.deepEqual(flashRequest.body.generationConfig.thinkingConfig, { includeThoughts: true, thinkingBudget: 2048 })

  for (const [task, url, answer] of [
    [chat, chatRequest.url, 'Account hello'],
    [flash, flashRequest.url, 'Gemini says hi'],
  ]) {
    const handoff = await host.call('sessions.handoff', { sessionId: task.sessionId, goal: 'Continue this task' })
    assert.equal(handoff.draft, answer)
    assert.equal(requests.at(-1).url, url)
    assert.equal(requests.at(-1).signed, true)
  }

  const account = { server: origin, signingKey, clockOffsetMs: serverClockOffsetMs, models: [{ id: 'aivory-chat', api: 'openai-completions' }] }
  const firstRun = await host.waitFor(({ event, data }) => event === 'session.finished' && data.sessionId === chat.sessionId)
  rejectedKey = 'work-key-1'
  const beforeRenew = requests.length
  await host.call('session.prompt', { sessionId: chat.sessionId, text: 'Continue after renewal' })
  const renewal = await host.waitFor(({ event }) => event === 'account.renew')
  await host.call('providers.registerAccount', { ...account, apiKey: 'work-key-2', identity: 'same-login' })
  const resumed = await host.waitFor(({ event, data }) => event === 'session.finished' &&
    data.sessionId === chat.sessionId && data.runId !== firstRun.data.runId)
  assert.equal(resumed.data.status, 'done')
  const attempts = requests.slice(beforeRenew)
  assert.deepEqual(attempts.map(({ auth, signed }) => [auth, signed]), [['Bearer work-key-1', true], ['Bearer work-key-2', true]])
  assert.equal(attempts[0].session, chat.sessionId)
  assert.equal(attempts[1].session, chat.sessionId)
  assert.deepEqual(attempts[0].body, attempts[1].body)
  assert.notEqual(attempts[0].nonce, attempts[1].nonce)

  // A wake or online event refreshes proactively, and an expired key triggers
  // the same renewal when no network event reached the app.
  rejectedKey = 'work-key-2'
  const beforeReconnect = requests.length
  assert.deepEqual(await host.call('account.refresh', {}), { requested: true })
  assert.deepEqual(await host.call('account.refresh', {}), { requested: true })
  const reconnect = await host.waitFor(({ event, data }) => event === 'account.renew' && data.id !== renewal.data.id)
  const afterReconnect = host.call('sessions.handoff', { sessionId: chat.sessionId, goal: 'Continue after network changed' })
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(requests.length, beforeReconnect)
  await host.call('providers.registerAccount', { ...account, apiKey: 'work-key-3', identity: 'same-login' })
  assert.equal((await afterReconnect).draft, 'Account hello')
  assert.deepEqual(requests.slice(beforeReconnect).map(({ auth }) => auth), ['Bearer work-key-3'])

  const beforeExpiry = requests.length
  await host.call('providers.registerAccount', { ...account, apiKey: 'expired-key', identity: 'same-login', validUntil: Date.now() - 1 })
  const afterExpiry = host.call('sessions.handoff', { sessionId: chat.sessionId, goal: 'Continue after standby' })
  const expired = await host.waitFor(({ event, data }) => event === 'account.renew' && ![renewal.data.id, reconnect.data.id].includes(data.id))
  assert.equal(requests.length, beforeExpiry)
  await host.call('providers.registerAccount', { ...account, apiKey: 'work-key-4', identity: 'same-login' })
  assert.equal((await afterExpiry).draft, 'Account hello')
  assert.deepEqual(requests.slice(beforeExpiry).map(({ auth }) => auth), ['Bearer work-key-4'])

  rejectedKey = 'work-key-4'
  const beforeSwitch = requests.length
  const handoff = host.call('sessions.handoff', { sessionId: chat.sessionId, goal: 'Continue this task' })
  const failed = assert.rejects(handoff, { code: 'handoff_failed', message: /Sign in to Aivory again/ })
  const previousRenewals = [renewal.data.id, reconnect.data.id, expired.data.id]
  await host.waitFor(({ event, data }) => event === 'account.renew' && !previousRenewals.includes(data.id))
  await host.call('providers.registerAccount', { ...account, apiKey: 'other-key', identity: 'another-login' })
  await failed
  assert.equal(requests.length, beforeSwitch + 1, 'the old request is never sent with a different login session')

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
  assert.deepEqual(await bridge.request('account.refresh'), { requested: false })
  const { publicKey } = await bridge.request('account.binding')
  const headers = Object.fromEntries(['authorization', 'x-device-id', 'x-client-id', 'x-req-ts', 'x-req-nonce', 'x-req-content-sha256', 'x-req-token']
    .map((name) => [name, `fixture-${name}`]))
  const result = await bridge.request('account.sync', {
    headers: { ...headers, 'x-untrusted': 'drop this' }, server: 'https://other.example.test',
    models: [{ id: 'aivory-chat', name: 'Chat', api: 'openai-responses', contextWindow: 400000, cost: { input: 1.25, output: -3 } }, { id: 'studio-pro', api: 'google-generative-ai', geminiModel: 'gemini-3.1-pro-preview' }, { id: 'bad', api: 'gemini' }],
  })
  assert.deepEqual(result, { ok: true, models: 2, expiresAt })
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
  assert.equal(account.models[1].geminiModel, 'gemini-3.1-pro-preview')

  // A fast local clock can make the new credential appear already expired.
  // The server's time calibrates signing and leaves the full renewal interval.
  const serverTime = Date.now() - 1_200_000
  bridge.fetchWorkKey = async () => Response.json({
    key: 'work-key', server_time: serverTime, expires_at: Math.floor(serverTime / 1000) + 900,
  })
  const calibrated = await bridge.request('account.sync', {
    headers, models: [{ id: 'aivory-chat', api: 'openai-responses' }],
  })
  assert.ok(calibrated.expiresInMs > 898_000 && calibrated.expiresInMs <= 900_000)
  assert.ok(Math.abs(bridge.currentAccount().clockOffsetMs + 1_200_000) < 1000)

  const iat = Math.floor(serverTime / 1000)
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const legacyKey = `${encode({ typ: 'wk+jwt' })}.${encode({ uid: 'user', sid: 'login', iat, exp: iat + 900 })}.test-signature`
  bridge.fetchWorkKey = async () => Response.json({ key: legacyKey, expires_at: iat + 900 })
  const legacy = await bridge.request('account.sync', { headers, models: [{ id: 'aivory-chat', api: 'openai-responses' }] })
  assert.ok(legacy.expiresInMs > 898_000 && legacy.expiresInMs <= 900_000)
  assert.ok(Math.abs(bridge.currentAccount().clockOffsetMs + 1_200_000) < 1500)
  assert.equal(bridge.currentAccount().identity, JSON.stringify([server, publicKey, 'user', 'login']))

  // An idle host can recover an expired credential without dropping its models.
  bridge.account.validUntil = Date.now() - 1
  calls.length = 0
  await bridge.replayCredentials({})
  assert.equal(calls[0][0], 'providers.registerAccount')
  assert.ok(calls[0][1].validUntil < Date.now())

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

test('a work relay request retries at most once and only for a correction tied to its nonce', async (t) => {
  let attempts = 0
  let mode = 'legacy'
  const server = http.createServer((req, res) => {
    attempts++
    if (mode !== 'legacy') {
      const nonce = mode === 'cache' ? 'another-request' : req.headers['x-aivory-work-nonce']
      res.setHeader('x-aivory-work-time-correction', `${nonce}:${Date.now()}`)
    }
    res.writeHead(401)
    res.end('relay rejection')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const origin = `http://127.0.0.1:${server.address().port}`
  const { privateKey } = generateKeyPairSync('ed25519')
  const relayFetch = createWorkRelayFetch(origin, 'test-work-key', privateKey.export({ type: 'pkcs8', format: 'pem' }))
  for (const [scenario, expected] of [['legacy', 1], ['cache', 1], ['time', 2]]) {
    mode = scenario
    attempts = 0
    const response = await relayFetch(origin + '/api/work/v1/responses', { method: 'POST', body: '{}' })
    assert.equal(response.status, 401)
    assert.equal(await response.text(), 'relay rejection')
    assert.equal(attempts, expected, scenario)
  }
})

test('a delayed time rejection retries with a fresh timestamp and the same nonce', async (t) => {
  let wallTime = 1_800_000_000_000
  let elapsed = 0
  const delay = 147_000
  const clockOffset = -120_000
  const attempts = []
  t.mock.method(Date, 'now', () => wallTime)
  t.mock.method(performance, 'now', () => elapsed)
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    const nonce = headers.get('x-aivory-work-nonce')
    attempts.push({
      nonce,
      time: Number(headers.get('x-aivory-work-time')),
      proof: headers.get('x-aivory-work-proof'),
      authorization: headers.get('authorization'),
    })
    if (attempts.length > 1) return new Response(null, { status: 204 })
    const serverTime = wallTime + clockOffset + 61_000
    wallTime += delay
    elapsed += delay
    return new Response('relay rejection', {
      status: 401,
      headers: { 'x-aivory-work-time-correction': `${nonce}:${serverTime}` },
    })
  })

  const origin = 'https://work.example'
  const { privateKey } = generateKeyPairSync('ed25519')
  const signingKey = privateKey.export({ type: 'pkcs8', format: 'pem' })
  const relayFetch = createWorkRelayFetch(origin, 'test-work-key', signingKey, clockOffset)
  const response = await relayFetch(origin + '/api/work/v1/responses', { method: 'POST', body: '{}' })
  assert.equal(response.status, 204)
  assert.equal(attempts.length, 2)
  const [first, retry] = attempts
  assert.equal(retry.nonce, first.nonce)
  assert.equal(retry.authorization, first.authorization)
  assert.equal(retry.time, first.time + delay / 1000)
  assert.notEqual(retry.proof, first.proof)
})

test('credential renewal retries only the relay sign-in rejection, once', async (t) => {
  const signIn = 'Sign in to Aivory again to use account models.'
  let message = signIn
  const authorizations = []
  const server = http.createServer((req, res) => {
    authorizations.push(req.headers.authorization)
    res.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'private, no-store' })
    res.end(JSON.stringify({ error: { message } }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const origin = `http://127.0.0.1:${server.address().port}`
  const { privateKey } = generateKeyPairSync('ed25519')
  const signingKey = privateKey.export({ type: 'pkcs8', format: 'pem' })
  const oldFetch = createWorkRelayFetch(origin, 'old-key', signingKey)
  const newFetch = createWorkRelayFetch(origin, 'new-key', signingKey)
  let renewals = 0
  const renew = () => { renewals++; return newFetch }
  const request = () => oldFetch(`${origin}/api/work/v1/responses`, { method: 'POST', body: '{}' }, { renew })
  const rejected = await request()
  assert.equal((await rejected.json()).error.message, signIn)
  assert.deepEqual(authorizations.splice(0), ['Bearer old-key', 'Bearer new-key'])
  assert.equal(renewals, 1)

  message = 'A duplicate Aivory work request was rejected.'
  const duplicate = await request()
  assert.equal((await duplicate.json()).error.message, message)
  assert.deepEqual(authorizations, ['Bearer old-key'])
  assert.equal(renewals, 1)
})
