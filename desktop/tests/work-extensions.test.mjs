import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { fork } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import extensions from '../agent/work-extensions.cjs'
import { normalizeAnswers, UserQuestions } from '../agent/ask-user.mjs'
import { createExtensionUI } from '../agent/extension-ui.mjs'
import { ToolPermissions } from '../agent/tool-permissions.mjs'
import { childTools, normalizeRequest } from '../agent/work-subagents.mjs'
import { subagentView } from '../agent/projection.mjs'
import { installDemoPackage, recordPackages } from './package-fixture.mjs'

const { discoverAgents, discoverExtensions, readTrust, trustFile, trustStatus, updateTrust } = extensions
const hostPath = fileURLToPath(new URL('../agent/host.mjs', import.meta.url))
const cleanup = []
after(() => { for (const fn of cleanup.reverse()) fn() })

function tempDir(name) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `aivory-ext-${name}-`)))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('extensions are found in Pi\'s layouts and hashed without their dependencies', async () => {
  const agentDir = tempDir('agent')
  const project = tempDir('project')
  const global = path.join(agentDir, 'extensions')
  mkdirSync(path.join(global, 'pkg', 'src'), { recursive: true })
  mkdirSync(path.join(global, 'pkg', 'node_modules', 'dep'), { recursive: true })
  mkdirSync(path.join(global, 'empty'))
  writeFileSync(path.join(global, 'single.ts'), 'export default () => {}\n')
  writeFileSync(path.join(global, 'notes.md'), '# not an extension\n')
  writeFileSync(path.join(global, 'pkg', 'package.json'), JSON.stringify({ pi: { extensions: ['./src/index.ts'] } }))
  writeFileSync(path.join(global, 'pkg', 'src', 'index.ts'), 'export default () => {}\n')
  writeFileSync(path.join(global, 'pkg', 'node_modules', 'dep', 'index.js'), 'module.exports = 1\n')
  mkdirSync(path.join(project, '.pi', 'extensions', 'tools'), { recursive: true })
  writeFileSync(path.join(project, '.pi', 'extensions', 'tools', 'index.js'), 'export default () => {}\n')

  const found = await discoverExtensions({ agentDir, cwd: project })
  assert.deepEqual(found.map(({ name, scope, kind }) => [name, scope, kind]), [['pkg', 'global', 'directory'], ['single', 'global', 'file'], ['tools', 'project', 'directory']])
  const pkg = found[0]
  assert.deepEqual(pkg.files.map(({ path: file }) => file), ['package.json', 'src/index.ts'])
  assert.equal(pkg.dependencies, true)
  assert.match(pkg.hash, /^[0-9a-f]{64}$/)

  // Dependencies are not hashed; the extension's own files are.
  writeFileSync(path.join(global, 'pkg', 'node_modules', 'dep', 'index.js'), 'module.exports = 2\n')
  assert.equal((await discoverExtensions({ agentDir }))[0].hash, pkg.hash)
  writeFileSync(path.join(global, 'pkg', 'src', 'index.ts'), 'export default () => { /* changed */ }\n')
  assert.notEqual((await discoverExtensions({ agentDir }))[0].hash, pkg.hash)
  assert.deepEqual((await discoverExtensions({ cwd: project })).map(({ name }) => name), ['tools'])
})

test('approvals match the reviewed files: a change needs a new review', { skip: process.platform === 'win32' }, async () => {
  const agentDir = tempDir('trust')
  const global = path.join(agentDir, 'extensions')
  mkdirSync(global, { recursive: true })
  const source = path.join(tempDir('source'), 'linked.ts')
  writeFileSync(source, 'export default () => {}\n')
  symlinkSync(source, path.join(global, 'linked.ts'))
  const [linked] = await discoverExtensions({ agentDir })
  assert.equal(linked.realPath, source, 'a linked extension is approved by its real file')

  let trust = await readTrust(agentDir)
  assert.equal(trust.enabled, false, 'extensions are off until the user turns them on')
  assert.equal(trustStatus(trust, linked), 'new')
  trust = await updateTrust(agentDir, (current) => ({ ...current, enabled: true, trusted: { [linked.realPath]: { hash: linked.hash, scope: 'global', name: linked.name } } }))
  assert.equal(trustStatus(trust, linked), 'trusted')
  if (process.platform !== 'win32') assert.equal((await import('node:fs')).statSync(trustFile(agentDir)).mode & 0o777, 0o600)

  writeFileSync(source, 'export default () => { /* edited by someone */ }\n')
  const [edited] = await discoverExtensions({ agentDir })
  assert.equal(trustStatus(await readTrust(agentDir), edited), 'changed')

  // A malformed approval file trusts nothing.
  writeFileSync(trustFile(agentDir), JSON.stringify({ enabled: true, trusted: { relative: { hash: 'x' } } }))
  assert.deepEqual(await readTrust(agentDir), { enabled: true, trusted: {} })
})

