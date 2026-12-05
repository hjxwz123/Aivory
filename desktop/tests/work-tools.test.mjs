import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { normalizeCatalog, skillFilePath, WorkTools } from '../agent/work-tools.mjs'

const catalog = {
  servers: [
    { id: 'umcp_1', kind: 'usermcp', name: '腾讯文档', connectorId: 'builtin-tencent-docs', tools: [
      { name: 'mcp_fetch-doc_aaaa', title: 'fetch-doc', description: 'Fetch a document', inputSchema: { properties: { id: { type: 'string' } } } },
      { name: 'bad name', title: 'x', inputSchema: {} },
      { name: 'mcp_no_schema', title: 'y', inputSchema: [] },
    ] },
    { id: 'empty', name: 'Empty', tools: [] },
  ],
  skills: [
    { id: 'sk1', name: 'Weekly Report', description: 'Write the weekly report', instructions: 'Use the template.', files: 2, version: 5 },
    { id: 'sk2', name: '周报助手', description: '', instructions: '按模板写周报。', version: 1 },
    { id: 'sk3', name: 'Empty', instructions: '   ' },
  ],
}

test('the catalog keeps callable tools, usable skills and how to reach each service', () => {
  const normalized = normalizeCatalog({ ...catalog, servers: [
    { ...catalog.servers[0], connection: { url: 'https://docs.example.com/{{path1}}/mcp', fields: [{ kind: 'path', name: 'path1' }, { kind: 'header', name: 'Authorization' }, { kind: 'header', name: 'bad header' }, { kind: 'cookie', name: 'x' }] } },
    { id: 'm2', name: 'Bad address', connection: { url: 'ftp://x/mcp', fields: [] }, tools: catalog.servers[0].tools },
    catalog.servers[1],
  ] })
  assert.equal(normalized.servers.length, 2)
  assert.deepEqual(normalized.servers[0].tools.map(({ name }) => name), ['mcp_fetch-doc_aaaa'])
  assert.deepEqual(normalized.servers[0].tools[0].inputSchema, { type: 'object', properties: { id: { type: 'string' } } })
  assert.deepEqual(normalized.servers[0].connection, { url: 'https://docs.example.com/{{path1}}/mcp', fields: [{ kind: 'path', name: 'path1' }, { kind: 'header', name: 'Authorization' }] })
  assert.equal(normalized.servers[1].connection, null)
  assert.deepEqual(normalized.skills.map(({ id }) => id), ['sk1', 'sk2'])
  for (const bad of ['../x', '/etc/passwd', 'a/../../b', 'SKILL.md', 'a\\b', '']) assert.equal(skillFilePath(bad), null, bad)
  assert.equal(skillFilePath('scripts/run.py'), 'scripts/run.py')
})

test('skills are written as SKILL.md folders, files are staged once per version, and server features relay to the renderer', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aivory-tools-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const events = []
  const tools = new WorkTools({ dir, emit: (event, data) => events.push({ event, data }), timeoutMs: 200 })
  assert.deepEqual((await tools.sync(catalog)).needFiles, ['sk1'])
  const weekly = readFileSync(path.join(dir, 'skills', 'weekly-report', 'SKILL.md'), 'utf8')
  assert.match(weekly, /^---\nname: weekly-report\ndescription: "Weekly Report: Write the weekly report"\n---\n\n# Weekly Report\n\nUse the template.\n$/)
  const chinese = (await import('node:fs')).readdirSync(path.join(dir, 'skills')).find((name) => name.startsWith('skill-'))
  assert.match(readFileSync(path.join(dir, 'skills', chinese, 'SKILL.md'), 'utf8'), /description: "周报助手"/)

  assert.equal(await tools.putSkillFiles({ id: 'sk1', files: [
    { path: 'templates/report.md', data: Buffer.from('# Report').toString('base64') },
    { path: '../escape.txt', data: Buffer.from('no').toString('base64') },
  ] }), true)
  assert.equal(readFileSync(path.join(dir, 'skills', 'weekly-report', 'templates', 'report.md'), 'utf8'), '# Report')
  assert.equal(existsSync(path.join(dir, 'skills', 'escape.txt')), false)
  assert.deepEqual((await tools.sync(catalog)).needFiles, [])
  assert.deepEqual((await tools.sync({ ...catalog, skills: [{ ...catalog.skills[0], version: 6 }] })).needFiles, ['sk1'])
  assert.equal(existsSync(path.join(dir, 'skills', chinese)), false)

  // MCP services run locally (work-mcp.mjs): no relayed proxy tools.
  const reloaded = new WorkTools({ dir, emit: () => {} })
  await reloaded.load()
  assert.deepEqual(reloaded.definitions(), [])
  assert.deepEqual(reloaded.definitions('/w'), [])
  assert.deepEqual([...tools.labels().keys()], [])
  assert.deepEqual(reloaded.servers.map(({ id }) => id), ['umcp_1'])
  assert.deepEqual(reloaded.summary.servers, [{ id: 'umcp_1', name: '腾讯文档', icon: '', connectorId: 'builtin-tencent-docs', tools: 1, local: false }])

  const pending = tools.relay('aivory:publish_artifact', { path: 'site' })
  const [{ event, data }] = events.splice(0)
  assert.equal(event, 'tool.call')
  assert.deepEqual(data.arguments, { path: 'site' })
  assert.equal(tools.respond({ requestId: data.requestId, ok: true, output: 'Published', result: { url: 'u' } }), true)
  assert.deepEqual(await pending, { ok: true, output: 'Published', result: { url: 'u' } })
  assert.equal(tools.respond({ requestId: data.requestId, ok: true, output: 'late' }), false)

  const failing = tools.relay('aivory:publish_artifact', {})
  tools.respond({ requestId: events.splice(0)[0].data.requestId, ok: false, error: 'quota exceeded' })
  await assert.rejects(failing, /quota exceeded/)
  await assert.rejects(tools.relay('aivory:publish_artifact', {}), /did not answer in time/)
  const controller = new AbortController()
  const aborted = tools.relay('aivory:publish_artifact', {}, controller.signal)
  controller.abort()
  await assert.rejects(aborted, /cancelled/)
})
