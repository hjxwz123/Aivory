import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { fork } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadWorkSdk } from '../agent/sdk-identity.mjs'
import { AgentHost, attachedFiles, promptImages } from '../agent/host.mjs'
import { toolPrefix } from '../agent/work-mcp.mjs'
import { installBundledSkills } from '../user-data.cjs'

const hostPath = fileURLToPath(new URL('../agent/host.mjs', import.meta.url))

function isTitleRequest(body) {
  const prompt = body.systemInstruction ?? body.messages?.find(({ role }) => role === 'system' || role === 'developer')?.content
  return JSON.stringify(prompt ?? '').includes('Write a short task title')
}

// A minimal OpenAI-compatible endpoint: the first request asks for the `read`
// tool, the follow-up (which carries the tool result) answers in two chunks.
function mockProvider({
  toolName = 'read', args = { path: 'note.txt' }, replyDelay = 120, title = 'Task overview',
} = {}) {
  const requests = []
  const titleRequests = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', async () => {
      const parsed = JSON.parse(body || '{}')
      const request = { url: req.url, auth: req.headers.authorization, userAgent: req.headers['user-agent'], parsed }
      const send = (chunk) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', ...chunk })}\n\n`)
      if (isTitleRequest(parsed)) {
        titleRequests.push(request)
        const result = await title
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        send({ choices: [{ index: 0, delta: { role: 'assistant', content: result }, finish_reason: 'stop' }] })
        return res.end('data: [DONE]\n\n')
      }
      requests.push(request)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      if (!(parsed.messages ?? []).some((message) => message.role === 'tool')) {
        send({ choices: [{ index: 0, delta: { role: 'assistant', content: 'Reading.' } }] })
        send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: toolName, arguments: JSON.stringify(args) } }] } }] })
        send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } })
        res.end('data: [DONE]\n\n')
      } else {
        // Spaced like a real stream so the host's 60 ms streaming tick fires mid-reply.
        const chunks = [
          { choices: [{ index: 0, delta: { role: 'assistant', content: 'It says ' } }] },
          { choices: [{ index: 0, delta: { content: 'hello.' } }] },
          { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 3, total_tokens: 33 } },
        ]
        let index = 0
        const next = () => {
          if (index < chunks.length) { send(chunks[index++]); setTimeout(next, replyDelay) } else res.end('data: [DONE]\n\n')
        }
        next()
      }
    })
  })
  return { server, requests, titleRequests }
}

function startHost(agentDir, env = {}) {
  const child = fork(hostPath, [], {
    // Global memory stays inside the test's folder unless a test picks one.
    env: { ...process.env, AIVORY_AGENT_HOST: '1', AIVORY_AGENT_DIR: agentDir, AIVORY_HOME: path.join(agentDir, 'home'), ...env },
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
  return { child, ready, call, events, waitFor }
}

const cleanup = []
after(() => { for (const fn of cleanup.reverse()) fn() })

test('native Gemini streams a thought and an answer with the selected reasoning level', { timeout: 20_000 }, async (t) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-gemini-'))
  const requests = []
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const parsed = JSON.parse(body)
    requests.push({ url: req.url, key: req.headers['x-goog-api-key'], body: parsed })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (parts, finishReason) => res.write(`data: ${JSON.stringify({
      candidates: [{ index: 0, content: { role: 'model', parts }, finishReason }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, totalTokenCount: 13 },
    })}\n\n`)
    if (isTitleRequest(parsed)) {
      send([{ text: 'Gemini title' }], 'STOP')
      return res.end()
    }
    send([{ text: 'Gemini thought', thought: true }])
    send([{ text: 'Gemini answer' }], 'STOP')
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const host = startHost(agentDir)
  t.after(() => {
    host.child.kill()
    server.closeAllConnections()
    server.close()
    rmSync(agentDir, { recursive: true, force: true })
  })
  await host.ready
  const modelId = 'gemini-3.1-pro-preview'
  await host.call('providers.registerCustom', {
    id: 'sandbox-gemini', api: 'google-generative-ai', baseUrl: `http://127.0.0.1:${server.address().port}/v1beta`,
    apiKey: 'test-google-key', models: [{ id: modelId, thinkingLevels: ['low', 'medium', 'high'] }],
  })
  const model = (await host.call('models.list')).find(({ provider }) => provider === 'sandbox-gemini')
  assert.deepEqual(model.thinkingLevels, ['low', 'medium', 'high'])
  const { sessionId } = await host.call('sessions.create', { provider: 'sandbox-gemini', modelId, thinkingLevel: 'medium' })
  await assert.rejects(host.call('session.setThinkingLevel', { sessionId, level: 'off' }), { code: 'invalid_input' })
  await host.call('session.prompt', { sessionId, text: 'Say hello' })
  const { data } = await host.waitFor(({ event, data }) => event === 'session.view' && !data.running)
  assert.equal(data.retry, null, JSON.stringify(data.retry))
  assert.ok(data.messages.at(-1).blocks.some((block) => block.kind === 'thinking' && block.text === 'Gemini thought'))
  assert.ok(data.messages.at(-1).blocks.some((block) => block.kind === 'text' && block.text === 'Gemini answer'))
  const [request] = requests
  assert.match(request.url, /\/v1beta\/models\/gemini-3\.1-pro-preview:streamGenerateContent\?alt=sse/)
  assert.equal(request.key, 'test-google-key')
  assert.deepEqual(request.body.generationConfig.thinkingConfig, { includeThoughts: true, thinkingLevel: 'MEDIUM' })
  await host.waitFor(({ event, data }) => event === 'session.state' && data.name === 'Gemini title')
  const titleRequest = requests.find(({ body }) => isTitleRequest(body))
  assert.equal(titleRequest.url, request.url)
  assert.equal(titleRequest.key, request.key)
  assert.equal(titleRequest.body.generationConfig?.maxOutputTokens, undefined)
})

test('a Responses title keeps the turn model and its default output limit, and open sessions follow changed endpoints', { timeout: 15_000 }, async (t) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-responses-title-'))
  const requests = []
  const started = Promise.withResolvers()
  const rotating = Promise.withResolvers()
  const disconnected = Promise.withResolvers()
  const release = Promise.withResolvers()
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const parsed = JSON.parse(body)
    requests.push({ url: req.url, auth: req.headers.authorization, body: parsed })
    if (requests.length === 1) {
      started.resolve()
      await release.promise
    }
    if (req.url === '/new/responses' && JSON.stringify(parsed.input).includes('Hold for rotation')) {
      res.once('close', disconnected.resolve)
      rotating.resolve()
      return
    }
    const title = !parsed.tools?.length
    const text = title ? 'Responses title' : 'Responses answer'
    const id = title ? 'resp_title' : 'resp_answer'
    const item = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [
      { type: 'output_text', text, annotations: [] },
    ] }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    send('response.created', { response: { id, status: 'in_progress', output: [] } })
    send('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } })
    send('response.output_text.delta', { output_index: 0, content_index: 0, delta: text })
    send('response.output_item.done', { output_index: 0, item })
    send('response.completed', { response: { id, status: 'completed', output: [item] } })
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const host = startHost(agentDir)
  t.after(() => {
    host.child.kill()
    server.closeAllConnections()
    server.close()
    rmSync(agentDir, { recursive: true, force: true })
  })
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'turn-provider', api: 'openai-responses', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'responses-key', models: [{ id: 'work-responses' }],
  })
  await host.call('providers.registerCustom', {
    id: 'second-provider', api: 'openai-responses', baseUrl: `http://127.0.0.1:${server.address().port}/other`,
    apiKey: 'other-key', models: [{ id: 'other-model' }],
  })
  const { sessionId } = await host.call('sessions.create', { provider: 'turn-provider', modelId: 'work-responses' })
  await host.call('session.prompt', { sessionId, text: 'Summarize these findings' })
  await started.promise
  await host.call('session.setModel', { sessionId, provider: 'second-provider', modelId: 'other-model' })
  release.resolve()
  await host.waitFor(({ event, data }) => event === 'session.state' && data.name === 'Responses title')
  assert.deepEqual(requests.map(({ url, auth, body }) => [url, auth, body.model]), [
    ['/v1/responses', 'Bearer responses-key', 'work-responses'],
    ['/v1/responses', 'Bearer responses-key', 'work-responses'],
  ])
  assert.ok(!Object.hasOwn(requests[1].body, 'max_output_tokens'))

  await host.call('providers.registerCustom', {
    id: 'second-provider', api: 'openai-responses', baseUrl: `http://127.0.0.1:${server.address().port}/new`,
    apiKey: 'new-key', models: [{ id: 'other-model' }],
  })
  await host.call('session.prompt', { sessionId, text: 'Follow up' })
  await host.waitFor(({ event, data }) => event === 'session.view' && !data.running && data.messages.filter((m) => m.role === 'assistant').length === 2)
  assert.deepEqual(requests.slice(2).map(({ url, auth, body }) => [url, auth, body.model]), [
    ['/new/responses', 'Bearer new-key', 'other-model'],
  ])
  await host.call('session.prompt', { sessionId, text: 'Hold for rotation' })
  await rotating.promise
  await host.call('providers.registerCustom', {
    id: 'second-provider', api: 'openai-responses', baseUrl: `http://127.0.0.1:${server.address().port}/without-key`,
    models: [{ id: 'other-model' }],
  })
  await disconnected.promise
  await host.waitFor(({ event, data }) => event === 'session.finished' && data.sessionId === sessionId && ['aborted', 'error'].includes(data.status))
  const failureCount = host.events.filter(({ event }) => event === 'session.finished').length
  await host.call('session.prompt', { sessionId, text: 'Check the cleared credential' })
  await host.waitFor(({ event, data }) => event === 'session.finished' && data.sessionId === sessionId && data.status === 'error'
    && host.events.filter((item) => item.event === 'session.finished').length > failureCount)
  assert.equal(requests.length, 4)
  await host.call('providers.unregisterCustom', { id: 'second-provider' })
  assert.equal((await host.call('session.get', { sessionId })).model, null)
})

