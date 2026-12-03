import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { fork } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AgentHost, promptImages } from '../agent/host.mjs'

const hostPath = fileURLToPath(new URL('../agent/host.mjs', import.meta.url))

// A minimal OpenAI-compatible endpoint: the first request asks for the `read`
// tool, the follow-up (which carries the tool result) answers in two chunks.
function mockProvider() {
  const requests = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}')
      requests.push({ url: req.url, auth: req.headers.authorization, parsed })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (chunk) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', ...chunk })}\n\n`)
      if (!(parsed.messages ?? []).some((message) => message.role === 'tool')) {
        send({ choices: [{ index: 0, delta: { role: 'assistant', content: 'Reading.' } }] })
        send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: 'note.txt' }) } }] } }] })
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
          if (index < chunks.length) { send(chunks[index++]); setTimeout(next, 120) } else res.end('data: [DONE]\n\n')
        }
        next()
      }
    })
  })
  return { server, requests }
}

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
  return { child, ready, call, events, waitFor }
}

const cleanup = []
after(() => { for (const fn of cleanup.reverse()) fn() })

test('the host runs a Pi session end to end: tool call, streaming, transcript and session files', { timeout: 60_000 }, async () => {
  const { server, requests } = mockProvider()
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
    apiKey: 'test-key', models: [{ id: 'mock-1' }],
  })
  const models = await host.call('models.list', {})
  assert.deepEqual(models.map((model) => `${model.provider}/${model.id}`), ['mock/mock-1'])
  const providers = await host.call('providers.list', {})
  assert.equal(providers.find((provider) => provider.id === 'mock')?.custom, true)

  // A built-in id cannot be taken over by a custom provider.
  await assert.rejects(host.call('providers.registerCustom', {
    id: providers.find((provider) => !provider.custom).id, api: 'openai-completions', baseUrl: 'https://example.test/v1', models: [{ id: 'x' }],
  }), { code: 'provider_exists' })

  const view = await host.call('sessions.create', { cwd: workspace, provider: 'mock', modelId: 'mock-1' })
  assert.equal(view.cwd, workspace)
  assert.equal(view.model.id, 'mock-1')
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

  const listed = await host.call('sessions.list', {})
  assert.equal(listed.length, 1)
  assert.equal(listed[0].id, view.sessionId)
  assert.equal(listed[0].cwd, workspace)
  assert.equal(listed[0].open, true)

  await host.call('sessions.rename', { sessionId: view.sessionId, name: 'Note check' })
  assert.equal((await host.call('sessions.list', {}))[0].title, 'Note check')

  // Closing and reopening restores the transcript and model from the file.
  await host.call('sessions.close', { sessionId: view.sessionId })
  await assert.rejects(host.call('session.get', { sessionId: view.sessionId }), { code: 'session_not_open' })
  const reopened = await host.call('sessions.open', { sessionId: view.sessionId })
  assert.equal(reopened.messages.length, 4)
  assert.equal(reopened.model.id, 'mock-1')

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
