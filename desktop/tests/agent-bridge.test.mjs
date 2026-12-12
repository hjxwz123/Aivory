import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { AgentBridge, registerAgentBridge } = require('../agent-bridge.cjs')

function fakeSafeStorage({ backend = 'gnome_libsecret', available = true } = {}) {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (value) => Buffer.from(`enc:${[...value].reverse().join('')}`),
    decryptString: (buffer) => {
      const text = buffer.toString()
      if (!text.startsWith('enc:')) throw new Error('bad')
      return [...text.slice(4)].reverse().join('')
    },
  }
}

// A fake utility process that answers like the host and records traffic.
function fakeFork(responses = {}) {
  const children = []
  const fork = (modulePath, args, options) => {
    const child = Object.assign(new EventEmitter(), {
      modulePath, options, received: [], killed: false,
      postMessage(message) {
        child.received.push(message)
        const respond = responses[message.method]
        setImmediate(() => {
          if (typeof respond === 'function') {
            try { child.emit('message', { type: 'response', id: message.id, ok: true, result: respond(message.params) }) }
            catch (error) { child.emit('message', { type: 'response', id: message.id, ok: false, error: { code: error.code ?? 'host_error', message: error.message } }) }
          } else child.emit('message', { type: 'response', id: message.id, ok: true, result: { ok: true } })
        })
      },
      kill() { child.killed = true; child.emit('exit', 0) },
    })
    children.push(child)
    setImmediate(() => child.emit('message', { type: 'ready', sdkVersion: '1.7.0' }))
    return child
  }
  return { fork, children }
}

function setup({ legacySafeStorage, responses, picked = null, pickedFiles = [] } = {}) {
  const agentDir = mkdtempSync(path.join(tmpdir(), 'aivory-bridge-'))
  const events = []
  const { fork, children } = fakeFork(responses)
  let pick = picked
  let files = pickedFiles
  const bridge = new AgentBridge({
    fork, hostPath: '/app/agent/host.mjs', agentDir, homeDir: path.join(agentDir, 'home'), legacySafeStorage,
    pickDirectory: async () => pick, pickFiles: async () => files, send: (event, data) => events.push({ event, data }),
    log: { warn() {} }, requestTimeoutMs: 2_000,
  })
  return {
    bridge, agentDir, events, children,
    setPick: (value) => { pick = value }, setFiles: (value) => { files = value },
    cleanup: () => rmSync(agentDir, { recursive: true, force: true }),
  }
}

test('attaching files returns the chosen regular files without starting the agent', async () => {
  const ctx = setup()
  try {
    const file = path.join(ctx.agentDir, 'brief.md')
    writeFileSync(file, '# brief')
    assert.deepEqual(await ctx.bridge.request('files.pickAttachments', {}), [], 'a cancelled dialog attaches nothing')
    ctx.setFiles([file, ctx.agentDir, path.join(ctx.agentDir, 'gone.md'), 'relative.md'])
    assert.deepEqual(await ctx.bridge.request('files.pickAttachments', {}), [{ path: file, name: 'brief.md', size: 7 }])
    assert.equal(ctx.children.length, 0)
  } finally {
    ctx.cleanup()
  }
})

test('settings read and save global memory and chosen folders\' memory without starting the agent', async () => {
  const ctx = setup()
  try {
    const empty = await ctx.bridge.request('memory.get', {})
    assert.equal(empty.scope, 'global')
    assert.equal(empty.path, path.join(ctx.agentDir, 'home', 'AGENTS.md'))
    assert.equal(empty.exists, false)
    assert.equal(empty.text, '')
    const saved = await ctx.bridge.request('memory.put', { text: '- Reply in Chinese', version: empty.version })
    assert.equal(saved.text, '- Reply in Chinese\n')
    assert.equal(readFileSync(path.join(ctx.agentDir, 'home', 'AGENTS.md'), 'utf8'), '- Reply in Chinese\n')
    if (process.platform !== 'win32') assert.equal(statSync(saved.path).mode & 0o777, 0o600)
    await assert.rejects(ctx.bridge.request('memory.put', { text: 'stale', version: empty.version }), { code: 'memory_conflict' })

    const project = path.join(ctx.agentDir, 'project')
    mkdirSync(project)
    writeFileSync(path.join(project, 'CLAUDE.md'), '# Rules\n')
    await assert.rejects(ctx.bridge.request('memory.get', { scope: 'project', path: project }), { code: 'workspace_not_allowed' })
    ctx.setPick(project)
    await ctx.bridge.request('workspaces.pick', {})
    const folder = await ctx.bridge.request('memory.get', { scope: 'project', path: project })
    assert.equal(folder.name, 'CLAUDE.md')
    await ctx.bridge.request('memory.put', { scope: 'project', path: project, text: '# Rules\n\n- Tabs', version: folder.version })
    assert.equal(readFileSync(path.join(project, 'CLAUDE.md'), 'utf8'), '# Rules\n\n- Tabs\n')
    assert.deepEqual(await ctx.bridge.request('memory.projects', {}), [{ path: project, name: 'project', exists: true, file: 'CLAUDE.md', size: 16, hasMemory: true }])
    assert.equal(ctx.children.length, 0)
  } finally {
    ctx.cleanup()
  }
})

