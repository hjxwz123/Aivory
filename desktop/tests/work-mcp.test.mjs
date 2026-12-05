import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fillConnection, normalizeConnection, normalizeServerConfig, sharedServerName, toolPrefix, WorkMcp } from '../agent/work-mcp.mjs'

const shared = (connection, extra = {}) => ({
  id: 'mcp_1', name: 'Team Docs', icon: 'Book', description: 'Search the handbook', connectorId: '',
  tools: ['search', 'get-page'],
  connection, ...extra,
})

test('shared services get stable Pi-safe names, and credentials fill in only where the member set them', () => {
  assert.match(sharedServerName('mcp_1', 'Team Docs'), /^team-docs-[0-9a-f]{4}$/)
  assert.equal(sharedServerName('mcp_1', 'Team Docs'), sharedServerName('mcp_1', 'Team Docs'))
  assert.match(sharedServerName('mcp_2', '腾讯文档'), /^mcp-[0-9a-f]{4}$/)
  assert.equal(toolPrefix('team-docs-1a2b'), 'mcp__team_docs_1a2b__')

  const connection = normalizeConnection({ url: 'https://x.example/{{path1}}/mcp', fields: [
    { kind: 'path', name: 'path1' }, { kind: 'query', name: 'api_key' }, { kind: 'query', name: 'region' }, { kind: 'header', name: 'Authorization' },
  ] })
  assert.deepEqual(fillConnection(connection, {}).missing, [{ kind: 'path', name: 'path1' }])
  assert.deepEqual(fillConnection(connection, { 'path:path1': 'sk/1 2', 'query:api_key': 'k&1', 'header:Authorization': 'Bearer t' }), {
    url: 'https://x.example/sk%2F1%202/mcp?api_key=k%261', headers: { Authorization: 'Bearer t' }, missing: [],
  })
  assert.equal(normalizeConnection({ url: 'https://u:p@x.example/mcp', fields: [] }), null)
  assert.equal(normalizeConnection({ url: 'file:///etc/passwd', fields: [] }), null)
})

test('mcp.json entries are checked: one command or one http(s) URL, valid options', () => {
  assert.deepEqual(normalizeServerConfig({ command: 'npx', args: ['-y', 'server'], env: { A: 'b' }, exposure: 'codemode-deferred', timeout: 30 }).config,
    { command: 'npx', args: ['-y', 'server'], env: { A: 'b' }, exposure: 'codemode', timeout: 30 })
  assert.deepEqual(normalizeServerConfig({ url: 'https://x.example/mcp', headers: { 'X-Key': 'v' }, enabled: false, toolExposure: { 'get_*': 'direct' } }).config,
    { url: 'https://x.example/mcp', headers: { 'X-Key': 'v' }, enabled: false, toolExposure: { 'get_*': 'direct' } })
  for (const bad of [null, [], {}, { command: 'a', url: 'https://x' }, { url: 'ftp://x' }, { command: 'a', args: 'b' }, { command: 'a', env: { A: 1 } },
    { url: 'https://x', headers: { 'bad header': 'v' } }, { command: 'a', exposure: 'sometimes' }, { type: 'sse', url: 'https://x' }]) {
    assert.ok(normalizeServerConfig(bad).error, JSON.stringify(bad))
  }
})