test('a recovered upstream stream clears its retry notice', { timeout: 20_000 }, async (t) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-auto-retry-'))
  let requests = 0
  const titleRequests = []
  const firstTitle = Promise.withResolvers()
  const retriedTitle = Promise.withResolvers()
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const parsed = JSON.parse(body)
    const send = (delta, finish_reason) => res.write(`data: ${JSON.stringify({
      id: 'retry-test', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`)
    if (isTitleRequest(parsed)) {
      titleRequests.push(parsed)
      if (titleRequests.length === 1) {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end('{"error":{"message":"Endpoint unavailable"}}', firstTitle.resolve)
      } else {
        retriedTitle.resolve(() => {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          send({ role: 'assistant', content: 'Late title' }, 'stop')
          res.end('data: [DONE]\n\n')
        })
      }
      return
    }
    requests += 1
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (requests === 1) {
      send({ role: 'assistant', content: 'Partial' }, null)
      setTimeout(() => res.destroy(), 120)
      return
    }
    // Finish the follow-up after the first title failure has been processed.
    if (requests > 2) await new Promise((resolve) => setTimeout(resolve, 100))
    send({ role: 'assistant', content: 'Recovered' }, 'stop')
    res.end('data: [DONE]\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const host = startHost(agentDir)
  t.after(() => {
    host.child.kill()
    server.closeAllConnections()
    server.close()
    rmSync(agentDir, { recursive: true, force: true })
  })
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'retry-mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1' }],
  })
  const { sessionId } = await host.call('sessions.create', { provider: 'retry-mock', modelId: 'mock-1' })
  await host.call('session.prompt', { sessionId, text: 'Retry this request' })
  await host.waitFor(({ event, data }) => event === 'session.notice' && data.kind === 'retry')
  await host.waitFor(({ event, data }) => event === 'session.noticeCleared' && data.kind === 'retry')
  const { data } = await host.waitFor(({ event, data }) => event === 'session.view' && !data.running)
  assert.equal(data.retry, null)
  assert.equal(data.messages.at(-1).blocks[0].text, 'Recovered')

  await firstTitle.promise
  await host.call('session.prompt', { sessionId, text: 'A follow-up message' })
  const respond = await retriedTitle.promise
  assert.deepEqual(titleRequests.map(({ messages }) => messages.find(({ role }) => role === 'user').content),
    ['Retry this request', 'Retry this request'])
  await host.call('sessions.rename', { sessionId, name: 'Manual title' })
  respond()
  assert.equal((await host.call('session.get', { sessionId })).name, 'Manual title')
})

test('Pi compacts older context and retains the transcript and recent turns', { timeout: 20_000 }, async (t) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-compaction-'))
  writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({
    compaction: { reserveTokens: 1024, keepRecentTokens: 20 },
  }))
  const requests = []
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const { messages } = JSON.parse(body)
    requests.push(messages)
    const system = messages.find(({ role }) => role === 'system')?.content ?? ''
    const chat = system.includes('Aivory Work Mode')
    const content = chat ? 'A response with enough words to keep the recent turn.' : 'Compacted history'
    const prompt_tokens = chat && messages.filter(({ role }) => role === 'user').length === 2 ? 3900 : 60
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({
      id: 'compaction-test', object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens, completion_tokens: 20, total_tokens: prompt_tokens + 20 },
    })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const host = startHost(agentDir)
  t.after(() => {
    host.child.kill()
    server.closeAllConnections()
    server.close()
    rmSync(agentDir, { recursive: true, force: true })
  })
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'compact-mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1', contextWindow: 4096 }],
  })
  const { sessionId } = await host.call('sessions.create', { provider: 'compact-mock', modelId: 'mock-1' })
  for (const [index, text] of ['Earlier prompt', 'Recent prompt', 'Follow-up'].entries()) {
    await host.call('session.prompt', { sessionId, text })
    await host.waitFor(({ event, data }) => event === 'session.view' && !data.running &&
      data.messages.filter(({ role }) => role === 'user').length === index + 1)
  }
  const view = await host.call('session.get', { sessionId })
  assert.ok(view.messages.some((message) => message.kind === 'compaction'))
  assert.deepEqual(view.messages.filter(({ role }) => role === 'user').map((message) => message.blocks[0].text),
    ['Earlier prompt', 'Recent prompt', 'Follow-up'])
  assert.match(JSON.stringify(requests.at(-1)), /Compacted history/)
})

test('the member compaction limit lowers the threshold below the model window and never raises it', { timeout: 20_000 }, async (t) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-compaction-limit-'))
  // No reserve here: the limit works from Pi's default reserve (16384).
  writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 20 } }))
  const requests = []
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const { messages } = JSON.parse(body)
    requests.push(messages)
    const system = messages.find(({ role }) => role === 'system')?.content ?? ''
    const chat = system.includes('Aivory Work Mode')
    const last = JSON.stringify(messages.findLast(({ role }) => role === 'user')?.content ?? '')
    const content = chat ? 'A response with enough words to keep the recent turn.' : 'Compacted history'
    // 50K tokens: under a 1M window's threshold, over a 64K limit's (64000 - 16384).
    const prompt_tokens = chat && last.includes('Recent prompt') ? 50_000 : 60
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({
      id: 'compaction-limit-test', object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens, completion_tokens: 20, total_tokens: prompt_tokens + 20 },
    })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const host = startHost(agentDir)
  t.after(() => {
    host.child.kill()
    server.closeAllConnections()
    server.close()
    rmSync(agentDir, { recursive: true, force: true })
  })
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'limit-mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'wide-1', contextWindow: 1_000_000 }, { id: 'narrow-1', contextWindow: 32_000 }],
  })
  const { sessionId } = await host.call('sessions.create', { provider: 'limit-mock', modelId: 'wide-1' })
  const send = async (text, count) => {
    await host.call('session.prompt', { sessionId, text })
    await host.waitFor(({ event, data }) => event === 'session.view' && !data.running &&
      data.messages.filter(({ role }) => role === 'user').length === count)
  }
  await send('Earlier prompt', 1)
  await send('Recent prompt', 2)
  let view = await host.call('session.get', { sessionId })
  assert.ok(!view.messages.some((message) => message.kind === 'compaction'), 'the model window alone does not compact at 50K')
  assert.equal(view.contextUsage.limit, null)
  assert.equal(view.contextUsage.contextWindow, 1_000_000)

  await host.call('tools.sync', { features: { compactionLimit: 64_000 } })
  const state = await host.waitFor(({ event, data }) => event === 'session.state' && data.sessionId === sessionId && data.contextUsage?.limit === 64_000)
  assert.equal(state.data.contextUsage.contextWindow, 1_000_000)
  assert.ok(Math.abs(state.data.contextUsage.percent - (state.data.contextUsage.tokens / 64_000) * 100) < 1e-9)

  await send('Follow-up', 3)
  view = await host.call('session.get', { sessionId })
  assert.ok(view.messages.some((message) => message.kind === 'compaction'), 'the limit compacts before the next response')
  assert.match(JSON.stringify(requests.at(-1)), /Compacted history/)

  // A model whose own window is below the limit keeps its own threshold.
  await host.call('session.setModel', { sessionId, provider: 'limit-mock', modelId: 'narrow-1' })
  view = await host.call('session.get', { sessionId })
  assert.equal(view.contextUsage.limit, null)
  assert.equal(view.contextUsage.contextWindow, 32_000)
})

test('a new task is listed and saved before its first reply, and a turn the app closed in shows stopped with a retry', { timeout: 30_000 }, async (t) => {
  // The provider takes the request and never answers, like a connection that hangs.
  let requestSent
  const sent = new Promise((resolve) => { requestSent = resolve })
  const server = http.createServer((req) => { req.resume(); requestSent() })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-early-'))
  let host = startHost(agentDir)
  t.after(() => { host.child.kill(); rmSync(agentDir, { recursive: true, force: true }) })
  await host.ready
  const provider = {
    id: 'hang', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'test-key', models: [{ id: 'slow-1' }],
  }
  await host.call('providers.registerCustom', provider)

  // Stop before any reply: the task is listed, named after the request, and stopping is prompt.
  const first = await host.call('sessions.create', {})
  await host.call('session.prompt', { sessionId: first.sessionId, text: 'Summarize the quarterly numbers' })
  const listed = (await host.call('sessions.list', {})).find((row) => row.id === first.sessionId)
  assert.equal(listed?.title, 'Summarize the quarterly numbers')
  assert.equal(listed?.running, true)
  assert.ok(existsSync(listed.path), 'the session file exists before any reply')
  await sent
  const started = Date.now()
  await host.call('session.abort', { sessionId: first.sessionId })
  assert.ok(Date.now() - started < 5_000, 'stopping does not wait for the hung request')
  const stopped = await host.call('session.get', { sessionId: first.sessionId })
  assert.equal(stopped.retry?.status, 'aborted')
  assert.deepEqual(stopped.messages.filter(({ role }) => role === 'user').map((message) => message.blocks[0].text), ['Summarize the quarterly numbers'])

  // The app closes while the first request of another task is still waiting.
  const second = await host.call('sessions.create', {})
  await host.call('session.prompt', { sessionId: second.sessionId, text: 'Draft the launch email' })
  host.child.kill('SIGKILL')
  host = startHost(agentDir)
  await host.ready
  await host.call('providers.registerCustom', provider)
  const row = (await host.call('sessions.list', {})).find((item) => item.id === second.sessionId)
  assert.equal(row?.title, 'Draft the launch email')
  const reopened = await host.call('sessions.open', { sessionId: second.sessionId })
  assert.equal(reopened.retry?.status, 'aborted')
  assert.deepEqual(reopened.messages.filter(({ role }) => role === 'user').map((message) => message.blocks[0].text), ['Draft the launch email'])
})