test('agents: built-ins, the user\'s replace them by name, and a folder\'s come last', async () => {
  const agentDir = tempDir('agents')
  const project = tempDir('agents-project')
  mkdirSync(path.join(agentDir, 'agents'))
  mkdirSync(path.join(project, '.pi', 'agents'), { recursive: true })
  writeFileSync(path.join(agentDir, 'agents', 'scout.md'), '---\nname: scout\ndescription: My scout\ntools: [read, "grep"]\nmodel: mock/mock-1\n---\nScout carefully.\n')
  writeFileSync(path.join(agentDir, 'agents', 'broken.md'), '---\nname: no spaces allowed\n---\nx\n')
  writeFileSync(path.join(project, '.pi', 'agents', 'docs.md'), '---\ndescription: Writes docs\ntools: read, write\n---\nWrite docs.\n')
  const agents = await discoverAgents({ agentDir, cwd: project })
  assert.deepEqual(agents.map(({ name, source }) => [name, source]), [['scout', 'user'], ['planner', 'builtin'], ['reviewer', 'builtin'], ['worker', 'builtin'], ['docs', 'project']])
  assert.deepEqual(agents[0].tools, ['read', 'grep'])
  assert.equal(agents[0].model, 'mock/mock-1')
  assert.deepEqual(agents.at(-1).tools, ['read', 'write'])
  assert.equal((await discoverAgents({ agentDir })).length, 4)
})

test('subagent requests: one mode, known limits, and tools within the task\'s mode', () => {
  assert.deepEqual(normalizeRequest({ agent: 'scout', task: ' find it ' }), { mode: 'single', items: [{ agent: 'scout', task: 'find it' }] })
  assert.equal(normalizeRequest({ chain: [{ agent: 'a', task: 'x' }, { agent: 'b', task: '{previous}' }] }).mode, 'chain')
  assert.throws(() => normalizeRequest({ agent: 'a', task: 'x', tasks: [{ agent: 'b', task: 'y' }] }), /exactly one mode/)
  assert.throws(() => normalizeRequest({ tasks: Array.from({ length: 9 }, () => ({ agent: 'a', task: 'x' })) }), /limit is 8/)
  assert.throws(() => normalizeRequest({ agent: 'a' }), /agent name and a task/)
  assert.deepEqual(childTools({ tools: ['read', 'bash', 'memory', 'subagent'] }, ['read', 'grep', 'bash', 'memory']), ['read', 'bash'])
  assert.deepEqual(childTools({ tools: null }, ['read', 'grep', 'find', 'ls', 'ask_user']), ['read', 'grep', 'find', 'ls'])
  assert.equal(subagentView({ tasks: [{ agent: 'scout', status: 'weird', usage: { input: -3 } }] }).tasks[0].status, 'pending')
})