test('shared and local servers become Pi MCP config; group-withheld tools stay hidden; values never reach the view', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aivory-mcp-unit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let codemode = true
  writeFileSync(path.join(dir, 'mcp.json'), JSON.stringify({ $schema: 'https://pi.dev/schemas/mcp.schema.json', mcpServers: {
    files: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '.'] },
    'bad name!': { command: 'x' },
    broken: { url: 'ftp://x' },
  } }))
  const mcp = new WorkMcp({ agentDir: dir, codemode: () => codemode })
  await mcp.load()
  assert.equal(mcp.view().shared.length, 0)
  await mcp.importAccount(shared({ url: 'https://docs.example/mcp', fields: [{ kind: 'header', name: 'Authorization' }] }))
  const name = sharedServerName('mcp_1', 'Team Docs')

  let config = mcp.loadConfig()
  assert.deepEqual(config.servers.map((entry) => entry.name), ['files', name])
  assert.equal(config.autoEnableCodemode, true)
  assert.equal(config.errors.length, 2)
  const docs = config.servers[1].config
  assert.deepEqual(docs, {
    url: 'https://docs.example/mcp', description: 'Search the handbook', exposure: 'codemode',
    toolExposure: { search: 'codemode', 'get-page': 'codemode', '*': 'hidden' },
  })
  assert.equal(config.servers[0].config.exposure, 'codemode')

  await assert.rejects(mcp.setValues('mcp_1', { 'header:Cookie': 'x' }), /Unknown field/)
  await assert.rejects(mcp.setValues('mcp_1', { 'header:Authorization': 'a\nb' }), /single-line/)
  await assert.rejects(mcp.setValues('nope', {}), /Unknown MCP service/)
  await mcp.setValues('mcp_1', { 'header:Authorization': 'Bearer mine' })
  assert.deepEqual(mcp.loadConfig().servers[1].config.headers, { Authorization: 'Bearer mine' })
  const file = path.join(dir, 'mcp-aivory.json')
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  const view = mcp.view()
  assert.ok(!JSON.stringify(view).includes('Bearer mine'))
  assert.deepEqual(view.shared[0].fields, [{ kind: 'header', name: 'Authorization', set: true }])
  assert.deepEqual(view.local.map(({ name: server, transport }) => [server, transport]), [['files', 'stdio']])

  // Codemode off: tools meant for scripts are declared directly.
  codemode = false
  config = mcp.loadConfig()
  assert.equal(config.servers[1].config.exposure, 'direct')
  assert.equal(config.servers[1].config.toolExposure.search, 'direct')
  assert.equal(config.autoEnableCodemode, false)
  codemode = true

  await mcp.setServer(name, { exposure: 'deferred', enabled: false })
  assert.equal(mcp.loadConfig().servers[1].config.exposure, 'deferred')
  assert.equal(mcp.loadConfig().servers[1].config.enabled, false)
  await assert.rejects(mcp.setServer(name, { exposure: 'loud' }), /Unknown exposure/)

  // A key in the address that is not set yet: listed, but nothing to connect to.
  await mcp.importAccount(shared({ url: 'https://zap.example/{{path1}}/mcp', fields: [{ kind: 'path', name: 'path1' }] }, { id: 'mcp_2' }))
  const restarted = new WorkMcp({ agentDir: dir })
  await restarted.load()
  assert.equal(restarted.view().shared[0].enabled, false)
  assert.equal(restarted.view().shared[0].fields[0].set, true)
  await mcp.removeAccount('mcp_1')
  assert.ok(!readFileSync(file, 'utf8').includes('Bearer mine'))
  const zap = mcp.loadConfig().servers.find((entry) => entry.source === file)
  assert.equal(zap.config.enabled, false)
  assert.ok(!zap.config.url.includes('{{'))

  // Local servers: added, patched by /mcp, removed.
  await mcp.addLocal('docs', { url: 'https://local.example/mcp' })
  await assert.rejects(mcp.addLocal('bad name', { command: 'x' }), /letters, digits/)
  await assert.rejects(mcp.addLocal('x', { command: 'a', url: 'https://b' }), /both command and url/)
  await mcp.updateConfig({ name: 'docs' }, { enabled: false })
  let saved = JSON.parse(readFileSync(path.join(dir, 'mcp.json'), 'utf8'))
  assert.equal(saved.$schema, 'https://pi.dev/schemas/mcp.schema.json')
  assert.deepEqual(saved.mcpServers.docs, { url: 'https://local.example/mcp', enabled: false })
  await mcp.updateConfig({ name: 'docs' }, { enabled: true })
  saved = JSON.parse(readFileSync(path.join(dir, 'mcp.json'), 'utf8'))
  assert.deepEqual(saved.mcpServers.docs, { url: 'https://local.example/mcp' })
  await mcp.removeLocal('docs')
  await assert.rejects(mcp.removeLocal('docs'), /Unknown MCP server/)
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'mcp.json'), 'utf8')).mcpServers.docs, undefined)

  await assert.rejects(mcp.addLocal(sharedServerName('mcp_2', 'Team Docs'), { command: 'local-docs' }), { code: 'mcp_exists' })
  assert.deepEqual([...mcp.serverTitles()].find(([prefix]) => prefix === toolPrefix('files')), [toolPrefix('files'), 'files'])
})

test('local JSON imports are atomic and use the same persistent settings as manually added MCP servers', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aivory-mcp-import-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mcp = new WorkMcp({ agentDir: dir })
  await mcp.load()
  const docs = { url: 'https://docs.example/mcp' }
  await assert.rejects(mcp.importLocal({ mcpServers: { docs, invalid: { url: 'file:///tmp/tool.js' } } }), { code: 'invalid_mcp_file' })
  assert.deepEqual(mcp.view().local, [])
  await assert.rejects(mcp.importLocal({ mcpServers: { 'my-docs': docs, my_docs: docs } }), { code: 'mcp_exists' })
  await mcp.importLocal({ mcpServers: { docs, files: { command: 'npx', args: ['-y', 'mcp-files'] } } })
  await mcp.editLocal('docs', { ...docs, enabled: false })
  await assert.rejects(mcp.addLocal('docs', docs), { code: 'mcp_exists' })
  assert.deepEqual(await mcp.localConfig('docs'), { ...docs, enabled: false })

  const local = new WorkMcp({ agentDir: dir })
  await local.load()
  assert.deepEqual(local.view().local.map(({ name, enabled }) => [name, enabled]), [['docs', false], ['files', true]])
})