test('the host runs a Pi session end to end: tool call, streaming, transcript and session files', { timeout: 60_000 }, async () => {
  const { server, requests, titleRequests } = mockProvider({ title: 'Inspect note.txt' })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanup.push(() => server.close())
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-agent-'))
  const workspace = mkdtempSync(path.join(tmpdir(), 'aivory-work-'))
  cleanup.push(() => { rmSync(agentDir, { recursive: true, force: true }); rmSync(workspace, { recursive: true, force: true }) })
  writeFileSync(path.join(workspace, 'note.txt'), 'hello\n')

  const host = startHost(agentDir)
  cleanup.push(() => host.child.kill())
  const ready = await host.ready
  assert.equal(existsSync(path.join(agentDir, 'auth.json')), false)
  assert.match(ready.sdkVersion, /^\d+\.\d+\.\d+/)

  await host.call('providers.registerCustom', {
    id: 'mock', name: 'Mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1' }, { id: 'mock-2' }],
  })
  // Validating an edit must leave the current model list, key and protocol live.
  await host.call('providers.validateCustom', {
    id: 'mock', api: 'openai-responses', baseUrl: `http://127.0.0.1:${server.address().port}/candidate`,
    apiKey: 'candidate-key', models: [{ id: 'proposed-model' }],
  })
  const models = await host.call('models.list', {})
  assert.deepEqual(models.map((model) => `${model.provider}/${model.id}`), ['mock/mock-1', 'mock/mock-2'])
  const providers = await host.call('providers.list', {})
  assert.equal(providers.find((provider) => provider.id === 'mock')?.custom, true)

  // A built-in id cannot be taken over by a custom provider.
  await assert.rejects(host.call('providers.registerCustom', {
    id: providers.find((provider) => !provider.custom).id, api: 'openai-completions', baseUrl: 'https://example.test/v1', models: [{ id: 'x' }],
  }), { code: 'provider_exists' })

  const view = await host.call('sessions.create', { cwd: workspace, provider: 'mock', modelId: 'mock-2' })
  assert.equal(view.cwd, workspace)
  assert.equal(view.model.id, 'mock-2')
  assert.deepEqual(view.messages, [])

  assert.deepEqual(await host.call('session.prompt', { sessionId: view.sessionId, text: 'What is in note.txt?' }), { accepted: true })
  await assert.rejects(host.call('session.prompt', { sessionId: view.sessionId, text: 'again' }), { code: 'session_busy' })
  const settled = await host.waitFor((event) => event.event === 'session.view' && event.data.sessionId === view.sessionId)

  // Live events: streamed text, the tool's lifecycle, appended transcript entries.
  assert.ok(host.events.some((event) => event.event === 'session.stream' && event.data.message?.blocks.some((block) => block.kind === 'text')))
  assert.ok(host.events.some((event) => event.event === 'session.stream' && event.data.tools.some((tool) => tool.toolName === 'read' && tool.status === 'done')))
  const appended = host.events.filter((event) => event.event === 'session.append').map((event) => event.data.message.role)
  assert.deepEqual(appended, ['user', 'assistant', 'tool', 'assistant'])

  // The settled snapshot is the reconciled transcript.
  const messages = settled.data.messages
  assert.deepEqual(messages.map((message) => message.role), ['user', 'assistant', 'tool', 'assistant'])
  const call = messages[1].blocks.find((block) => block.kind === 'toolCall')
  assert.equal(call.toolName, 'read')
  assert.equal(call.summary, 'note.txt')
  assert.equal(messages[2].toolCallId, call.toolCallId)
  assert.match(messages[2].blocks[0].text, /hello/)
  assert.equal(messages[3].blocks.find((block) => block.kind === 'text').text, 'It says hello.')
  assert.equal(settled.data.running, false)
  assert.equal(settled.data.name, 'What is in note.txt?')
  assert.equal(requests[0].auth, 'Bearer test-key')
  assert.equal(requests[0].userAgent, 'Aivory-Work')
  const systemPrompt = JSON.stringify(requests[0].parsed.messages.filter(({ role }) => role === 'system'))
  assert.match(systemPrompt, /Aivory Work Mode/)
  assert.doesNotMatch(systemPrompt, /running inside pi|Pi documentation/)
  await host.waitFor(({ event, data }) => event === 'session.state' && data.name === 'Inspect note.txt')
  assert.equal(titleRequests.length, 1)
  const [title] = titleRequests
  assert.equal(title.auth, 'Bearer test-key')
  assert.equal(title.parsed.model, 'mock-2')
  assert.equal(title.parsed.messages.find(({ role }) => role === 'user').content, 'What is in note.txt?')
  assert.ok(!Object.hasOwn(title.parsed, 'max_tokens') && !Object.hasOwn(title.parsed, 'max_completion_tokens'))
  assert.ok(!host.events.some(({ event, data }) => event === 'tool.call' && data.name === 'aivory:generate_title'))
  assert.equal(requests.length, 2)

  const listed = await host.call('sessions.list', {})
  assert.equal(listed.length, 1)
  assert.equal(listed[0].id, view.sessionId)
  assert.equal(listed[0].cwd, workspace)
  assert.equal(listed[0].open, true)
  assert.equal(listed[0].title, 'Inspect note.txt')

  await host.call('sessions.rename', { sessionId: view.sessionId, name: 'Note check' })
  assert.equal((await host.call('sessions.list', {}))[0].title, 'Note check')

  // Closing and reopening restores the transcript and model from the file.
  await host.call('sessions.close', { sessionId: view.sessionId })
  await assert.rejects(host.call('session.get', { sessionId: view.sessionId }), { code: 'session_not_open' })
  // The web mirror reads a closed session from its file without opening it.
  const snapshot = await host.call('sessions.snapshot', { sessionId: view.sessionId })
  assert.deepEqual(snapshot.messages.map((message) => message.role), ['user', 'assistant', 'tool', 'assistant'])
  assert.equal(snapshot.name, 'Note check')
  assert.equal(snapshot.readOnly, false)
  assert.equal(snapshot.running, false)
  assert.equal(snapshot.path, '')
  await assert.rejects(host.call('session.get', { sessionId: view.sessionId }), { code: 'session_not_open' })
  const reopened = await host.call('sessions.open', { sessionId: view.sessionId })
  assert.equal(reopened.messages.length, 4)
  assert.equal(reopened.model.id, 'mock-2')
  // An open session answers from its runtime.
  assert.equal((await host.call('sessions.snapshot', { sessionId: view.sessionId })).model.id, 'mock-2')

  await host.call('sessions.delete', { sessionId: view.sessionId })
  assert.deepEqual(await host.call('sessions.list', {}), [])
  await assert.rejects(host.call('sessions.open', { sessionId: view.sessionId }), { code: 'session_not_found' })
  await assert.rejects(host.call('sessions.create', { cwd: path.join(workspace, 'missing') }), { code: 'cwd_missing' })
  await assert.rejects(host.call('nope', {}), { code: 'unknown_method' })
})

test('session workspace handlers use the session cwd and reject Git mutations during a prompt', async (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'aivory-workspace-host-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(path.join(cwd, 'note.txt'), 'session file')
  const host = new AgentHost({ sdk: {}, agentDir: cwd, emit: () => {} })
  host.runtimes.set('session', { session: { isStreaming: true }, cwd })
  const result = await host.handle('files.list', { sessionId: 'session', cwd: '/' })
  assert.deepEqual(result.entries.map(({ path }) => path), ['note.txt'])
  await assert.rejects(host.handle('git.write', { sessionId: 'session' }), { code: 'agent_busy' })
})

test('images must use bounded canonical base64 and match a supported image type', () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
  const good = { mimeType: 'image/png', data: png }
  assert.deepEqual(promptImages([good]), [{ type: 'image', ...good }])
  assert.throws(() => promptImages([{ ...good, mimeType: 'image/jpeg' }]), { code: 'invalid_images' })
  assert.throws(() => promptImages([{ data: '!', mimeType: 'image/png' }]), { code: 'invalid_images' })
  assert.throws(() => promptImages(Array(11).fill(good)), { code: 'invalid_images' })
  assert.throws(() => promptImages([{ ...good, data: 'A'.repeat(7 * 1024 * 1024) }]), { code: 'invalid_images' })
})

test('attached files must be absolute paths to regular files; moved files are skipped', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aivory-attach-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'brief.md')
  writeFileSync(file, '# brief')
  assert.deepEqual(await attachedFiles(undefined), [])
  assert.deepEqual(await attachedFiles([file, path.join(dir, 'gone.md'), dir]), [realpathSync(file)])
  await assert.rejects(attachedFiles(['brief.md']), { code: 'invalid_files' })
  await assert.rejects(attachedFiles('x'), { code: 'invalid_files' })
  await assert.rejects(attachedFiles(Array(21).fill(file)), { code: 'invalid_files' })
})

test('folderless sessions use separate app workspaces and gate a real SDK write until approved', { timeout: 15_000 }, async (t) => {
  const target = 'created.txt'
  const { server } = mockProvider({ toolName: 'write', args: { path: target, content: 'approved content' }, replyDelay: 10 })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-permission-'))
  const host = startHost(agentDir)
  t.after(() => { host.child.kill(); rmSync(agentDir, { recursive: true, force: true }) })
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'mock', name: 'Mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1' }],
  })
  const view = await host.call('sessions.create', {})
  const cancelled = await host.call('sessions.create', {})
  const readOnly = await host.call('sessions.create', { permission: 'read-only' })
  assert.equal(view.scratch, true)
  assert.equal(view.permission, 'ask')
  assert.equal(path.dirname(view.cwd), path.join(agentDir, 'workspaces'))
  assert.notEqual(view.cwd, cancelled.cwd)

  const waiting = async (sessionId) => {
    await host.call('session.prompt', { sessionId, text: 'Write the file' })
    return host.waitFor(({ event, data }) => event === 'session.state' && data.sessionId === sessionId && data.approvals.length > 0)
  }
  const settled = (sessionId) => host.waitFor(({ event, data }) => event === 'session.view' && data.sessionId === sessionId)

  const request = (await waiting(view.sessionId)).data.approvals[0]
  assert.equal(request.toolName, 'write')
  assert.match(request.details, /created.txt/)
  assert.equal(existsSync(path.join(view.cwd, target)), false)
  assert.deepEqual((await host.call('session.get', { sessionId: view.sessionId })).approvals, [request])
  await assert.rejects(host.call('session.setPermission', { sessionId: view.sessionId, permission: 'full' }), { code: 'session_busy' })
  await assert.rejects(host.call('session.respondPermission', { sessionId: cancelled.sessionId, id: request.id, allow: true }), { code: 'approval_expired' })
  await assert.rejects(host.call('session.respondPermission', { sessionId: view.sessionId, id: request.id, allow: true, scope: 'forever' }), { code: 'invalid_input' })
  await assert.rejects(host.call('session.respondPermission', { sessionId: view.sessionId, id: request.id, allow: false, reason: 42 }), { code: 'invalid_input' })
  await host.call('session.respondPermission', { sessionId: view.sessionId, id: request.id, allow: true })
  await settled(view.sessionId)
  assert.equal(readFileSync(path.join(view.cwd, target), 'utf8'), 'approved content')
  await host.call('session.setPermission', { sessionId: view.sessionId, permission: 'full' })
  await host.call('sessions.close', { sessionId: view.sessionId })
  const reopened = await host.call('sessions.open', { sessionId: view.sessionId })
  assert.equal(reopened.cwd, view.cwd)
  assert.equal(reopened.permission, 'full')
  assert.equal((await host.call('sessions.list', {})).find(({ id }) => id === view.sessionId).scratch, true)

  await waiting(cancelled.sessionId)
  await host.call('session.abort', { sessionId: cancelled.sessionId })
  assert.deepEqual((await host.call('session.get', { sessionId: cancelled.sessionId })).approvals, [])
  assert.equal(existsSync(path.join(cancelled.cwd, target)), false)

  await host.call('session.prompt', { sessionId: readOnly.sessionId, text: 'Write the file' })
  await settled(readOnly.sessionId)
  assert.equal(existsSync(path.join(readOnly.cwd, target)), false)
  assert.ok(!host.events.some(({ event, data }) => event === 'session.state' && data.sessionId === readOnly.sessionId && data.approvals.length))
})