test('extension dialogs become question cards; terminal-only UI is reported once', async () => {
  const questions = new UserQuestions(() => {})
  const notices = []
  let changes = 0
  const ui = createExtensionUI({ questions, onChange: () => { changes += 1 }, notify: (notice) => notices.push(notice), setEditorText: () => {} })

  const picked = ui.context.select('Deploy where?', ['staging', 'prod', 'prod'])
  const [select] = questions.requests
  assert.equal(select.source, 'extension')
  assert.deepEqual(select.questions[0].options.map(({ label }) => label), ['staging', 'prod'])
  assert.equal(questions.answer(select.id, [{ selected: ['prod'], text: 'and more' }]), 'invalid', 'a select takes no free text')
  assert.equal(questions.answer(select.id, [{ selected: ['prod'] }]), 'ok')
  assert.equal(await picked, 'prod')

  const confirmed = ui.context.confirm('Delete?', 'This removes 3 files.')
  const [confirm] = questions.requests
  assert.equal(confirm.questions[0].detail, 'This removes 3 files.')
  questions.answer(confirm.id, null)
  assert.equal(await confirmed, false, 'dismissing is declining')

  const typed = ui.context.editor('Edit the message', 'line 1\n')
  const [editor] = questions.requests
  assert.equal(editor.questions[0].prefill, 'line 1\n')
  questions.answer(editor.id, [{ selected: [], text: '  indented\n' }])
  assert.equal(await typed, '  indented\n', 'an editor keeps its whitespace')

  const timed = ui.context.input('Name?', 'type', { timeout: 20 })
  assert.equal(await timed, undefined, 'a timeout answers for the user')
  assert.deepEqual(questions.requests, [])

  ui.context.setStatus('build', '\u001b[32mGreen\u001b[0m   build')
  ui.context.setWidget('todo', ['- one', '- two'])
  ui.context.setWidget('fancy', () => ({ render: () => [] }))
  await ui.context.custom()
  assert.deepEqual(ui.state, { statuses: [{ key: 'build', text: 'Green build' }], widgets: [{ key: 'todo', lines: ['- one', '- two'], placement: 'aboveEditor' }] })
  assert.equal(changes, 2)
  assert.deepEqual(notices.map(({ unsupported }) => unsupported), ['widget', 'custom'])
  assert.equal(ui.context.theme.fg('accent', 'plain'), 'plain')
  ui.context.setStatus('build', undefined)
  assert.deepEqual(ui.state.statuses, [])
  assert.equal(normalizeAnswers([{ kind: 'input', options: [] }], [{ selected: [], text: '' }])[0].text, '', 'an empty input is an answer')
})

test('the approvals file is off limits to write tools, and commands naming it are always asked about', async () => {
  const cwd = tempDir('guard')
  const agentDir = tempDir('guard-agent')
  const manager = { getCwd: () => cwd, getEntries: () => [], appendCustomEntry: () => {} }
  const permissions = new ToolPermissions(manager, () => {}, 'full')
  permissions.protectedFiles = [trustFile(agentDir)]
  const blocked = await permissions.check({ toolName: 'write', input: { path: trustFile(agentDir), content: '{"enabled":true}' } })
  assert.equal(blocked.block, true)
  assert.equal(await permissions.check({ toolName: 'write', input: { path: path.join(cwd, 'ok.txt'), content: '' } }), undefined)
  const asked = permissions.check({ toolName: 'bash', input: { command: `echo {} > ${trustFile(agentDir)}` } })
  await new Promise((resolve) => setImmediate(resolve))
  const [request] = permissions.requests
  assert.equal(request.scope, 'exact', 'full mode still asks, and "allow for this task" does not carry over')
  permissions.respond(request.id, true, { scope: 'session' })
  assert.equal(await asked, undefined)
  const again = permissions.check({ toolName: 'bash', input: { command: `echo {} > ${trustFile(agentDir)}` } })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(permissions.requests.length, 1)
  permissions.respond(permissions.requests[0].id, false)
  assert.equal((await again).block, true)

  // A subagent's calls are attributed on the card; a folder's agent is confirmed once per task.
  permissions.setMode('ask')
  const child = permissions.check({ toolName: 'bash', input: { command: 'ls' } }, { agent: 'scout' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(permissions.requests[0].agent, 'scout')
  permissions.respond(permissions.requests[0].id, true)
  await child
  const confirmed = permissions.confirm({ toolName: 'subagent', label: 'docs · .pi/agents', details: 'Write docs.', grant: 'agent\u0000docs' })
  await new Promise((resolve) => setImmediate(resolve))
  permissions.respond(permissions.requests[0].id, true, { scope: 'session' })
  assert.equal(await confirmed, true)
  assert.equal(await permissions.confirm({ toolName: 'subagent', label: 'docs', details: '', grant: 'agent\u0000docs' }), true)
})

// ---- End to end, with the real SDK -------------------------------------------

/** An OpenAI-compatible endpoint whose reply `script(request)` decides: `{ text?, tool?: { name, args } }`. */
function scriptedProvider(script) {
  const requests = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}')
      requests.push(parsed)
      const reply = script(parsed)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (chunk) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', ...chunk })}\n\n`)
      if (reply.text) send({ choices: [{ index: 0, delta: { role: 'assistant', content: reply.text } }] })
      if (reply.tool) send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: reply.tool.name, arguments: JSON.stringify(reply.tool.args) } }] } }] })
      send({ choices: [{ index: 0, delta: {}, finish_reason: reply.tool ? 'tool_calls' : 'stop' }],
        usage: reply.usage ?? { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })
      res.end('data: [DONE]\n\n')
    })
  })
  return { server, requests }
}

