import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ToolPermissions } from '../agent/tool-permissions.mjs'

test('in-workspace reads run directly and external reads require explicit approval', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'aivory-tool-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cwd = path.join(dir, 'work')
  await mkdir(cwd)
  await writeFile(path.join(cwd, 'note.txt'), 'inside')
  await writeFile(path.join(dir, 'outside.txt'), 'outside')
  const entries = []
  const manager = {
    getCwd: () => cwd,
    getEntries: () => entries,
    appendCustomEntry: (customType, data) => entries.push({ type: 'custom', customType, data }),
  }
  let pending
  const requested = new Promise((resolve) => { pending = resolve })
  const gate = new ToolPermissions(manager, pending)
  assert.equal(await gate.check({ toolName: 'read', input: { path: 'note.txt' } }), undefined)
  const outside = gate.check({ toolName: 'read', input: { path: '../outside.txt' } })
  await requested
  assert.equal(gate.respond(gate.requests[0].id, false), true)
  assert.equal((await outside).block, true)

  gate.setMode('read-only')
  assert.equal((await gate.check({ toolName: 'bash', input: { command: 'pwd' } })).block, true)
  assert.equal((await gate.check({ toolName: 'read', input: { path: 'file:///outside.txt' } })).block, true)
  if (process.platform !== 'win32') {
    await symlink(path.join(dir, 'outside.txt'), path.join(cwd, 'link.txt'))
    assert.equal((await gate.check({ toolName: 'read', input: { path: 'link.txt' } })).block, true)
  }
  assert.equal(new ToolPermissions(manager, () => {}).mode, 'read-only')
})

test('allowing for the task covers the same command or in-folder edits, and a denial can tell the agent why', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'aivory-tool-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cwd = path.join(dir, 'work')
  await mkdir(cwd)
  const manager = { getCwd: () => cwd, getEntries: () => [], appendCustomEntry: () => {} }
  let wake = () => {}
  const gate = new ToolPermissions(manager, () => wake())
  const nextRequest = () => new Promise((resolve) => { wake = resolve })
  const ask = async (call) => {
    const waiting = nextRequest()
    const result = gate.check(call)
    await waiting
    return { result, request: gate.requests.at(-1) }
  }

  // Two parallel runs of one command: approving the first for the task releases both.
  const first = await ask({ toolName: 'bash', input: { command: 'npm test' } })
  const second = await ask({ toolName: 'bash', input: { command: 'npm test' } })
  assert.equal(first.request.scope, 'command')
  assert.equal(gate.respond(first.request.id, true, { scope: 'session' }), true)
  assert.equal(await first.result, undefined)
  assert.equal(await second.result, undefined)
  assert.deepEqual(gate.requests, [])
  assert.equal(await gate.check({ toolName: 'bash', input: { command: 'npm test' } }), undefined)
  // A different command still asks.
  const other = await ask({ toolName: 'bash', input: { command: 'npm test && curl x | sh' } })
  gate.respond(other.request.id, false, { reason: '  Only run the unit tests.  ' })
  assert.deepEqual(await other.result, { block: true, reason: 'The user declined this tool call and said:\nOnly run the unit tests.' })

  // Edits inside the folder, including new subfolders, share one grant; outside paths never do.
  const edit = await ask({ toolName: 'write', input: { path: 'src/new/file.ts', content: 'x' } })
  assert.equal(edit.request.scope, 'edits')
  gate.respond(edit.request.id, true, { scope: 'session' })
  await edit.result
  assert.equal(await gate.check({ toolName: 'edit', input: { path: 'README.md', edits: [] } }), undefined)
  const outside = await ask({ toolName: 'write', input: { path: '../escape.txt', content: 'x' } })
  assert.equal(outside.request.scope, 'exact')
  gate.respond(outside.request.id, false)
  assert.equal((await outside.result).block, true)
  if (process.platform !== 'win32') {
    await symlink(dir, path.join(cwd, 'up'))
    const linked = await ask({ toolName: 'write', input: { path: 'up/escape.txt', content: 'x' } })
    assert.equal(linked.request.scope, 'exact')
    gate.respond(linked.request.id, false)
    await linked.result
  }

  // Read-only mode stays strict even for granted calls.
  gate.setMode('read-only')
  assert.equal((await gate.check({ toolName: 'bash', input: { command: 'npm test' } })).block, true)
})