test('extension approvals are written by the bridge only, for the files the user reviewed', async () => {
  const ctx = setup()
  try {
    const listed = await ctx.bridge.request('extensions.list', {})
    assert.equal(listed.enabled, false)
    assert.deepEqual(listed.global, [])
    assert.deepEqual(listed.agents.map(({ name, source }) => [name, source]), [['scout', 'builtin'], ['planner', 'builtin'], ['reviewer', 'builtin'], ['worker', 'builtin']])
    assert.equal((await ctx.bridge.request('extensions.setEnabled', { enabled: true })).enabled, true)

    const project = path.join(ctx.agentDir, 'repo')
    mkdirSync(path.join(project, '.pi', 'extensions'), { recursive: true })
    mkdirSync(path.join(project, '.pi', 'agents'), { recursive: true })
    const file = path.join(project, '.pi', 'extensions', 'lint.ts')
    writeFileSync(file, 'export default () => {}\n')
    writeFileSync(path.join(project, '.pi', 'agents', 'docs.md'), '---\ndescription: Docs\n---\nWrite docs.\n')
    // A folder the user never chose cannot be approved from.
    await assert.rejects(ctx.bridge.request('extensions.trust', { path: file, hash: 'x' }), { code: 'workspace_not_allowed' })
    ctx.setPick(project)
    await ctx.bridge.request('workspaces.pick', {})
    const [folder] = (await ctx.bridge.request('extensions.list', {})).folders
    assert.deepEqual(folder.agents.map(({ name }) => name), ['docs'])
    const [lint] = folder.extensions
    assert.equal(lint.status, 'new')

    // The approval names the hash the user saw; a file changed since then is refused.
    await assert.rejects(ctx.bridge.request('extensions.trust', { path: file, hash: '0'.repeat(64) }), { code: 'extension_changed' })
    assert.equal((await ctx.bridge.request('extensions.trust', { path: file, hash: lint.hash })).status, 'trusted')
    const stored = JSON.parse(readFileSync(path.join(ctx.agentDir, 'extensions-trust.json'), 'utf8'))
    assert.equal(stored.enabled, true)
    assert.equal(stored.trusted[realpathSync(file)].hash, lint.hash)
    writeFileSync(file, 'export default () => { /* new */ }\n')
    assert.equal((await ctx.bridge.request('extensions.list', {})).folders[0].extensions[0].status, 'changed')
    await ctx.bridge.request('extensions.revoke', { path: file })
    assert.equal((await ctx.bridge.request('extensions.list', {})).folders[0].extensions[0].status, 'new')
    await assert.rejects(ctx.bridge.request('extensions.trust', { path: path.join(project, 'elsewhere.ts'), hash: lint.hash }), { code: 'extension_not_found' })
    assert.equal(ctx.children.length, 0, 'none of this starts the agent')
  } finally {
    ctx.cleanup()
  }
})

