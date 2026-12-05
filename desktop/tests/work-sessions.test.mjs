import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { fork } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizePreset, WorkPresets } from '../agent/work-presets.mjs'
import { handoffMessages } from '../agent/work-handoff.mjs'

const hostPath = fileURLToPath(new URL('../agent/host.mjs', import.meta.url))
const cleanup = []
after(() => { for (const fn of cleanup.reverse()) fn() })

function tempDir(name) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `aivory-sessions-${name}-`)))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const HANDOFF = '## Context\nWe answered two questions.\n\n## Task\nWrite the tests.'
const systemText = (request) => request.messages.filter((message) => message.role === 'system' || message.role === 'developer').map((message) => String(message.content)).join('\n')
const userText = (request) => request.messages.filter((message) => message.role === 'user').map((message) => (typeof message.content === 'string' ? message.content : message.content.map((part) => part.text ?? '').join(''))).join('\n')

/** Answers "Answer N", or the handoff prompt when asked to write one. */
function provider() {
  const requests = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}')
      requests.push(parsed)
      const text = systemText(parsed).includes('context transfer assistant') ? HANDOFF : `Answer ${requests.length}`
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (chunk) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', ...chunk })}\n\n`)
      send({ choices: [{ index: 0, delta: { role: 'assistant', content: text } }] })
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })
      res.end('data: [DONE]\n\n')
    })
  })
  return { server, requests }
}

function startHost(agentDir) {
  const child = fork(hostPath, [], {
    env: { ...process.env, AIVORY_AGENT_HOST: '1', AIVORY_AGENT_DIR: agentDir, AIVORY_HOME: path.join(agentDir, 'home') },
    execArgv: ['--max-old-space-size=384'],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  })
  cleanup.push(() => child.kill())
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
  const call = (method, params = {}) => new Promise((resolve, reject) => {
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
  /** Sends a prompt and waits until the run is over. */
  const ask = async (sessionId, text) => {
    const before = events.filter(({ event, data }) => event === 'session.finished' && data.sessionId === sessionId).length
    await call('session.prompt', { sessionId, text })
    await waitFor(({ event, data }) => event === 'session.finished' && data.sessionId === sessionId
      && events.filter((item) => item.event === 'session.finished' && item.data.sessionId === sessionId).length > before)
  }
  return { ready, call, events, waitFor, ask }
}

async function hostWithModels(t) {
  const { server, requests } = provider()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const agentDir = tempDir('host')
  const project = tempDir('project')
  const host = startHost(agentDir)
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'mock', name: 'Mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1' }, { id: 'mock-2' }],
  })
  return { host, requests, agentDir, project }
}

const userTexts = (view) => view.messages.filter((message) => message.role === 'user').map((message) => message.blocks.find((block) => block.kind === 'text')?.text)

test('presets keep Pi\'s file format: valid fields only, names checked, order kept on rename', async (t) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-presets-'))
  t.after(() => rmSync(agentDir, { recursive: true, force: true }))
  assert.deepEqual(normalizePreset({ provider: 'mock', model: 'm', thinkingLevel: 'loud', permission: 'everything', instructions: '  Be brief.  ', tools: ['read', 3], extra: 1 }),
    { provider: 'mock', model: 'm', instructions: 'Be brief.', tools: ['read'] })
  assert.deepEqual(normalizePreset({ model: 'only-model' }), {})
  const presets = new WorkPresets({ agentDir })
  await assert.rejects(presets.save('a/b', {}), { code: 'invalid_input' })
  await assert.rejects(presets.save('', {}), { code: 'invalid_input' })
  await presets.save('Review', { permission: 'read-only', instructions: 'Review only.' })
  await presets.save('Plan', { permission: 'plan' })
  const file = path.join(agentDir, 'presets.json')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  saved.Review.tools = ['read', 'grep']
  // A hand-written tools list survives edits from the app.
  const { writeFileSync } = await import('node:fs')
  writeFileSync(file, JSON.stringify(saved))
  const renamed = await presets.save('Code review', { permission: 'read-only', instructions: 'Review only, briefly.' }, 'Review')
  assert.deepEqual(renamed.presets.map(({ name }) => name), ['Code review', 'Plan'])
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8'))['Code review'], { permission: 'read-only', instructions: 'Review only, briefly.', tools: ['read', 'grep'] })
  await assert.rejects(presets.save('Plan', {}, 'Code review'), /already exists/)
  await presets.remove('Plan')
  await assert.rejects(presets.remove('Plan'), { code: 'preset_not_found' })
  assert.deepEqual((await presets.list()).presets.map(({ name }) => name), ['Code review'])
})