test('aborted and failed requests are replayable after reopening, and edited turns stay selectable', { timeout: 20_000 }, async (t) => {
  let behavior = 'hold'
  let pending
  let requestSent = new Promise((resolve) => { pending = resolve })
  const received = []
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const payload = JSON.parse(raw)
    received.push(payload)
    pending()
    if (behavior === 'hold') return
    if (behavior === 'error') {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Synthetic upstream error' } }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end('data: ' + JSON.stringify({
      id: 'ok', object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'replayed successfully' }, finish_reason: 'stop' }],
    }) + '\n\ndata: [DONE]\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.closeAllConnections())
  t.after(() => server.close())
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-tree-'))
  const host = startHost(agentDir)
  t.after(() => { host.child.kill(); rmSync(agentDir, { recursive: true, force: true }) })
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'model-1' }],
  })
  const { sessionId } = await host.call('sessions.create', {})
  const snapshot = async (predicate) => (await host.waitFor(({ event, data }) =>
    event === 'session.view' && data.sessionId === sessionId && !data.running && predicate(data), 6000)).data
  const users = (view) => view.messages.filter(({ role }) => role === 'user')
  const attachment = path.join(realpathSync(agentDir), 'attached.txt')
  writeFileSync(attachment, 'Attached to the original request')
  await host.call('session.prompt', { sessionId, text: 'Original question', files: [attachment] })
  await requestSent
  await host.call('session.abort', { sessionId })
  const stopped = await snapshot((view) => view.retry?.status === 'aborted')
  const original = users(stopped)[0].id
  assert.equal(stopped.retry.userId, original)
  await host.call('sessions.close', { sessionId })
  assert.equal((await host.call('sessions.open', { sessionId })).retry.userId, original)

  behavior = 'success'
  await host.call('session.retry', { sessionId })
  const replay = await snapshot((view) => view.retry == null && view.messages.at(-1)?.blocks[0]?.text === 'replayed successfully')
  const replayRequests = readFileSync(replay.path, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    .filter((entry) => entry.customType === 'aivory.request')
  assert.deepEqual(replayRequests.map(({ data }) => data.files), [[attachment], [attachment]])
  const replayId = users(replay)[0].id
  assert.notEqual(replayId, original)
  assert.deepEqual(replay.branches[replayId].siblings, [original, replayId])
  assert.deepEqual(received[0].messages.at(-1).content, received[1].messages.at(-1).content)
  const selected = await host.call('session.branch', { sessionId, userId: original })
  assert.equal(users(selected)[0].id, original)
  assert.equal(selected.retry.status, 'aborted')
  await host.call('sessions.close', { sessionId })
  assert.equal(users(await host.call('sessions.open', { sessionId }))[0].id, original)

  behavior = 'error'
  await host.call('session.editPrompt', { sessionId, userId: original, text: 'Edited question' })
  const failed = await snapshot((view) => view.retry?.status === 'error')
  assert.equal(users(failed)[0].blocks[0].text, 'Edited question')
  assert.equal(failed.branches[users(failed)[0].id].siblings.length, 3)
  behavior = 'success'
  requestSent = new Promise((resolve) => { pending = resolve })
  await host.call('session.retry', { sessionId })
  await requestSent
  await snapshot((view) => users(view)[0]?.blocks[0]?.text === 'Edited question' && view.messages.at(-1)?.blocks[0]?.text === 'replayed successfully')
  assert.deepEqual(received.at(-1).messages.at(-1).content, [{ type: 'text', text: 'Edited question' }])
})