test('the host starts on first use and receives stored credentials before the first request', async () => {
  const ctx = setup()
  try {
    await ctx.bridge.request('providers.saveKey', { providerId: 'openai', apiKey: ' sk-secret ' })
    assert.equal(ctx.children.length, 0, 'saving a key does not start the agent')
    const file = path.join(ctx.agentDir, 'credentials.json')
    const stored = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(stored.keys.openai, 'sk-secret')
    assert.equal(stored.version, 2)
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)

    await ctx.bridge.request('sessions.list', {})
    assert.equal(ctx.children.length, 1)
    const [child] = ctx.children
    assert.equal(child.options.env.AIVORY_AGENT_DIR, ctx.agentDir)
    assert.equal(child.options.env.AIVORY_AGENT_HOST, '1')
    assert.deepEqual(child.received.map((message) => message.method), ['providers.setKey', 'sessions.list'])
    assert.deepEqual(child.received[0].params, { providerId: 'openai', apiKey: 'sk-secret' })

    child.emit('message', { type: 'event', event: 'session.stream', data: { sessionId: 's' } })
    assert.deepEqual(ctx.events, [{ event: 'session.stream', data: { sessionId: 's' } }])
    await assert.rejects(ctx.bridge.request('providers.setKey', { providerId: 'x', apiKey: 'y' }), { code: 'unknown_method' })
  } finally { ctx.cleanup() }
})

test('legacy encrypted secrets migrate once, while unavailable legacy entries stay recoverable', async () => {
  const keychain = fakeSafeStorage()
  const secrets = { type: 'oauth', refresh: 'r', access: 'a', expires: 1 }
  const encrypt = (value) => keychain.encryptString(value).toString('base64')
  const ctx = setup({ legacySafeStorage: keychain })
  try {
    const file = path.join(ctx.agentDir, 'credentials.json')
    writeFileSync(file, JSON.stringify({
      version: 1, keys: { anthropic: encrypt('k1'), openai: 'unavailable' },
      oauth: { codex: encrypt(JSON.stringify(secrets)) },
      custom: [{ id: 'mine', key: encrypt('custom-key'), models: [] }],
    }))
    await ctx.bridge.request('models.list')
    const stored = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(stored.version, 2)
    assert.deepEqual(stored.keys, { anthropic: 'k1' })
    assert.deepEqual(stored.oauth.codex, secrets)
    assert.equal(stored.custom[0].key, 'custom-key')
    assert.deepEqual(stored.legacy.keys, { openai: 'unavailable' })
    assert.equal(ctx.children[0].received[0].params.apiKey, 'k1')
  } finally { ctx.cleanup() }
})

test('custom providers are validated by the host before they are stored, and keep their key on edit', async () => {
  const ctx = setup({ responses: { 'providers.validateCustom': (params) => { if (params.id === 'openai') throw Object.assign(new Error('taken'), { code: 'provider_exists' }); return { ok: true } } } })
  try {
    await assert.rejects(ctx.bridge.request('providers.saveCustom', { id: 'openai', api: 'openai-completions', baseUrl: 'https://x.test/v1', models: [{ id: 'm' }] }), { code: 'provider_exists' })
    assert.deepEqual(await ctx.bridge.request('providers.customList', {}), [])
    await ctx.bridge.request('providers.saveCustom', { id: 'local', name: 'Local', api: 'openai-completions', baseUrl: 'http://127.0.0.1:8080/v1', models: [{ id: 'qwen', contextWindow: 32768 }], apiKey: 'lk' })
    await ctx.bridge.request('providers.saveCustom', { id: 'local', name: 'Local 2', api: 'openai-completions', baseUrl: 'http://127.0.0.1:8080/v1', models: [{ id: 'qwen' }] })
    const list = await ctx.bridge.request('providers.customList', {})
    assert.deepEqual(list, [{ id: 'local', name: 'Local 2', baseUrl: 'http://127.0.0.1:8080/v1', api: 'openai-completions', models: [{ id: 'qwen' }], hasKey: true }])
    const sent = ctx.children[0].received.filter((message) => message.method === 'providers.registerCustom').at(-1)
    assert.equal(sent.params.apiKey, 'lk')
    await ctx.bridge.request('providers.deleteCustom', { id: 'local' })
    assert.deepEqual(await ctx.bridge.request('providers.customList', {}), [])
    assert.equal(ctx.children[0].received.at(-1).method, 'providers.unregisterCustom')
  } finally { ctx.cleanup() }
})