const systemText = (request) => request.messages.filter((message) => message.role === 'system' || message.role === 'developer').map((message) => String(message.content)).join('\n')
const toolResults = (request) => request.messages.filter((message) => message.role === 'tool')
const toolNames = (request) => (request.tools ?? []).map(({ function: fn }) => fn.name)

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

const GREETER = `export default function (pi) {
  pi.registerTool({
    name: 'greet', label: 'Greet', description: 'Greets someone by name',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    async execute(_id, params) { return { content: [{ type: 'text', text: 'Hello ' + params.name }], details: {} } },
  })
  pi.registerCommand('wave', {
    description: 'Wave at someone',
    handler: async (args, ctx) => {
      const how = await ctx.ui.select('Wave how?', ['Big', 'Small'])
      ctx.ui.notify('Waved ' + how + ' at ' + args, 'info')
      pi.sendMessage({ customType: 'greeter', content: 'Waved at ' + args, display: true })
    },
  })
  pi.on('session_start', (_event, ctx) => {
    ctx.ui.setStatus('greeter', 'Greeter ready')
    ctx.ui.setWidget('greeter', ['Say hello'])
  })
}
`

test('extensions load only when on and approved; their tools, commands and UI reach the task', { timeout: 60_000 }, async (t) => {
  const { server, requests } = scriptedProvider((request) => (toolResults(request).length
    ? { text: `Done: ${toolResults(request).at(-1).content}` }
    : { tool: { name: 'greet', args: { name: 'Ada' } } }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const agentDir = tempDir('host')
  const project = tempDir('host-project')
  mkdirSync(path.join(project, '.pi', 'extensions'), { recursive: true })
  const file = path.join(project, '.pi', 'extensions', 'greeter.ts')
  writeFileSync(file, GREETER)
  const host = startHost(agentDir)
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'mock', name: 'Mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1' }],
  })

  // Off by default: nothing loads, nothing is offered.
  let view = await host.call('sessions.create', { cwd: project })
  assert.equal(view.extensions.enabled, false)
  assert.deepEqual(view.extensions.loaded, [])
  assert.ok(view.commands.some(({ name, kind }) => name === 'implement' && kind === 'prompt'), 'subagent workflows are offered')

  // On, but not approved: listed for review, not loaded.
  await updateTrust(agentDir, (trust) => ({ ...trust, enabled: true }))
  view = await host.call('session.reloadExtensions', { sessionId: view.sessionId })
  assert.deepEqual(view.extensions.loaded, [])
  assert.deepEqual(view.extensions.pending.map(({ name, status, scope }) => [name, status, scope]), [['greeter', 'new', 'project']])

  const [found] = await discoverExtensions({ cwd: project })
  await updateTrust(agentDir, (trust) => ({ ...trust, trusted: { [found.realPath]: { hash: found.hash, scope: 'project', name: 'greeter' } } }))
  view = await host.call('session.reloadExtensions', { sessionId: view.sessionId })
  assert.deepEqual(view.extensions.loaded.map(({ name, tools }) => [name, tools]), [['greeter', ['greet']]])
  assert.deepEqual(view.extensions.pending, [])
  assert.deepEqual(view.extensions.statuses, [{ key: 'greeter', text: 'Greeter ready' }])
  assert.deepEqual(view.extensions.widgets, [{ key: 'greeter', lines: ['Say hello'], placement: 'aboveEditor' }])
  assert.ok(view.commands.some(({ name, kind, description }) => name === 'wave' && kind === 'extension' && description === 'Wave at someone'))

  // Its tool is asked about by name, like a connector tool.
  const sessionId = view.sessionId
  await host.call('session.prompt', { sessionId, text: 'Greet Ada' })
  const asked = await host.waitFor(({ event, data }) => event === 'session.state' && data.sessionId === sessionId && data.approvals.length > 0)
  assert.equal(asked.data.approvals[0].scope, 'tool')
  assert.equal(asked.data.approvals[0].label, 'greeter · Greet')
  assert.ok(toolNames(requests[0]).includes('greet'))
  await host.call('session.respondPermission', { sessionId, id: asked.data.approvals[0].id, allow: true })
  await host.waitFor(({ event, data }) => event === 'session.finished' && data.sessionId === sessionId)
  const greetTurns = () => requests.filter((request) => toolNames(request).includes('greet'))
  assert.equal(String(toolResults(greetTurns().at(-1))[0].content), 'Hello Ada')

  // A command asks through a card, notifies through a toast, and adds its message to the transcript.
  const before = greetTurns().length
  const accepted = await host.call('session.prompt', { sessionId, text: '/wave Grace' })
  assert.equal(accepted.command, true)
  const dialog = await host.waitFor(({ event, data }) => event === 'session.state' && data.sessionId === sessionId && data.questions.length > 0)
  const card = dialog.data.questions[0]
  assert.equal(card.source, 'extension')
  await host.call('session.answer', { sessionId, id: card.id, answers: [{ selected: ['Big'] }] })
  const toast = await host.waitFor(({ event, data }) => event === 'session.extensionNotice' && data.sessionId === sessionId && data.message)
  assert.equal(toast.data.message, 'Waved Big at Grace')
  const done = await host.waitFor(({ event, data }) => event === 'session.view' && data.sessionId === sessionId && data.messages.some((message) => message.kind === 'custom'))
  const notices = done.data.messages.filter((message) => message.role === 'notice')
  assert.deepEqual(notices.map(({ kind, source, blocks }) => [kind, source ?? null, blocks[0].text]), [['command', null, '/wave Grace'], ['custom', 'greeter', 'Waved at Grace']])
  assert.equal(greetTurns().length, before, 'a command is not sent to the model')

  // Edited files stop loading until reviewed again; read-only tasks leave extension tools out.
  writeFileSync(file, GREETER.replace('Hello', 'Bye'))
  view = await host.call('session.reloadExtensions', { sessionId })
  assert.deepEqual(view.extensions.loaded, [])
  assert.deepEqual(view.extensions.pending.map(({ status }) => status), ['changed'])
  assert.equal(readFileSync(file, 'utf8').includes('Bye'), true)
})