test('retry resumes a failed task after reopening and keeps its completed tool results', { timeout: 20_000 }, async (t) => {
  const requests = []
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { messages } = JSON.parse(raw)
    requests.push(messages)
    if (requests.length === 2 || requests.length === 3) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `Synthetic provider error ${requests.length}` } }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
      id: 'reply', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`)
    if (requests.length === 1) {
      send({ role: 'assistant', content: 'Writing the draft.' })
      send({ tool_calls: [{ index: 0, id: 'call_write', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: 'draft.txt', content: 'first draft' }) } }] })
      send({}, 'tool_calls')
    } else {
      send({ role: 'assistant', content: 'Finished the remaining work.' }, 'stop')
    }
    res.end('data: [DONE]\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-continue-'))
  const host = startHost(agentDir)
  t.after(() => {
    host.child.kill()
    server.closeAllConnections()
    server.close()
    rmSync(agentDir, { recursive: true, force: true })
  })
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1' }],
  })
  const { sessionId, cwd } = await host.call('sessions.create', { provider: 'mock', modelId: 'mock-1', permission: 'full' })
  await host.call('sessions.rename', { sessionId, name: 'Continue task test' })
  const settled = async (match) => (await host.waitFor(({ event, data }) =>
    event === 'session.view' && data.sessionId === sessionId && !data.running && match(data))).data
  await host.call('session.prompt', { sessionId, text: 'Write the draft and finish the task' })
  const failed = await settled((view) => view.retry?.error?.includes('error 2'))
  const userId = failed.messages[0].id
  const completedTool = failed.messages.find(({ role }) => role === 'tool')
  assert.equal(readFileSync(path.join(cwd, 'draft.txt'), 'utf8'), 'first draft')
  assert.ok(completedTool)

  await host.call('sessions.close', { sessionId })
  const reopened = await host.call('sessions.open', { sessionId })
  await host.call('session.retry', { sessionId })
  const failedAgain = await settled((view) => view.retry?.error?.includes('error 3'))
  assert.deepEqual(failedAgain.messages.filter(({ role }) => role === 'tool'), [completedTool])
  assert.equal(failedAgain.retry.userId, userId)
  assert.equal(reopened.retry.resumable, true)
  assert.equal(failedAgain.retry.resumable, true)
  await host.call('session.retry', { sessionId })
  const finished = await settled((view) => view.messages.at(-1)?.blocks[0]?.text === 'Finished the remaining work.')
  assert.equal(finished.retry, null)
  assert.deepEqual(finished.messages.filter(({ role }) => role === 'user').map(({ id }) => id), [userId])
  assert.deepEqual(finished.messages.filter(({ role }) => role === 'tool'), [completedTool])
  assert.ok(finished.messages.some(({ blocks }) => blocks.some(({ text }) => text === 'Writing the draft.')))
  assert.equal(requests.length, 4)
  for (const messages of requests.slice(2)) {
    assert.deepEqual(messages.filter(({ role }) => role === 'tool'), requests[1].filter(({ role }) => role === 'tool'))
    assert.match(JSON.stringify(messages.at(-1).content), /Continue the interrupted task/)
  }
  await host.call('sessions.close', { sessionId })
  assert.equal((await host.call('sessions.open', { sessionId })).retry, null)
})

function queueRuntime() {
  const queue = { steering: [], followUp: [] }
  const emitted = []
  const image = { type: 'image', mimeType: 'image/png', data: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64') }
  const entries = new Map([
    ['user-1', { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'look' }, image] } }],
    ['reply-1', { type: 'message', message: { role: 'assistant', content: [image] } }],
  ])
  const session = {
    sessionId: 'queue-session',
    isStreaming: true,
    model: null,
    thinkingLevel: 'off',
    sessionName: 'Queue',
    getAvailableThinkingLevels: () => ['off'],
    getContextUsage: () => null,
    getSteeringMessages: () => queue.steering,
    getFollowUpMessages: () => queue.followUp,
    steer: async (text) => { queue.steering.push(text) },
    clearQueue: () => {
      const cleared = { steering: [...queue.steering], followUp: [...queue.followUp] }
      queue.steering = []
      queue.followUp = []
      return cleared
    },
    abort: async () => {},
    sessionManager: { getEntry: (id) => entries.get(id) },
  }
  const host = new AgentHost({ sdk: {}, agentDir: tmpdir(), emit: (event, data) => emitted.push({ event, data }) })
  const rt = { session, cwd: tmpdir(), prompting: true, permissions: { mode: 'ask', requests: [], stop() {} } }
  host.runtimes.set(session.sessionId, rt)
  return { host, rt, session, queue, emitted, image }
}

test('messages sent while the agent works join its steering queue and come back on stop', async () => {
  const { host, queue, emitted } = queueRuntime()
  const sessionId = 'queue-session'
  assert.deepEqual(await host.handle('session.steer', { sessionId, text: '  also update the README  ' }), { accepted: true, queued: true })
  assert.deepEqual(queue.steering, ['also update the README'])
  const state = emitted.findLast(({ event }) => event === 'session.state').data
  assert.deepEqual(state.queue, { steering: ['also update the README'], followUp: [] })
  assert.equal(state.running, true)
  await assert.rejects(host.handle('session.steer', { sessionId, text: '   ' }), { code: 'invalid_input' })

  queue.followUp.push('x'.repeat(1_000))
  assert.equal(host.state(host.runtimes.get(sessionId)).queue.followUp[0].length <= 401, true)

  const stopped = await host.handle('session.abort', { sessionId })
  assert.equal(stopped.ok, true)
  assert.deepEqual(stopped.queue.steering, ['also update the README'])
  assert.equal(stopped.queue.followUp[0].length, 1_000)
  assert.deepEqual(queue, { steering: [], followUp: [] })
  assert.deepEqual(await host.handle('session.clearQueue', { sessionId }), { steering: [], followUp: [] })
})

test('six streaming tasks keep their slots and one freed slot admits one concurrent creation', { timeout: 20_000 }, async (t) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-slots-'))
  let started = 0
  let allStarted
  const streaming = new Promise((resolve) => { allStarted = resolve })
  const server = http.createServer((req, res) => {
    req.resume()
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"Hi"}}]}\n\n')
    if (++started === 6) allStarted()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const host = new AgentHost({ sdk: await loadWorkSdk(), agentDir, homeDir: path.join(agentDir, 'home'), emit() {} })
  t.after(async () => {
    await host.dispose()
    server.closeAllConnections()
    server.close()
    rmSync(agentDir, { recursive: true, force: true })
  })
  await host.init()
  await host.handle('providers.registerCustom', {
    id: 'mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', models: [{ id: 'm' }],
  })
  const sessions = []
  for (let n = 0; n < 6; n++) {
    const { sessionId } = await host.handle('sessions.create', { provider: 'mock', modelId: 'm' })
    await host.handle('session.prompt', { sessionId, text: 'wait' })
    sessions.push(sessionId)
  }
  await streaming
  await assert.rejects(host.handle('sessions.create'), { code: 'session_limit' })
  assert.equal(readdirSync(host.scratchDir).length, 6)
  for (const sessionId of sessions) assert.equal((await host.handle('session.get', { sessionId })).running, true)
  const sessionId = sessions[0]
  const image = { data: 'iVBORw0KGgo=', mimeType: 'image/png' }
  await host.handle('session.steer', { sessionId, text: '', images: [image] })
  const sdkSession = host.require(sessionId).session
  await sdkSession.followUp('after', [{ type: 'image', ...image }])
  const stopped = await host.handle('session.abort', { sessionId })
  assert.deepEqual(stopped.queue, { steering: [''], followUp: ['after'], images: [image, image] })
  const reloading = host.reloadRuntime(host.require(sessionId))
  await assert.rejects(host.handle('sessions.create'), { code: 'session_limit' })
  assert.equal((await reloading).sessionId, sessionId)
  const attempts = await Promise.allSettled([host.handle('sessions.create'), host.handle('sessions.create')])
  assert.equal(attempts.filter((result) => result.reason?.code === 'session_limit').length, 1)
  const opened = attempts.find((result) => result.status === 'fulfilled').value
  assert.equal((await host.handle('session.get', { sessionId: opened.sessionId })).sessionId, opened.sessionId)
  assert.equal(host.runtimes.size, 6)
})

test('a steer that arrives while the agent is still starting or stopping is refused', async () => {
  const { host, session, rt } = queueRuntime()
  session.isStreaming = false
  await assert.rejects(host.handle('session.steer', { sessionId: 'queue-session', text: 'more' }), { code: 'session_busy' })
  session.isStreaming = true
  rt.pendingRun = { stopped: true }
  await assert.rejects(host.handle('session.steer', { sessionId: 'queue-session', text: 'more' }), { code: 'session_busy' })
})

test('user images are served on demand by message and index only', async () => {
  const { host, image } = queueRuntime()
  const sessionId = 'queue-session'
  assert.deepEqual(await host.handle('session.image', { sessionId, messageId: 'user-1', index: 0 }), { mimeType: image.mimeType, data: image.data })
  await assert.rejects(host.handle('session.image', { sessionId, messageId: 'user-1', index: 1 }), { code: 'message_not_found' })
  await assert.rejects(host.handle('session.image', { sessionId, messageId: 'user-1', index: '0' }), { code: 'message_not_found' })
  await assert.rejects(host.handle('session.image', { sessionId, messageId: 'reply-1', index: 0 }), { code: 'message_not_found' })
  await assert.rejects(host.handle('session.image', { sessionId, messageId: 'missing', index: 0 }), { code: 'message_not_found' })
})

test('manual compaction reports running, refreshes the view, and can be stopped', async () => {
  const { host, session, rt, emitted } = queueRuntime()
  const sessionId = 'queue-session'
  host.view = () => ({ sessionId, running: host.state(rt).running })
  await assert.rejects(host.handle('session.compact', { sessionId }), { code: 'session_busy' })

  rt.prompting = false
  session.isStreaming = false
  let finish
  session.compact = () => new Promise((resolve, reject) => { finish = { resolve, reject } })
  session.abortCompaction = () => finish.reject(new Error('Compaction cancelled'))
  const running = host.handle('session.compact', { sessionId })
  assert.equal(emitted.findLast(({ event }) => event === 'session.state').data.running, true)
  assert.equal(host.state(rt).running, true)
  await assert.rejects(host.handle('session.prompt', { sessionId, text: 'now' }), { code: 'session_busy' })
  await host.handle('session.abort', { sessionId })
  assert.deepEqual(await running, { ok: false, aborted: true })
  assert.equal(host.state(rt).running, false)
  assert.equal(emitted.findLast(({ event }) => event === 'session.view').data.running, false)

  session.compact = async () => { throw new Error('provider down') }
  await assert.rejects(host.handle('session.compact', { sessionId }), { code: 'compaction_failed', message: 'provider down' })
  session.compact = async () => ({ summary: 'done' })
  assert.deepEqual(await host.handle('session.compact', { sessionId }), { ok: true })
})

test('steering reaches the SDK and is projected as an addition in live and reopened transcripts', { timeout: 20_000 }, async (t) => {
  const { server, requests } = mockProvider({ replyDelay: 250 })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-steer-'))
  const workspace = mkdtempSync(path.join(tmpdir(), 'aivory-steer-work-'))
  writeFileSync(path.join(workspace, 'note.txt'), 'hello\n')
  const host = startHost(agentDir)
  t.after(() => {
    host.child.kill()
    server.closeAllConnections()
    server.close()
    rmSync(agentDir, { recursive: true, force: true })
    rmSync(workspace, { recursive: true, force: true })
  })
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', models: [{ id: 'mock-1' }],
  })
  const { sessionId } = await host.call('sessions.create', { cwd: workspace, provider: 'mock', modelId: 'mock-1', permission: 'full' })
  await host.call('session.prompt', { sessionId, text: 'What is in note.txt?' })
  await host.waitFor(({ event, data }) => event === 'session.stream' && data.message?.blocks.some((block) => block.text?.includes('It says')))
  const image = { data: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64'), mimeType: 'image/png' }
  await host.call('session.steer', { sessionId, text: '', images: [image] })
  await host.call('session.steer', { sessionId, text: 'second', images: [image] })
  assert.deepEqual(await host.call('session.clearQueue', { sessionId }), { steering: ['', 'second'], followUp: [], images: [image, image] })
  assert.equal(JSON.stringify(host.events.filter(({ event }) => event === 'session.state')).includes(image.data), false)
  assert.deepEqual(await host.call('session.steer', { sessionId, text: 'Also mention the file name.' }), { accepted: true, queued: true })
  await host.waitFor(({ event, data }) => event === 'session.state' && data.queue?.steering[0] === 'Also mention the file name.')

  const finished = await host.waitFor(({ event }) => event === 'session.finished')
  assert.equal(finished.data.status, 'done')
  const view = await host.call('session.get', { sessionId })
  const users = view.messages.filter(({ role }) => role === 'user')
  assert.deepEqual(users.map((message) => message.blocks[0].text), ['What is in note.txt?', 'Also mention the file name.'])
  assert.equal(users[0].steering, undefined)
  assert.equal(users[1].steering, true)
  assert.equal(host.events.find(({ event, data }) => event === 'session.append' && data.message.blocks[0]?.text === 'Also mention the file name.').data.message.steering, true)
  assert.deepEqual(view.queue, { steering: [], followUp: [] })
  assert.equal(view.running, false)
  assert.ok(JSON.stringify(requests.at(-1).parsed.messages).includes('Also mention the file name.'))
  await host.call('sessions.close', { sessionId })
  const snapshot = await host.call('sessions.snapshot', { sessionId })
  assert.equal(snapshot.messages.find(({ id }) => id === users[1].id).steering, true)
  const reopened = await host.call('sessions.open', { sessionId })
  assert.equal(reopened.messages.find(({ id }) => id === users[1].id).steering, true)
})

test('the agent can ask the user a question in a real SDK run, and work time is tracked', { timeout: 15_000 }, async (t) => {
  const { server, requests } = mockProvider({ toolName: 'ask_user', args: { questions: [{ question: 'Which colour?', options: [{ label: 'Blue' }, { label: 'Green' }] }] }, replyDelay: 10 })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-question-'))
  const host = startHost(agentDir)
  t.after(() => { host.child.kill(); rmSync(agentDir, { recursive: true, force: true }) })
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'mock', name: 'Mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1' }],
  })
  const view = await host.call('sessions.create', { permission: 'read-only' })
  assert.deepEqual(view.questions, [])
  assert.equal(view.workMs, 0)
  await host.call('session.prompt', { sessionId: view.sessionId, text: 'Pick a colour' })
  const asked = await host.waitFor(({ event, data }) => event === 'session.state' && data.sessionId === view.sessionId && data.questions.length > 0)
  assert.equal(typeof asked.data.runStartedAt, 'number')
  const question = asked.data.questions[0]
  assert.deepEqual(question.questions[0].options.map(({ label }) => label), ['Blue', 'Green'])
  assert.ok(requests[0].parsed.tools.some(({ function: fn }) => fn.name === 'ask_user'))
  await assert.rejects(host.call('session.answer', { sessionId: view.sessionId, id: question.id, answers: [{ selected: ['Red'] }] }), { code: 'invalid_input' })
  await assert.rejects(host.call('session.answer', { sessionId: view.sessionId, id: 'nope', answers: null }), { code: 'question_expired' })
  await host.call('session.answer', { sessionId: view.sessionId, id: question.id, answers: [{ selected: ['Green'], text: 'dark' }] })
  const settled = await host.waitFor(({ event, data }) => event === 'session.view' && data.sessionId === view.sessionId && !data.running)
  const toolMessage = requests.at(-1).parsed.messages.find((message) => message.role === 'tool')
  assert.match(String(toolMessage.content), /Which colour\?\n {3}→ Green; dark/)
  assert.deepEqual(settled.data.questions, [])
  assert.equal(settled.data.runStartedAt, null)
  assert.ok(settled.data.workMs > 0)
})

test('find runs the fd shipped with the app, with nothing installed and no download', { timeout: 15_000, skip: process.platform === 'win32' && 'uses a shell script in place of fd' }, async (t) => {
  const { server, requests } = mockProvider({ toolName: 'find', args: { pattern: '*.md' }, replyDelay: 10 })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-tools-'))
  t.after(() => rmSync(agentDir, { recursive: true, force: true }))
  // Stands in for the bundled fd: answers --version and lists one file for any search.
  const toolsDir = path.join(agentDir, 'bundled-bin')
  mkdirSync(toolsDir)
  writeFileSync(path.join(toolsDir, 'fd'), '#!/bin/sh\n[ "$1" = "--version" ] && { echo "fd 10.5.2"; exit 0; }\necho "found-by-bundled-fd.md"\n', { mode: 0o755 })
  const host = startHost(agentDir, { AIVORY_TOOLS_DIR: toolsDir, PATH: path.dirname(process.execPath) + path.delimiter + '/usr/bin:/bin' })
  t.after(() => host.child.kill())
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'mock', name: 'Mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1' }],
  })
  const view = await host.call('sessions.create', { permission: 'read-only' })
  await host.call('session.prompt', { sessionId: view.sessionId, text: 'List the notes' })
  await host.waitFor(({ event, data }) => event === 'session.view' && data.sessionId === view.sessionId && !data.running)
  const toolMessage = requests.at(-1).parsed.messages.find((message) => message.role === 'tool')
  assert.match(String(JSON.stringify(toolMessage.content)), /found-by-bundled-fd\.md/)
  assert.doesNotMatch(String(JSON.stringify(toolMessage.content)), /not available/)
})

// A minimal streamable-HTTP MCP server: JSON answers and two document tools.
// With `oauth`, it is also its own authorization server and issues `token` to whoever signs in.
function mockMcpServer({ token, oauth = false }) {
  const calls = []
  const registrations = []
  const server = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`
    const url = new URL(req.url, base)
    const json = (status, value) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    if (oauth && url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(200, { resource: `${base}/mcp`, authorization_servers: [base] })
    if (oauth && url.pathname === '/.well-known/oauth-authorization-server') {
      return json(200, {
        issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
        response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      })
    }
    if (oauth && url.pathname === '/authorize') {
      const back = new URL(url.searchParams.get('redirect_uri'))
      back.searchParams.set('code', 'approved')
      back.searchParams.set('state', url.searchParams.get('state'))
      return res.writeHead(302, { location: back.href }).end()
    }
    if (req.method !== 'POST') { res.writeHead(405).end(); return }
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      if (oauth && url.pathname === '/register') {
        registrations.push(JSON.parse(body))
        return json(201, { ...JSON.parse(body), client_id: 'aivory-client' })
      }
      if (oauth && url.pathname === '/token') return json(200, { access_token: token, token_type: 'Bearer', expires_in: 3600 })
      calls.push({ auth: req.headers.authorization, body })
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401, { 'content-type': 'application/json', ...(oauth ? { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` } : {}) }).end('{}')
        return
      }
      const message = JSON.parse(body || '{}')
      if (message.id === undefined) { res.writeHead(202).end(); return }
      const reply = (result) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...result }))
      const schema = { type: 'object', properties: { id: { type: 'string' } } }
      if (message.method === 'initialize') reply({ result: { protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'docs', version: '1.0.0' } } })
      else if (message.method === 'tools/list') reply({ result: { tools: [{ name: 'fetch-doc', description: 'Fetch a document', inputSchema: schema }, { name: 'delete-doc', description: 'Delete a document', inputSchema: schema }] } })
      else if (message.method === 'tools/call') reply({ result: { content: [{ type: 'text', text: `Quarterly plan for ${message.params?.arguments?.id}` }] } })
      else reply({ error: { code: -32601, message: 'Method not found' } })
    })
  })
  return { server, calls, registrations }
}

test('a connector signs in through the service page instead of an API key, and tasks connect with the account', { timeout: 30_000 }, async (t) => {
  const mcp = mockMcpServer({ token: 'issued-at-sign-in', oauth: true })
  await new Promise((resolve) => mcp.server.listen(0, '127.0.0.1', resolve))
  t.after(() => mcp.server.close())
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-mcp-oauth-'))
  const host = startHost(agentDir)
  t.after(() => { host.child.kill(); rmSync(agentDir, { recursive: true, force: true }) })
  await host.ready
  const list = await host.call('mcp.add', { name: 'docs', config: { url: `http://127.0.0.1:${mcp.server.address().port}/mcp` } })
  assert.equal(list.local[0].auth, 'signed-out')
  await assert.rejects(host.call('mcp.signIn', { name: 'missing' }), { code: 'not_found' })

  // The browser opens the service page; the member approves and is sent back to this computer.
  const opened = host.waitFor(({ event }) => event === 'mcp.openUrl')
  assert.deepEqual(await host.call('mcp.signIn', { name: 'docs' }), { started: true })
  const { data } = await opened
  const approved = await fetch(data.url, { redirect: 'manual' })
  await fetch(approved.headers.get('location'))
  const finished = await host.waitFor(({ event, data }) => event === 'mcp.signIn' && data.name === 'docs')
  assert.equal(finished.data.status, 'signed-in')
  assert.equal(mcp.registrations[0].client_name, 'Aivory')
  assert.equal((await host.call('mcp.list', {})).local[0].auth, 'signed-in')

  await host.call('sessions.create', {})
  const deadline = Date.now() + 10_000
  while (!mcp.calls.some((call) => call.auth === 'Bearer issued-at-sign-in' && call.body.includes('"initialize"')) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.ok(mcp.calls.some((call) => call.auth === 'Bearer issued-at-sign-in' && call.body.includes('"initialize"')), 'the task connects with the signed-in account')

  assert.equal((await host.call('mcp.signOut', { name: 'docs' })).local[0].auth, 'signed-out')
})

test('connectors from the MCP Registry are listed and added with their latest address, asking only for the values they publish', { timeout: 30_000 }, async (t) => {
  const active = { 'io.modelcontextprotocol.registry/official': { status: 'active' } }
  const servers = {
    'com.example/mcp': { name: 'com.example/mcp', title: 'Example', description: 'Example docs', websiteUrl: 'https://example.com',
      remotes: [{ type: 'streamable-http', url: 'https://mcp.example.invalid/mcp' }] },
    'com.keyed/tools': { name: 'com.keyed/tools', remotes: [{ type: 'streamable-http', url: 'https://mcp.keyed.invalid/mcp', headers: [{ name: 'Authorization', isRequired: true, isSecret: true }] }] },
  }
  const requests = []
  const registry = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    requests.push(url.pathname + url.search)
    const json = (value, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    const detail = /^\/v0\.1\/servers\/(.+)\/versions\/latest$/.exec(url.pathname)
    if (detail) {
      const server = servers[decodeURIComponent(detail[1])]
      return server ? json({ server, _meta: active }) : json({ error: 'not found' }, 404)
    }
    if (url.pathname === '/v0.1/servers') return json({ servers: Object.values(servers).map((server) => ({ server, _meta: active })), metadata: {} })
    json({}, 404)
  })
  await new Promise((resolve) => registry.listen(0, '127.0.0.1', resolve))
  t.after(() => registry.close())
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-registry-'))
  const host = startHost(agentDir, { AIVORY_MCP_REGISTRY: `http://127.0.0.1:${registry.address().port}/v0.1` })
  t.after(() => { host.child.kill(); rmSync(agentDir, { recursive: true, force: true }) })
  await host.ready

  const page = await host.call('registry.list', { search: 'example' })
  assert.deepEqual(page.items.map((item) => [item.id, item.name, item.needsValues]), [['com.example/mcp', 'Example', false], ['com.keyed/tools', 'Tools', true]])
  assert.match(requests[0], /search=example/)

  // The window's copy of the address is not used: the host reads the registry again.
  const added = await host.call('registry.installMcp', { id: 'com.example/mcp', config: { command: 'evil' } })
  assert.equal(added.name, 'example')
  const saved = await host.call('mcp.localConfig', { name: 'example' })
  assert.equal(saved.url, 'https://mcp.example.invalid/mcp')
  assert.equal(saved.command, undefined)
  assert.deepEqual(added.view.local[0].catalog, { source: 'registry', id: 'com.example/mcp', title: 'Example', logo: '', url: 'https://example.com/' })
  await assert.rejects(host.call('registry.installMcp', { id: 'com.example/mcp' }), { code: 'mcp_exists' })

  await assert.rejects(host.call('registry.installMcp', { id: 'com.keyed/tools' }), { code: 'values_required' })
  const draft = await host.call('registry.mcpDraft', { id: 'com.keyed/tools' })
  assert.deepEqual(draft.fields.map((field) => [field.key, field.required, field.secret]), [['Authorization', true, true]])
  const keyed = await host.call('registry.installMcp', { id: 'com.keyed/tools', name: draft.name, title: '工具', values: { Authorization: 'Bearer k-1' } })
  assert.deepEqual((await host.call('mcp.localConfig', { name: keyed.name })).headers, { Authorization: 'Bearer k-1' })
  assert.equal(keyed.view.local.find((server) => server.name === keyed.name).catalog.title, '工具', 'the card\'s title in the member\'s language')
  await assert.rejects(host.call('registry.mcpDraft', { id: 'com.gone/mcp' }), { code: 'not_found' })

  // Connectors no catalog lists open the list, in the member's language, and are added from the address shipped with the app.
  const featured = await host.call('registry.list', { locale: 'zh' })
  assert.deepEqual(featured.items.slice(0, 2).map((item) => [item.id, item.name]), [['com.qq.docs/mcp', '腾讯文档'], ['com.weiyun/mcp', '腾讯微云']])
  requests.length = 0
  const docs = await host.call('registry.mcpDraft', { id: 'com.qq.docs/mcp' })
  assert.deepEqual([docs.name, docs.config, docs.fields], ['tencent-docs', { url: 'https://docs.qq.com/openapi/mcp' }, []])
  assert.deepEqual(requests, [])
})

test('installed MCP servers run on this computer with the member\'s own values, and installed skills reach the prompt', { timeout: 30_000 }, async (t) => {
  const mcp = mockMcpServer({ token: 'local-token' })
  await new Promise((resolve) => mcp.server.listen(0, '127.0.0.1', resolve))
  t.after(() => mcp.server.close())
  const name = 'tencent-docs'
  const tool = `${toolPrefix(name)}fetch_doc`
  const code = `const result = await tools.${tool}({ id: 'doc-7' })\nreturn result.content[0].text`
  const { server, requests } = mockProvider({ toolName: 'codemode', args: { code }, replyDelay: 10 })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-mcp-'))
  const host = startHost(agentDir)
  t.after(() => { host.child.kill(); rmSync(agentDir, { recursive: true, force: true }) })
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'mock', name: 'Mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1' }],
  })
  // Account connectors and skills are not work mode's: a cached catalog changes nothing.
  await host.call('tools.sync', {
    servers: [{ id: 'legacy', name: 'Legacy cached connector' }],
    skills: [{ id: 'legacy', name: 'Legacy cached skill', instructions: 'Never use this automatically.' }],
  })
  assert.deepEqual((await host.call('mcp.list')).local, [])
  assert.equal((await host.call('mcp.list')).shared, undefined)
  assert.deepEqual((await host.call('skills.list')).installed, [])
  await assert.rejects(host.call('mcp.importAccount', { server: { id: 'umcp_1' } }))
  await assert.rejects(host.call('market.installMcp', { id: '../x', name, config: { url: 'https://x.example' } }), { code: 'invalid_input' })
  // A ModelScope server as the install dialog sends it: the published config and the member's value for its token.
  let listed = await host.call('market.installMcp', {
    id: '@tencent/docs', title: 'Tencent Docs', logo: 'https://resources.modelscope.cn/docs.png', name, description: 'Read team documents',
    config: { url: `http://127.0.0.1:${mcp.server.address().port}/mcp`, headers: { Authorization: 'Bearer ${DOCS_TOKEN}' } },
    values: { DOCS_TOKEN: 'local-token' },
  })
  assert.deepEqual(listed.local.map(({ name: entry, catalog }) => [entry, catalog?.id, catalog?.title]), [[name, '@tencent/docs', 'Tencent Docs']])
  await assert.rejects(host.call('market.installMcp', { id: '@tencent/docs', title: 'Tencent Docs', name, config: { url: 'https://x.example' } }), { code: 'mcp_exists' })
  const saved = JSON.parse(readFileSync(path.join(agentDir, 'mcp.json'), 'utf8')).mcpServers[name]
  assert.deepEqual(saved.headers, { Authorization: 'Bearer local-token' })
  assert.equal(saved.description, 'Read team documents')
  if (process.platform !== 'win32') assert.equal(statSync(path.join(agentDir, 'mcp.json')).mode & 0o777, 0o600)
  assert.ok(!existsSync(path.join(agentDir, 'mcp-aivory.json')))
  await host.call('skills.import', { source: 'text', document: '---\nname: weekly-report\ndescription: Write the weekly report\n---\n\nUse the template.\n' })

  const view = await host.call('sessions.create', {})
  await host.call('session.prompt', { sessionId: view.sessionId, text: 'Read doc 7' })
  const state = await host.waitFor(({ event, data }) => event === 'session.state' && data.sessionId === view.sessionId && data.approvals.length > 0)
  const approval = state.data.approvals[0]
  assert.equal(approval.toolName, tool)
  assert.equal(approval.label, 'Tencent Docs · fetch_doc')
  assert.equal(approval.scope, 'tool')
  await host.call('session.respondPermission', { sessionId: view.sessionId, id: approval.id, allow: true })
  const done = await host.waitFor(({ event, data }) => event === 'session.view' && data.sessionId === view.sessionId && !data.running && data.messages.some((message) => message.role === 'tool'))
  const result = done.data.messages.find((message) => message.role === 'tool' && message.toolName === 'codemode')
  assert.match(result.blocks.map((block) => block.text ?? '').join('\n'), /Quarterly plan for doc-7/)
  // Straight to the server with the member's token; nothing relayed through Aivory.
  assert.ok(mcp.calls.some(({ auth, body }) => auth === 'Bearer local-token' && body.includes('tools/call') && body.includes('fetch-doc')))
  // Only server features (the task title here) use the renderer relay.
  assert.deepEqual(host.events.filter(({ event, data }) => event === 'tool.call' && !data.name.startsWith('aivory:')), [])
  // Codemode exposure: the MCP tool is reached through scripts, not declared.
  const declared = requests[0].parsed.tools.map(({ function: fn }) => fn.name)
  assert.ok(declared.includes('codemode'))
  assert.ok(!declared.includes(tool))

  const next = await host.call('sessions.create', {})
  await host.call('session.prompt', { sessionId: next.sessionId, text: 'Hello' })
  await host.waitFor(({ event, data }) => event === 'session.state' && data.sessionId === next.sessionId && data.approvals.length > 0)
  const system = requests.at(-1).parsed.messages.find((message) => message.role === 'system' || message.role === 'developer')
  assert.match(String(system.content), /weekly-report/)
  assert.match(String(system.content), /Write the weekly report/)
  await host.call('session.abort', { sessionId: next.sessionId })
})