test('custom provider edits apply only after persistence and serialize with edits and deletes', async (t) => {
  const applied = []
  const ctx = setup({ responses: {
    'providers.registerCustom': (params) => {
      if (params.name === 'sdk-rejected') throw new Error('registration failed')
      applied.push(params)
    },
    'providers.unregisterCustom': () => { applied.push(null) },
  } })
  t.after(ctx.cleanup)
  const { bridge } = ctx
  const original = { id: 'local', api: 'openai-completions', baseUrl: 'https://old.test', models: [{ id: 'm' }], apiKey: 'old' }
  const edit = { ...original, api: 'openai-responses', baseUrl: 'https://new.test', apiKey: '' }
  const saved = () => JSON.parse(readFileSync(bridge.credentialsPath(), 'utf8')).custom
  await bridge.request('providers.saveCustom', original)
  const fs = bridge.fs
  bridge.fs = { ...fs, rename: async () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }) } }
  await assert.rejects(bridge.request('providers.saveCustom', edit), { code: 'ENOSPC' })
  await assert.rejects(bridge.request('providers.deleteCustom', { id: 'local' }), { code: 'ENOSPC' })
  assert.deepEqual(applied.map((p) => p.baseUrl), ['https://old.test'])
  assert.equal(saved()[0].api, original.api)
  assert.equal((await bridge.request('providers.customList'))[0].baseUrl, original.baseUrl)
  bridge.fs = fs
  await assert.rejects(bridge.request('providers.saveCustom', { ...edit, name: 'sdk-rejected' }), /registration failed/)
  assert.equal(saved()[0].baseUrl, original.baseUrl)
  await Promise.all([
    bridge.request('providers.saveCustom', { ...edit, apiKey: 'rotated' }),
    bridge.request('providers.saveCustom', { ...edit, name: 'last' }),
  ])
  assert.deepEqual([applied.at(-1).name, saved()[0].key], ['last', 'rotated'])
  await Promise.all([bridge.request('providers.saveCustom', original), bridge.request('providers.deleteCustom', { id: 'local' })])
  assert.deepEqual(saved(), [])
  assert.equal(applied.at(-1), null)
  await assert.rejects(bridge.request('providers.validateCustom', original), { code: 'unknown_method' })
})

test('new sessions accept no folder or a workspace picked in the native dialog', async () => {
  const ctx = setup()
  try {
    const dir = path.join(ctx.agentDir, 'project')
    mkdirSync(dir)
    await ctx.bridge.request('sessions.create', { permission: 'ask' })
    const folderless = ctx.children[0].received.find((message) => message.method === 'sessions.create')
    assert.equal(folderless.params.cwd, undefined)
    assert.equal(folderless.params.permission, 'ask')
    await assert.rejects(ctx.bridge.request('sessions.create', { cwd: dir }), { code: 'workspace_not_allowed' })
    await assert.rejects(ctx.bridge.request('sessions.create', { cwd: 'relative/path' }), { code: 'invalid_input' })
    assert.equal(await ctx.bridge.request('workspaces.pick', {}), null, 'a cancelled dialog changes nothing')
    ctx.setPick(dir)
    assert.deepEqual(await ctx.bridge.request('workspaces.pick', {}), { path: dir, name: 'project', exists: true })
    await ctx.bridge.request('sessions.create', { cwd: dir, provider: 'mock', modelId: 'm' })
    const create = ctx.children[0].received.findLast((message) => message.method === 'sessions.create')
    assert.deepEqual(create.params, { cwd: dir, provider: 'mock', modelId: 'm' })
    assert.deepEqual(await ctx.bridge.request('workspaces.list', {}), [{ path: dir, name: 'project', exists: true }])
    await ctx.bridge.request('workspaces.forget', { path: dir })
    assert.deepEqual(await ctx.bridge.request('workspaces.list', {}), [])
  } finally { ctx.cleanup() }
})

test('a host exit fails pending requests, notifies the renderer, and the next request restarts it', async () => {
  const ctx = setup({ responses: { 'session.abort': () => new Promise(() => {}) } })
  try {
    await ctx.bridge.request('sessions.list', {})
    const first = ctx.children[0]
    first.postMessage = (message) => { first.received.push(message) } // never answers
    const pending = ctx.bridge.request('session.get', { sessionId: 's' })
    await new Promise((resolve) => setImmediate(resolve))
    first.emit('exit', 1)
    await assert.rejects(pending, { code: 'host_exited' })
    assert.deepEqual(ctx.events.at(-1), { event: 'host.exit', data: { code: 1 } })
    await ctx.bridge.request('sessions.list', {})
    assert.equal(ctx.children.length, 2)
  } finally { ctx.cleanup() }
})