test('a task started with or switched to a preset takes its model, permission and instructions', { timeout: 60_000 }, async (t) => {
  const { host, requests, agentDir, project } = await hostWithModels(t)
  await host.call('presets.save', { name: 'Review', preset: { provider: 'mock', model: 'mock-2', permission: 'read-only', instructions: 'Only review. Never edit files.' } })
  await host.call('presets.save', { name: 'Plan', preset: { permission: 'plan', instructions: 'Plan before acting.' } })
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(agentDir, 'presets.json'), 'utf8'))), ['Review', 'Plan'])
  await assert.rejects(host.call('sessions.create', { cwd: project, preset: 'Missing' }), { code: 'preset_not_found' })

  const view = await host.call('sessions.create', { cwd: project, preset: 'Review' })
  assert.deepEqual([view.model.provider, view.model.id], ['mock', 'mock-2'])
  assert.equal(view.permission, 'read-only')
  assert.equal(view.preset, 'Review')
  const { sessionId } = view
  await host.ask(sessionId, 'hi')
  const lastTurn = () => requests.findLast((request) => request.tools?.length)
  assert.equal(lastTurn().model, 'mock-2')
  assert.match(systemText(lastTurn()), /<preset_instructions>\nOnly review\. Never edit files\.\n<\/preset_instructions>/)

  // Switching keeps the model when the preset names none.
  const state = await host.call('session.setPreset', { sessionId, name: 'Plan' })
  assert.deepEqual([state.preset, state.permission, state.model.id, state.modelMissing], ['Plan', 'plan', 'mock-2', false])
  await host.ask(sessionId, 'again')
  assert.match(systemText(lastTurn()), /Plan before acting\./)

  await host.call('presets.save', { name: 'Elsewhere', preset: { provider: 'gone', model: 'x' } })
  await assert.rejects(host.call('sessions.create', { preset: 'Elsewhere' }), { code: 'model_not_found' })
  const override = await host.call('sessions.create', { preset: 'Elsewhere', provider: 'mock', modelId: 'mock-1' })
  assert.deepEqual([override.model.provider, override.model.id], ['mock', 'mock-1'])
  assert.equal((await host.call('session.setPreset', { sessionId, name: 'Elsewhere' })).modelMissing, true)
  assert.equal((await host.call('session.setPreset', { sessionId, name: null })).preset, null)
  await assert.rejects(host.call('session.setPreset', { sessionId, name: 'Missing' }), { code: 'preset_not_found' })

  // The choice is part of the task: it is there after reopening.
  await host.call('session.setPreset', { sessionId, name: 'Review' })
  await host.call('sessions.close', { sessionId })
  assert.equal((await host.call('sessions.open', { sessionId })).preset, 'Review')
})

test('a task is copied whole or forked before one of the user\'s messages; a handoff starts a new task from a summary', { timeout: 60_000 }, async (t) => {
  const { host, requests, project } = await hostWithModels(t)
  await host.call('presets.save', { name: 'Review', preset: { permission: 'read-only', instructions: 'Only review.' } })
  const view = await host.call('sessions.create', { cwd: project, provider: 'mock', modelId: 'mock-1', preset: 'Review' })
  const { sessionId } = view
  await assert.rejects(host.call('sessions.fork', { sessionId }), { code: 'nothing_to_copy' })
  await assert.rejects(host.call('sessions.handoff', { sessionId, goal: 'x' }), { code: 'nothing_to_hand_off' })
  await host.ask(sessionId, 'first question')
  await host.ask(sessionId, 'second question')
  const source = await host.call('session.get', { sessionId })
  const [first, second] = source.messages.filter((message) => message.role === 'user')

  const forked = await host.call('sessions.fork', { sessionId, userId: second.id, name: 'Fork' })
  assert.notEqual(forked.sessionId, sessionId)
  assert.deepEqual([forked.name, forked.draft, forked.cwd, forked.preset, forked.permission], ['Fork', 'second question', project, 'Review', 'read-only'])
  assert.deepEqual(userTexts(forked), ['first question'])
  assert.deepEqual([forked.model.provider, forked.model.id], ['mock', 'mock-1'])

  const copy = await host.call('sessions.fork', { sessionId, name: 'Copy' })
  assert.deepEqual([copy.name, copy.draft, copy.preset], ['Copy', '', 'Review'])
  assert.deepEqual(userTexts(copy), ['first question', 'second question'])

  const fresh = await host.call('sessions.fork', { sessionId, userId: first.id })
  assert.deepEqual([userTexts(fresh), fresh.draft, fresh.preset], [[], 'first question', 'Review'])
  await assert.rejects(host.call('sessions.fork', { sessionId, userId: 'nope' }), { code: 'message_not_found' })

  // The copies continue on their own; the source is unchanged.
  await host.ask(copy.sessionId, 'third question')
  assert.deepEqual(userTexts(await host.call('session.get', { sessionId })), ['first question', 'second question'])
  const ids = (await host.call('sessions.list')).map(({ id }) => id)
  for (const id of [sessionId, forked.sessionId, copy.sessionId]) assert.ok(ids.includes(id))
  // Like a new task, one without any conversation is saved once its draft is sent.
  assert.ok(!ids.includes(fresh.sessionId))
  await host.ask(fresh.sessionId, 'first question, asked again')
  assert.ok((await host.call('sessions.list')).some(({ id }) => id === fresh.sessionId))

  const handoff = await host.call('sessions.handoff', { sessionId, goal: 'Now write the tests' })
  assert.deepEqual([handoff.draft, handoff.messages.length, handoff.preset, handoff.cwd], [HANDOFF, 0, 'Review', project])
  const asked = requests.find((request) => systemText(request).includes('context transfer assistant'))
  assert.match(userText(asked), /first question[\s\S]*second question[\s\S]*Now write the tests/)
  assert.equal(asked.model, 'mock-1')
})

test('a handoff reads the conversation as the model last saw it, from the latest compaction on', () => {
  const message = (id, text) => ({ type: 'message', id, message: { role: 'user', content: text } })
  const branch = [
    message('a', 'old'), message('b', 'kept'),
    { type: 'compaction', id: 'c', summary: 'Summary', firstKeptEntryId: 'b', tokensBefore: 10, timestamp: '2026-01-01T00:00:00Z' },
    message('d', 'new'), { type: 'custom', id: 'e' },
  ]
  assert.deepEqual(handoffMessages(branch).map((item) => item.content ?? item.summary), ['Summary', 'kept', 'new'])
  assert.deepEqual(handoffMessages([message('a', 'only')]).map((item) => item.content), ['only'])
})
