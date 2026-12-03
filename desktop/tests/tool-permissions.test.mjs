import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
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