test('package extensions are listed apart and approved by the package folder', { timeout: 90_000 }, async () => {
  const { installDemoPackage, recordPackages } = await import('./package-fixture.mjs')
  const ctx = setup()
  try {
    const root = installDemoPackage(ctx.agentDir)
    await recordPackages(ctx.agentDir)
    const listed = await ctx.bridge.request('extensions.list', {})
    assert.deepEqual(listed.global, [])
    assert.deepEqual(listed.packages.map(({ name, scope, kind, status, path: where }) => [name, scope, kind, status, where]), [['npm:pi-demo', 'package', 'package', 'new', realpathSync(root)]])
    const [item] = listed.packages
    assert.equal((await ctx.bridge.request('extensions.trust', { path: item.path, hash: item.hash })).status, 'trusted')
    assert.equal(JSON.parse(readFileSync(path.join(ctx.agentDir, 'extensions-trust.json'), 'utf8')).trusted[item.path].scope, 'package')
    writeFileSync(path.join(root, 'extensions', 'greeter.ts'), 'export default () => { /* updated */ }\n')
    assert.equal((await ctx.bridge.request('extensions.list', {})).packages[0].status, 'changed')
    assert.equal(ctx.children.length, 0, 'none of this starts the agent')
  } finally {
    ctx.cleanup()
  }
})

test('the IPC handler rejects untrusted senders and returns error codes in an envelope', async () => {
  const handlers = new Map()
  const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) }
  const bridge = { request: async (method) => { if (method === 'boom') throw Object.assign(new Error('no'), { code: 'session_busy' }); return { method } } }
  registerAgentBridge(ipcMain, (event) => event.trusted, () => bridge)
  const handle = handlers.get('desktop:agent-call')
  assert.deepEqual(await handle({ trusted: false }, 'sessions.list', {}), { ok: false, error: { code: 'untrusted', message: 'Untrusted desktop request' } })
  assert.deepEqual(await handle({ trusted: true }, 'sessions.list', {}), { ok: true, result: { method: 'sessions.list' } })
  assert.deepEqual(await handle({ trusted: true }, 'boom', {}), { ok: false, error: { code: 'session_busy', message: 'no' } })
})

test('OAuth changes go to the private local file and are replayed after a fresh bridge', async () => {
  const ctx = setup()
  try {
    await ctx.bridge.request('providers.list')
    const providerId = 'openai-codex'
    const credential = { type: 'oauth', access: 'private-access', refresh: 'private-refresh', expires: 123 }
    const [first] = ctx.children
    first.emit('message', { type: 'credential', providerId, credential })
    await ctx.bridge.credentialWrites
    assert.deepEqual(ctx.events, [])
    const file = path.join(ctx.agentDir, 'credentials.json')
    const saved = readFileSync(file, 'utf8')
    assert.deepEqual(JSON.parse(saved).oauth[providerId], credential)
    const { fork, children } = fakeFork()
    const restarted = new AgentBridge({
      fork, hostPath: '/app/agent/host.mjs', agentDir: ctx.agentDir,
      send: () => {},
    })
    await restarted.request('providers.list')
    assert.deepEqual(children[0].received[0].params.entries, [{ providerId, credential }])
    await assert.rejects(restarted.request('providers.restoreCredentials', { entries: [] }), { code: 'unknown_method' })
    children[0].emit('message', { type: 'credential', providerId, credential: null })
    await restarted.credentialWrites
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).oauth, {})
  } finally { ctx.cleanup() }
})

test('OAuth survives a host restart without keychain access', async () => {
  const ctx = setup()
  try {
    await ctx.bridge.request('providers.list')
    const providerId = 'openai-codex'
    const credential = { type: 'oauth', access: 'access', refresh: 'refresh', expires: 123 }
    ctx.children[0].emit('message', { type: 'credential', providerId, credential })
    ctx.children[0].emit('exit', 0)
    await ctx.bridge.request('providers.list')
    assert.deepEqual(ctx.children[1].received[0].params.entries, [{ providerId, credential }])
    assert.deepEqual(JSON.parse(readFileSync(path.join(ctx.agentDir, 'credentials.json'), 'utf8')).oauth[providerId], credential)
  } finally { ctx.cleanup() }
})