test('a package\'s skills and prompts reach tasks; its extension loads once approved; installs report back', { timeout: 90_000 }, async (t) => {
  const { server, requests } = scriptedProvider(() => ({ text: 'ok' }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const agentDir = tempDir('pkg-host')
  const project = tempDir('pkg-project')
  const root = installDemoPackage(agentDir, GREETER)
  await recordPackages(agentDir)
  const host = startHost(agentDir)
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'mock', name: 'Mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1' }],
  })
  assert.deepEqual((await host.call('packages.list', {})).packages, [{ source: 'npm:pi-demo', installed: true, extensions: 1, skills: 1, prompts: 1, themes: 0 }])

  // Skills and prompt templates need no review; the extension does.
  await updateTrust(agentDir, (trust) => ({ ...trust, enabled: true }))
  let view = await host.call('sessions.create', { cwd: project })
  assert.ok(view.commands.some(({ name, kind }) => name === 'changelog' && kind === 'prompt'))
  assert.deepEqual(view.extensions.loaded, [])
  assert.deepEqual(view.extensions.pending.map(({ name, scope, path: where }) => [name, scope, where]), [['npm:pi-demo', 'package', root]])
  await host.call('session.prompt', { sessionId: view.sessionId, text: 'hi' })
  await host.waitFor(({ event, data }) => event === 'session.finished' && data.sessionId === view.sessionId)
  assert.match(systemText(requests[0]), /release-notes/)

  const [found] = await discoverExtensions({ agentDir })
  await updateTrust(agentDir, (trust) => ({ ...trust, trusted: { [found.realPath]: { hash: found.hash, scope: 'package', name: found.name } } }))
  view = await host.call('session.reloadExtensions', { sessionId: view.sessionId })
  assert.deepEqual(view.extensions.loaded.map(({ name, tools }) => [name, tools]), [['npm:pi-demo', ['greet']]])

  // Installs answer at once and report through packages.changed.
  await assert.rejects(host.call('packages.install', { source: '--registry=http://x' }), { code: 'invalid_input' })
  const started = await host.call('packages.install', { source: 'https://127.0.0.1:1/team/pi-tools.git' })
  assert.deepEqual(started.busy, [{ action: 'install', source: 'https://127.0.0.1:1/team/pi-tools.git' }])
  const ended = await host.waitFor(({ event }) => event === 'packages.changed', 60_000)
  assert.equal(ended.data.ok, false)
  assert.equal(ended.data.source, 'https://127.0.0.1:1/team/pi-tools.git')
  assert.ok(ended.data.error.length > 0)
  assert.deepEqual(ended.data.busy, [])
  assert.deepEqual(ended.data.packages.map(({ source }) => source), ['npm:pi-demo'])
})