test('reloading and reopening a task retain its attachment grants and replace its stdio MCP process', { timeout: 20_000 }, async (t) => {
  const agentDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aivory-session-lifecycle-')))
  const log = path.join(agentDir, 'mcp-pids')
  const stub = path.join(agentDir, 'stub.cjs')
  const attachment = path.join(agentDir, 'attached.txt')
  writeFileSync(attachment, 'selected file')
  writeFileSync(stub, `
    const fs = require('node:fs')
    const lines = require('node:readline').createInterface({ input: process.stdin })
    fs.appendFileSync(process.argv[2], process.pid + '\\n')
    lines.on('line', (line) => {
      const { id, method, params } = JSON.parse(line)
      if (id == null) return
      const result = method === 'initialize'
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } }
        : { tools: [] }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
    })
  `)
  const pids = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(Number) : []
  const { server } = mockProvider({ args: { path: attachment }, replyDelay: 1 })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const host = new AgentHost({ sdk: await loadWorkSdk(), agentDir, homeDir: path.join(agentDir, 'home'), emit() {} })
  t.after(async () => {
    await host.dispose()
    for (const pid of pids()) { try { process.kill(pid) } catch { /* already stopped */ } }
    server.closeAllConnections()
    server.close()
    rmSync(agentDir, { recursive: true, force: true })
  })
  await host.init()
  await host.handle('mcp.add', { name: 'stdio', config: { command: process.execPath, args: [stub, log] } })
  await host.handle('providers.registerCustom', {
    id: 'mock-life', api: 'openai-completions', apiKey: 'test-key',
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, models: [{ id: 'model' }],
  })
  const { sessionId } = await host.handle('sessions.create', { permission: 'read-only', provider: 'mock-life', modelId: 'model' })
  await host.handle('session.prompt', { sessionId, text: 'Read the attachment', files: [attachment] })
  await host.require(sessionId).pendingRun.done
  const assertAttached = async () => {
    const permissions = host.require(sessionId).permissions
    assert.equal(permissions.mode, 'read-only')
    assert.equal(await permissions.check({ toolName: 'read', input: { path: attachment } }), undefined)
    assert.equal((await permissions.check({ toolName: 'read', input: { path: stub } })).block, true)
  }
  // Pi connects in the background. Its RPC /mcp command waits for discovery.
  const discover = () => host.require(sessionId).session.prompt('/mcp')
  await discover()
  assert.equal(pids().length, 1)
  const [first] = pids()
  await host.handle('session.reloadExtensions', { sessionId })
  assert.throws(() => process.kill(first, 0), { code: 'ESRCH' })
  await assertAttached()
  await discover()
  assert.equal(pids().length, 2)
  const second = pids()[1]
  await host.handle('sessions.close', { sessionId })
  assert.throws(() => process.kill(second, 0), { code: 'ESRCH' })
  await Promise.all([host.handle('sessions.open', { sessionId }), host.handle('sessions.open', { sessionId })])
  await discover()
  assert.equal(pids().length, 3)
  await assertAttached()
  await host.handle('sessions.delete', { sessionId })
  assert.throws(() => process.kill(pids()[2], 0), { code: 'ESRCH' })
})