test('only remembered workspace folders can be revealed in the file manager', async () => {
  const ctx = setup()
  try {
    const opened = []
    ctx.bridge.openPath = async (dir) => { opened.push(dir); return '' }
    const dir = path.join(ctx.agentDir, 'project')
    mkdirSync(dir)
    writeFileSync(path.join(ctx.agentDir, 'tool.sh'), '#!/bin/sh\n')
    await assert.rejects(ctx.bridge.request('workspaces.reveal', { path: dir }), { code: 'workspace_not_allowed' })
    await assert.rejects(ctx.bridge.request('workspaces.reveal', { path: 'project' }), { code: 'invalid_input' })
    ctx.setPick(dir)
    await ctx.bridge.request('workspaces.pick', {})
    assert.deepEqual(await ctx.bridge.request('workspaces.reveal', { path: `${dir}${path.sep}` }), { ok: true })
    assert.deepEqual(opened, [dir])
    ctx.bridge.openPath = async () => 'No application'
    await assert.rejects(ctx.bridge.request('workspaces.reveal', { path: dir }), { code: 'open_failed' })
    rmSync(dir, { recursive: true })
    await assert.rejects(ctx.bridge.request('workspaces.reveal', { path: dir }), { code: 'cwd_missing' })
    assert.equal(ctx.children.length, 0, 'revealing a folder does not start the agent host')
  } finally { ctx.cleanup() }
})

test('task files open with the default app or show in the folder; programs are only revealed', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'aivory-open-'))
  const located = (params) => {
    if (params.path === 'gone.pdf') throw Object.assign(new Error('The file or folder no longer exists'), { code: 'not_found' })
    if (params.markdownLink) return { path: path.join(root, 'build.sh'), kind: 'file' }
    return { path: path.join(root, params.path), kind: params.path === 'src' ? 'directory' : 'file' }
  }
  const ctx = setup({ responses: { 'files.locate': located } })
  try {
    const opened = []
    const revealed = []
    ctx.bridge.openPath = async (target) => { opened.push(target); return '' }
    ctx.bridge.revealPath = (target) => { revealed.push(target) }
    assert.deepEqual(await ctx.bridge.request('files.open', { sessionId: 's', path: 'docs/report.pdf' }), { ok: true })
    assert.deepEqual(await ctx.bridge.request('files.open', { sessionId: 's', path: 'src' }), { ok: true })
    assert.deepEqual(await ctx.bridge.request('files.reveal', { sessionId: 's', path: 'build.sh' }), { ok: true })
    for (const file of ['build.sh', 'setup.EXE', 'run.command', 'install.ps1', 'link.url']) {
      await assert.rejects(ctx.bridge.request('files.open', { sessionId: 's', path: file }), { code: 'runnable_file' })
    }
    assert.deepEqual(opened, [path.join(root, 'docs/report.pdf'), path.join(root, 'src')])
    assert.deepEqual(revealed, [path.join(root, 'build.sh')])
    // The host resolved every path inside the task's folder.
    const asked = ctx.children[0].received.filter((message) => message.method === 'files.locate').map((message) => message.params)
    assert.equal(asked.length, 8)
    assert.ok(asked.every((params) => params.sessionId === 's'))
    await ctx.bridge.request('files.reveal', { sessionId: 's', path: './build.sh#L12', markdownLink: true })
    assert.deepEqual(revealed, [path.join(root, 'build.sh'), path.join(root, 'build.sh')])
    assert.deepEqual(ctx.children[0].received.at(-1).params,
      { sessionId: 's', path: './build.sh#L12', markdownLink: true })
    await assert.rejects(ctx.bridge.request('files.open', { sessionId: 's', path: 'gone.pdf' }), { code: 'not_found' })
    await assert.rejects(ctx.bridge.request('files.open', { sessionId: 's', path: '' }), { code: 'invalid_input' })
    ctx.bridge.openPath = async () => 'No application'
    await assert.rejects(ctx.bridge.request('files.open', { sessionId: 's', path: 'notes.txt' }), { code: 'open_failed' })
    // The renderer cannot ask for absolute paths itself.
    await assert.rejects(ctx.bridge.request('files.locate', { sessionId: 's', path: 'notes.txt' }), { code: 'unknown_method' })
  } finally {
    ctx.cleanup()
    rmSync(root, { recursive: true, force: true })
  }
})

test('queue, compaction and image requests are forwarded to the host', async () => {
  const ctx = setup()
  try {
    for (const method of ['session.steer', 'session.clearQueue', 'session.compact', 'session.image', 'sessions.snapshot']) {
      await ctx.bridge.request(method, { sessionId: 's' })
      assert.equal(ctx.children[0].received.findLast((message) => message.type === 'request')?.method, method)
    }
  } finally { ctx.cleanup() }
})