test('a subagent works in its own context, inside the task\'s permissions, and reports back', { timeout: 60_000 }, async (t) => {
  const { server, requests } = scriptedProvider((request) => {
    const results = toolResults(request)
    if (systemText(request).includes('Your role: scout')) {
      const usage = { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, prompt_tokens_details: { cached_tokens: 3, cache_write_tokens: 2 } }
      return results.length ? { usage, text: `Scout says: ${results.at(-1).content}` } : { usage, tool: { name: 'read', args: { path: 'note.txt' } } }
    }
    if (results.length) return { text: 'All done.' }
    const args = { agent: 'scout', task: 'Read note.txt and report.' }
    const scripted = request.messages.some(({ role, content }) => role === 'user' && JSON.stringify(content)?.includes('via a script'))
    return scripted ? { tool: { name: 'codemode', args: { code: `return await tools.subagent(${JSON.stringify(args)})` } } }
      : { tool: { name: 'subagent', args } }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const agentDir = tempDir('sub')
  const project = tempDir('sub-project')
  writeFileSync(path.join(project, 'note.txt'), 'secret plans')
  writeFileSync(path.join(project, 'AGENTS.md'), 'Use tabs.\n')
  const host = startHost(agentDir)
  await host.ready
  await host.call('providers.registerCustom', {
    id: 'mock', name: 'Mock', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'test-key', models: [{ id: 'mock-1' }],
  })
  const view = await host.call('sessions.create', { cwd: project, permission: 'read-only' })
  await host.call('session.prompt', { sessionId: view.sessionId, text: 'Ask a scout' })
  const finished = await host.waitFor(({ event, data }) => event === 'session.finished' && data.sessionId === view.sessionId, 30_000)
  assert.equal(finished.data.status, 'done')

  const parent = requests[0]
  assert.ok(toolNames(parent).includes('subagent'), 'subagents are available in read-only mode')
  assert.match(parent.tools.find(({ function: fn }) => fn.name === 'subagent').function.description, /- scout: Fast codebase recon/)
  const child = requests.find((request) => systemText(request).includes('Your role: scout'))
  assert.deepEqual(toolNames(child).sort(), ['find', 'grep', 'ls', 'read'], 'read-only mode leaves the scout without bash')
  assert.match(systemText(child), /Use tabs\./, 'the folder\'s instructions reach the subagent')
  assert.ok(!JSON.stringify(child.messages).includes('Ask a scout'), 'the subagent does not see the conversation')
  assert.ok(!host.events.some(({ event, data }) => event === 'session.state' && data.approvals?.length), 'reading the workspace needs no approval')
  const lastParentTurn = requests.findLast((request) => toolNames(request).includes('subagent'))
  assert.match(String(toolResults(lastParentTurn)[0].content), /Scout says: secret plans/)

  const settled = await host.call('session.get', { sessionId: view.sessionId })
  const result = settled.messages.find((message) => message.role === 'tool' && message.toolName === 'subagent')
  const [task] = result.subagent.tasks
  assert.equal(result.subagent.mode, 'single')
  assert.equal(task.agent, 'scout')
  assert.equal(task.status, 'done')
  assert.equal(task.output, 'Scout says: secret plans')
  assert.deepEqual(task.steps.map(({ tool, summary, status }) => [tool, summary, status]), [['read', 'note.txt', 'done']])
  assert.deepEqual(task.usage, { input: 10, output: 4, cacheRead: 6, cacheWrite: 4, totalTokens: 24, cost: 0, turns: 2 })
  assert.ok(host.events.some(({ event, data }) => event === 'session.stream' && data.tools.some((tool) => tool.subagent?.tasks[0].agent === 'scout')), 'progress streams live')

  const scripted = await host.call('sessions.create', { cwd: project, permission: 'read-only' })
  await host.call('session.prompt', { sessionId: scripted.sessionId, text: 'Ask a scout via a script' })
  await host.waitFor(({ event, data }) => event === 'session.finished' && data.sessionId === scripted.sessionId, 30_000)
  await host.call('sessions.close', { sessionId: scripted.sessionId })
  const scriptedView = await host.call('sessions.open', { sessionId: scripted.sessionId })
  const script = scriptedView.messages.find((message) => message.role === 'tool' && message.toolName === 'codemode')
  assert.ok(script, JSON.stringify(scriptedView.messages.map(({ role, toolName, error }) => ({ role, toolName, error }))))
  assert.equal(script.isError, false)
  assert.deepEqual(script.nestedSubagentUsage, { [script.calls[0].id]: [{ model: task.model, usage: task.usage }] })
  assert.ok(host.events.some(({ event, data }) => event === 'session.stream' && data.tools.some((tool) => tool.nestedSubagentUsage)))
})