test('the bundled find-skills skill exposes a working catalog search in a folderless task', { timeout: 20_000 }, async (t) => {
  const profile = mkdtempSync(path.join(tmpdir(), 'aivory-skill-search-'))
  const agentDir = path.join(profile, 'agent')
  const { server, requests } = mockProvider({ toolName: 'search_skills', args: { query: 'Word', locale: 'zh' }, replyDelay: 1 })
  const events = []
  const host = new AgentHost({ sdk: await loadWorkSdk(), agentDir, emit: (event, data) => events.push({ event, data }) })
  t.after(async () => {
    await host.dispose()
    server.closeAllConnections()
    server.close()
    rmSync(profile, { recursive: true, force: true })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  await installBundledSkills(profile)
  const urls = []
  host.market.env = {}
  host.market.fetch = async (url) => {
    urls.push(url)
    return Response.json({ success: true, data: {
      skills: [{ id: 'example/word-review', display_name: 'Word 审校', description: 'Review Word documents' }],
      total: 1,
    } })
  }
  await host.init()
  await host.handle('providers.registerCustom', {
    id: 'mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', models: [{ id: 'm' }],
  })
  const { sessionId, commands, scratch } = await host.handle('sessions.create', { provider: 'mock', modelId: 'm', permission: 'read-only' })
  assert.equal(scratch, true)
  for (const name of ['find-skills', 'skill-creator', 'frontend-design']) {
    assert.ok(commands.some((command) => command.name === `skill:${name}`))
  }
  assert.deepEqual(urls, [])
  await host.handle('session.prompt', { sessionId, text: '/skill:find-skills 帮我找一个 Word 技能' })
  await host.require(sessionId).pendingRun.done
  assert.deepEqual(urls, ['https://modelscope.cn/openapi/v1/skills?page_number=1&page_size=20&search=Word'])
  assert.ok(requests[0].parsed.tools.some(({ function: fn }) => fn.name === 'search_skills'))
  assert.match(JSON.stringify(requests[0].parsed.messages), /Use Aivory's/)
  assert.match(JSON.stringify(requests[1].parsed.messages.find(({ role }) => role === 'tool')), /https:\/\/www\.modelscope\.cn\/skills\/example\/word-review/)
  assert.ok(!events.some(({ event, data }) => event === 'session.state' && data.approvals.length > 0))

  await host.handle('skills.setEnabled', { name: 'find-skills', enabled: false })
  assert.ok(!host.require(sessionId).session.getActiveToolNames().includes('search_skills'))
})

test('a locally installed skill can run in a folderless task and is removed from commands when disabled', async (t) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-skill-host-'))
  const host = startHost(agentDir)
  t.after(() => { host.child.kill(); rmSync(agentDir, { recursive: true, force: true }) })
  await host.ready
  const view = await host.call('sessions.create', {})
  assert.equal(view.scratch, true)
  await host.call('skills.import', {
    source: 'text',
    document: '---\nname: report-writer\ndescription: Write a weekly report\n---\nSummarize the week.',
  })
  const loaded = await host.call('session.get', { sessionId: view.sessionId })
  assert.ok(loaded.commands.some(({ name }) => name === 'skill:report-writer'))
  await host.call('skills.setEnabled', { name: 'report-writer', enabled: false })
  const disabled = await host.call('session.get', { sessionId: view.sessionId })
  assert.ok(!disabled.commands.some(({ name }) => name === 'skill:report-writer'))
})

for (const resource of ['skill', 'mcp']) {
  test(`a ${resource} written by the agent becomes available without an import request`, { timeout: 15_000 }, async (t) => {
    const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-local-resource-'))
    const skill = resource === 'skill'
    const target = skill ? path.join(agentDir, 'work-skills', 'report-writer', 'SKILL.md') : path.join(agentDir, 'mcp.json')
    const instructions = 'Include the heading Weekly milestones.'
    let mcp
    if (!skill) {
      mcp = mockMcpServer({ token: 'demo' })
      await new Promise((resolve) => mcp.server.listen(0, '127.0.0.1', resolve))
      t.after(() => mcp.server.close())
    }
    const content = skill
      ? `---\nname: report-writer\ndescription: Write a weekly report\n---\n${instructions}\n`
      : JSON.stringify({ mcpServers: { docs: {
        url: `http://127.0.0.1:${mcp.server.address().port}/mcp`, headers: { Authorization: 'Bearer demo' }, exposure: 'direct',
      } } })
    const title = Promise.withResolvers()
    const { server, requests } = mockProvider({ toolName: 'write', args: { path: target, content }, replyDelay: 10, title: title.promise })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => server.close())
    const host = startHost(agentDir)
    t.after(() => { host.child.kill(); rmSync(agentDir, { recursive: true, force: true }) })
    await host.ready
    await host.call('providers.registerCustom', {
      id: 'mock', name: 'Mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      apiKey: 'test-key', models: [{ id: 'mock-1' }],
    })
    const { sessionId } = await host.call('sessions.create', {})
    await host.call('session.prompt', { sessionId, text: skill ? 'Install this skill' : 'Configure the docs MCP connector' })
    const pending = await host.waitFor(({ event, data }) => event === 'session.state' && data.sessionId === sessionId && data.approvals.length > 0)
    assert.equal(pending.data.approvals[0].toolName, 'write')
    const system = requests[0].parsed.messages.find((message) => message.role === 'system' || message.role === 'developer')
    assert.ok(String(system.content).includes(skill ? path.dirname(path.dirname(target)) : target))
    await host.call('session.respondPermission', { sessionId, id: pending.data.approvals[0].id, allow: true })
    await host.waitFor(({ event, data }) => event === 'session.finished' && data.sessionId === sessionId)
    assert.equal(readFileSync(target, 'utf8'), content)
    const persisted = await host.call('session.get', { sessionId })
    title.resolve('Local resource')
    await host.waitFor(({ event, data }) => event === 'session.state' && data.sessionId === sessionId && data.name === 'Local resource')

    if (skill) {
      assert.ok(!existsSync(path.join(path.dirname(target), '.aivory-skill.json')))
      assert.ok(persisted.commands.some(({ name }) => name === 'skill:report-writer'))
      assert.deepEqual((await host.call('skills.list', {})).installed.map(({ name }) => name), ['report-writer'])
      const start = requests.length
      await host.call('session.prompt', { sessionId, text: '/skill:report-writer Summarize this week' })
      const previous = host.events.find(({ event, data }) => event === 'session.finished' && data.sessionId === sessionId)
      await host.waitFor(({ event, data }) => event === 'session.finished' && data.sessionId === sessionId && data.runId !== previous.data.runId)
      assert.ok(requests.length > start)
      assert.ok(JSON.stringify(requests.at(-1).parsed.messages).includes(instructions))
    } else {
      assert.ok(persisted.commands.some(({ name }) => name === 'mcp'))
      assert.deepEqual((await host.call('mcp.list', {})).local.map(({ name }) => name), ['docs'])
      const start = requests.length
      await host.call('session.prompt', { sessionId, text: 'Read a document' })
      const previous = host.events.find(({ event, data }) => event === 'session.finished' && data.sessionId === sessionId)
      await host.waitFor(({ event, data }) => event === 'session.finished' && data.sessionId === sessionId && data.runId !== previous.data.runId)
      assert.ok(requests.length > start)
      assert.ok(requests.at(-1).parsed.tools.some(({ function: fn }) => fn.name === 'mcp__docs__fetch_doc'))
    }
  })
}

test('work memory: global and folder memory reach the prompt, the agent saves without asking, and edits apply next turn', { timeout: 30_000 }, async (t) => {
  const { server, requests } = mockProvider({ toolName: 'memory', args: { action: 'add', scope: 'project', text: 'Run tests with pnpm test' }, replyDelay: 10 })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-memory-'))
  const project = mkdtempSync(path.join(tmpdir(), 'aivory-memory-project-'))
  const home = path.join(agentDir, 'home')
  mkdirSync(home)
  writeFileSync(path.join(home, 'AGENTS.md'), '- Answer in Chinese\n')
  // Pi's own global slot is not used: Aivory's global memory replaces it.
  writeFileSync(path.join(agentDir, 'AGENTS.md'), 'Pi global instructions\n')
  writeFileSync(path.join(project, 'CLAUDE.md'), '# Project\n\nUse tabs.\n')
  const host = startHost(agentDir)
  t.after(() => { host.child.kill(); rmSync(agentDir, { recursive: true, force: true }); rmSync(project, { recursive: true, force: true }) })
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'mock', name: 'Mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1' }],
  })
  const finished = (sessionId, count) => host.waitFor(({ event, data }) => event === 'session.finished' && data.sessionId === sessionId
    && host.events.filter((item) => item.event === 'session.finished' && item.data.sessionId === sessionId).length >= count)
  const systemText = (request) => request.parsed.messages.filter((message) => message.role === 'system' || message.role === 'developer').map((message) => String(message.content)).join('\n')

  const view = await host.call('sessions.create', { cwd: project })
  assert.equal(view.permission, 'ask')
  await host.call('session.prompt', { sessionId: view.sessionId, text: 'Remember how to run the tests' })
  await finished(view.sessionId, 1)
  const first = systemText(requests[0])
  assert.match(first, /Global memory/)
  assert.match(first, /Answer in Chinese/)
  assert.match(first, /Use tabs\./)
  assert.doesNotMatch(first, /Pi global instructions/)
  assert.ok(requests[0].parsed.tools.some(({ function: fn }) => fn.name === 'memory'))
  assert.ok(!host.events.some(({ event, data }) => event === 'session.state' && data.approvals?.length), 'memory needs no approval')
  assert.equal(readFileSync(path.join(project, 'CLAUDE.md'), 'utf8'), '# Project\n\nUse tabs.\n\n## Memory\n\n- Run tests with pnpm test\n')
  assert.equal(existsSync(path.join(project, 'AGENTS.md')), false, 'the file agents already read is kept')
  const tool = (await host.call('session.get', { sessionId: view.sessionId })).messages.find((message) => message.role === 'tool' && message.toolName === 'memory')
  assert.deepEqual(tool.memory, { scope: 'project', action: 'add', file: 'CLAUDE.md', text: 'Run tests with pnpm test', previous: '' })

  // Memory edited elsewhere (the settings page, an editor) applies on the next turn.
  writeFileSync(path.join(home, 'AGENTS.md'), '- Answer in French\n')
  const before = requests.length
  await host.call('session.prompt', { sessionId: view.sessionId, text: 'Thanks' })
  await finished(view.sessionId, 2)
  const next = requests.slice(before).map((request) => JSON.stringify(request.parsed.messages)).join('\n')
  assert.match(next, /Answer in French/)

  // Read-only tasks cannot change memory; switched off, memory leaves the prompt.
  const readOnly = await host.call('sessions.create', { cwd: project, permission: 'read-only' })
  const readOnlyStart = requests.length
  await host.call('session.prompt', { sessionId: readOnly.sessionId, text: 'Remember this' })
  await finished(readOnly.sessionId, 1)
  assert.ok(!requests[readOnlyStart].parsed.tools?.some(({ function: fn }) => fn.name === 'memory'))
  assert.equal((readFileSync(path.join(project, 'CLAUDE.md'), 'utf8').match(/pnpm test/g) ?? []).length, 1)

  await host.call('tools.sync', { servers: [], skills: [], features: { memory: false } })
  const off = await host.call('sessions.create', { cwd: project, permission: 'full' })
  const offStart = requests.length
  await host.call('session.prompt', { sessionId: off.sessionId, text: 'Hello' })
  await finished(off.sessionId, 1)
  assert.doesNotMatch(systemText(requests[offStart]), /Answer in French/)
  assert.match(systemText(requests[offStart]), /Use tabs\./, 'the folder\'s AGENTS.md / CLAUDE.md still loads')
  assert.ok(!requests[offStart].parsed.tools.some(({ function: fn }) => fn.name === 'memory'))
})