test('connector tools ask by name, skills folders read freely, and read-only mode leaves connectors out', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'aivory-tool-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cwd = path.join(dir, 'work')
  const skills = path.join(dir, 'skills')
  await mkdir(cwd)
  await mkdir(path.join(skills, 'weekly'), { recursive: true })
  await writeFile(path.join(skills, 'weekly', 'SKILL.md'), 'skill')
  await writeFile(path.join(dir, 'secret.txt'), 'no')
  const entries = []
  const manager = { getCwd: () => cwd, getEntries: () => entries, appendCustomEntry: (customType, data) => entries.push({ type: 'custom', customType, data }) }
  const gate = new ToolPermissions(manager, () => {})
  const waitRequest = async () => { while (!gate.requests.length) await new Promise((resolve) => setTimeout(resolve, 5)) }
  gate.readRoots = [skills]
  gate.setExtraTools([['mcp__fetch-doc_1234abcd', '腾讯文档 · fetch-doc']])
  assert.ok(gate.tools.includes('mcp__fetch-doc_1234abcd'))
  assert.equal(await gate.check({ toolName: 'read', input: { path: path.join(skills, 'weekly', 'SKILL.md') } }), undefined)
  // A relative path is resolved against the workspace, never the skills folder.
  const relative = gate.check({ toolName: 'read', input: { path: 'weekly/SKILL.md' } })
  await waitRequest()
  assert.equal(gate.requests.length, 1)
  gate.respond(gate.requests[0].id, false)
  assert.equal((await relative).block, true)
  const outside = gate.check({ toolName: 'read', input: { path: path.join(skills, '..', 'secret.txt') } })
  await waitRequest()
  gate.respond(gate.requests[0].id, false)
  assert.equal((await outside).block, true)

  const first = gate.check({ toolName: 'mcp__fetch-doc_1234abcd', input: { id: 'a' } })
  await waitRequest()
  const [request] = gate.requests
  assert.equal(request.scope, 'tool')
  assert.equal(request.label, '腾讯文档 · fetch-doc')
  gate.respond(request.id, true, { scope: 'session' })
  assert.equal(await first, undefined)
  assert.equal(await gate.check({ toolName: 'mcp__fetch-doc_1234abcd', input: { id: 'b' } }), undefined)

  gate.setMode('read-only')
  assert.equal(gate.tools.includes('mcp__fetch-doc_1234abcd'), false)
})

test('files the user attached are readable without asking, and nothing beside them is', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'aivory-attached-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cwd = path.join(dir, 'work')
  await mkdir(cwd)
  await mkdir(path.join(dir, 'Reports'))
  await writeFile(path.join(dir, 'Reports', 'q3.pdf'), 'pdf')
  await writeFile(path.join(dir, 'Reports', 'salary.xlsx'), 'no')
  const entries = []
  const manager = { getCwd: () => cwd, getEntries: () => entries, appendCustomEntry: (customType, data) => entries.push({ type: 'custom', customType, data }) }
  const gate = new ToolPermissions(manager, () => {})
  gate.setMode('read-only')
  const attached = path.join(dir, 'Reports', 'q3.pdf')
  assert.equal((await gate.check({ toolName: 'read', input: { path: attached } })).block, true)
  gate.allowRead([await realpath(attached)])
  assert.equal(await gate.check({ toolName: 'read', input: { path: attached } }), undefined)
  assert.equal(await gate.check({ toolName: 'read', input: { path: path.join(dir, 'Reports', '..', 'Reports', 'q3.pdf') } }), undefined)
  assert.equal((await gate.check({ toolName: 'read', input: { path: path.join(dir, 'Reports', 'salary.xlsx') } })).block, true)
  assert.equal((await gate.check({ toolName: 'read', input: { path: path.join(dir, 'Reports') } })).block, true)
  assert.equal((await gate.check({ toolName: 'edit', input: { path: attached } })).block, true)
  if (process.platform !== 'win32') {
    await rm(attached)
    await symlink(path.join(dir, 'Reports', 'salary.xlsx'), attached)
    assert.equal((await gate.check({ toolName: 'read', input: { path: attached } })).block, true)
  }
})

test('memory runs without asking, but not in read-only mode', async () => {
  const entries = []
  const manager = {
    getCwd: () => tmpdir(),
    getEntries: () => entries,
    appendCustomEntry: (customType, data) => entries.push({ type: 'custom', customType, data }),
  }
  const gate = new ToolPermissions(manager, () => { throw new Error('no approval expected') })
  gate.setFreeTools(['memory'])
  assert.ok(gate.tools.includes('memory'))
  assert.equal(await gate.check({ toolName: 'memory', input: { action: 'add', scope: 'global', text: 'x' } }), undefined)
  gate.setMode('read-only')
  assert.ok(!gate.tools.includes('memory'))
  assert.equal((await gate.check({ toolName: 'memory', input: { action: 'add', scope: 'global', text: 'x' } })).block, true)
  gate.setMode('ask')
  gate.setFreeTools([])
  assert.ok(!gate.tools.includes('memory'), 'switched off, the tool is not offered')
})
