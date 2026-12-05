import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { normalizeServerConfig, toolPrefix, WorkMcp } from '../agent/work-mcp.mjs'

const catalog = { source: 'modelscope', id: '@amap/amap-maps', title: '高德地图', logo: 'https://resources.modelscope.cn/amap.png' }

test('mcp.json entries are checked: one command or one http(s) URL, valid options', () => {
  assert.deepEqual(normalizeServerConfig({ command: 'npx', args: ['-y', 'server'], env: { A: 'b' }, exposure: 'codemode-deferred', timeout: 30 }).config,
    { command: 'npx', args: ['-y', 'server'], env: { A: 'b' }, exposure: 'codemode', timeout: 30 })
  assert.deepEqual(normalizeServerConfig({ url: 'https://x.example/mcp', headers: { 'X-Key': 'v' }, enabled: false, toolExposure: { 'get_*': 'direct' } }).config,
    { url: 'https://x.example/mcp', headers: { 'X-Key': 'v' }, enabled: false, toolExposure: { 'get_*': 'direct' } })
  for (const bad of [null, [], {}, { command: 'a', url: 'https://x' }, { url: 'ftp://x' }, { command: 'a', args: 'b' }, { command: 'a', env: { A: 1 } },
    { url: 'https://x', headers: { 'bad header': 'v' } }, { command: 'a', exposure: 'sometimes' }, { type: 'sse', url: 'https://x' }]) {
    assert.ok(normalizeServerConfig(bad).error, JSON.stringify(bad))
  }
  // Where a server came from is kept when it is a ModelScope id and an https logo.
  assert.deepEqual(normalizeServerConfig({ command: 'npx', catalog }).config, { command: 'npx', catalog })
  assert.deepEqual(normalizeServerConfig({ command: 'npx', catalog: { ...catalog, logo: 'http://x/a.png' } }).config.catalog, { ...catalog, logo: '' })
  for (const bad of [{ ...catalog, source: 'aivory' }, { ...catalog, id: '../x' }, { ...catalog, id: 'no-owner' }]) {
    assert.equal(normalizeServerConfig({ command: 'npx', catalog: bad }).config.catalog, undefined, JSON.stringify(bad))
  }
})

test('mcp.json servers become Pi MCP config, and the catalog note stays out of it', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aivory-mcp-unit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let codemode = true
  writeFileSync(path.join(dir, 'mcp.json'), JSON.stringify({ $schema: 'https://pi.dev/schemas/mcp.schema.json', mcpServers: {
    files: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '.'] },
    'bad name!': { command: 'x' },
    broken: { url: 'ftp://x' },
  } }))
  // A file the account import used to write is no longer read.
  writeFileSync(path.join(dir, 'mcp-aivory.json'), JSON.stringify({ version: 2, servers: { mcp_1: { imported: { id: 'mcp_1', name: 'Team Docs' } } } }))
  const mcp = new WorkMcp({ agentDir: dir, codemode: () => codemode })
  await mcp.load()
  await mcp.addLocal('amap-maps', { command: 'npx', args: ['-y', '@amap/amap-maps-mcp-server'], env: { AMAP_MAPS_API_KEY: 'k1' }, description: '地图', catalog })

  let config = mcp.loadConfig()
  assert.deepEqual(config.servers.map((entry) => entry.name), ['files', 'amap-maps'])
  assert.equal(config.autoEnableCodemode, true)
  assert.equal(config.errors.length, 2)
  assert.deepEqual(config.servers[1].config, {
    command: 'npx', args: ['-y', '@amap/amap-maps-mcp-server'], env: { AMAP_MAPS_API_KEY: 'k1' }, description: '地图', exposure: 'codemode',
  })
  const view = mcp.view()
  assert.equal(view.shared, undefined)
  assert.deepEqual(view.local.map(({ name, transport, catalog: origin }) => [name, transport, origin?.id]), [['files', 'stdio', undefined], ['amap-maps', 'stdio', '@amap/amap-maps']])
  assert.deepEqual([...mcp.serverTitles()].find(([prefix]) => prefix === toolPrefix('amap-maps')), [toolPrefix('amap-maps'), '高德地图'])
  assert.deepEqual([...mcp.serverTitles()].find(([prefix]) => prefix === toolPrefix('files')), [toolPrefix('files'), 'files'])

  // Codemode off: tools meant for scripts are declared directly.
  codemode = false
  config = mcp.loadConfig()
  assert.equal(config.servers[0].config.exposure, 'direct')
  assert.equal(config.autoEnableCodemode, false)
  codemode = true

  await mcp.setServer('amap-maps', { exposure: 'deferred', enabled: false })
  assert.equal(mcp.loadConfig().servers[1].config.exposure, 'deferred')
  assert.equal(mcp.loadConfig().servers[1].config.enabled, false)
  await assert.rejects(mcp.setServer('amap-maps', { exposure: 'loud' }), /Unknown exposure/)
  await assert.rejects(mcp.setServer('nope', { enabled: true }), /Unknown MCP server/)
  const restarted = new WorkMcp({ agentDir: dir })
  await restarted.load()
  assert.deepEqual(restarted.view().local[1].catalog, catalog)
  assert.equal(restarted.view().local[1].enabled, false)
  if (process.platform !== 'win32') assert.equal(statSync(path.join(dir, 'mcp.json')).mode & 0o777, 0o600)

  // Local servers: added, patched by /mcp, removed.
  await mcp.addLocal('docs', { url: 'https://local.example/mcp' })
  await assert.rejects(mcp.addLocal('bad name', { command: 'x' }), /letters, digits/)
  await assert.rejects(mcp.addLocal('x', { command: 'a', url: 'https://b' }), /both command and url/)
  await assert.rejects(mcp.addLocal('amap_maps', { command: 'other' }), { code: 'mcp_exists' })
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