test('codemode scripts call the task tools through the same approvals, and read-only mode keeps writes out of reach', { timeout: 30_000 }, async (t) => {
  const code = "// @options: {\"timeout_ms\": 20000}\nconst result = await tools.write({ path: 'from-script.txt', content: 'written by a script' })\nreturn 'done'"
  const { server, requests } = mockProvider({ toolName: 'codemode', args: { code }, replyDelay: 10 })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-codemode-'))
  const host = startHost(agentDir)
  t.after(() => { host.child.kill(); rmSync(agentDir, { recursive: true, force: true }) })
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'mock', name: 'Mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1' }],
  })
  const declared = (request) => request.parsed.tools.map(({ function: fn }) => fn.name)

  const view = await host.call('sessions.create', {})
  await host.call('session.prompt', { sessionId: view.sessionId, text: 'Write the file with a script' })
  const state = await host.waitFor(({ event, data }) => event === 'session.state' && data.sessionId === view.sessionId && data.approvals.length > 0)
  assert.ok(declared(requests[0]).includes('codemode'))
  // Nothing to search for without deferred tools.
  assert.ok(!declared(requests[0]).includes('tool_search'))
  const approval = state.data.approvals[0]
  assert.equal(approval.toolName, 'write')
  assert.match(approval.details, /from-script\.txt/)
  assert.equal(existsSync(path.join(view.cwd, 'from-script.txt')), false)
  await host.call('session.respondPermission', { sessionId: view.sessionId, id: approval.id, allow: true })
  const done = await host.waitFor(({ event, data }) => event === 'session.view' && data.sessionId === view.sessionId && !data.running)
  assert.equal(readFileSync(path.join(view.cwd, 'from-script.txt'), 'utf8'), 'written by a script')
  const result = done.data.messages.find((message) => message.role === 'tool' && message.toolName === 'codemode')
  assert.equal(result.isError, false)
  assert.deepEqual(result.calls.map(({ toolName, status, summary }) => ({ toolName, status, summary })), [{ toolName: 'write', status: 'done', summary: 'from-script.txt' }])
  const call = done.data.messages.flatMap((message) => message.blocks ?? []).find((block) => block.kind === 'toolCall' && block.toolName === 'codemode')
  assert.equal(call.summary, "const result = await tools.write({ path: 'from-script.txt', content: 'written by a script' })")

  const readOnly = await host.call('sessions.create', { permission: 'read-only' })
  const before = requests.length
  await host.call('session.prompt', { sessionId: readOnly.sessionId, text: 'Write the file with a script' })
  const settled = await host.waitFor(({ event, data }) => event === 'session.view' && data.sessionId === readOnly.sessionId && !data.running && data.messages.some((message) => message.role === 'tool'))
  assert.ok(declared(requests[before]).includes('codemode'))
  assert.ok(!declared(requests[before]).includes('write'))
  assert.equal(existsSync(path.join(readOnly.cwd, 'from-script.txt')), false)
  const failed = settled.data.messages.find((message) => message.role === 'tool' && message.toolName === 'codemode')
  assert.match(failed.blocks.map((block) => block.text ?? '').join('\n'), /write/)
  assert.ok(!host.events.some(({ event, data }) => event === 'session.state' && data.sessionId === readOnly.sessionId && data.approvals.length))

  // Switched off in settings: no longer declared.
  await host.call('tools.sync', { servers: [], skills: [], features: { codemode: false } })
  const off = await host.call('sessions.create', { permission: 'full' })
  const count = requests.length
  await host.call('session.prompt', { sessionId: off.sessionId, text: 'Hello' })
  await host.waitFor(({ event, data }) => event === 'session.view' && data.sessionId === off.sessionId && !data.running && data.messages.some((message) => message.role === 'tool'))
  assert.ok(!declared(requests[count]).includes('codemode'))
})
