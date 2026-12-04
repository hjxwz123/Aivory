import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import memory from '../agent/work-memory.cjs'

const { applyMemoryEdit, memoryToolDefinition, projectMemoryFile, readMemory, writeMemory } = memory

function tempDir(t, name) {
  const dir = mkdtempSync(path.join(tmpdir(), `aivory-memory-${name}-`))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('memories are one-line bullets under "## Memory", added once', () => {
  const first = applyMemoryEdit('', { action: 'add', text: '  Reply in Chinese\n(simplified)  ' })
  assert.equal(first.text, '## Memory\n\n- Reply in Chinese (simplified)\n')
  assert.equal(first.entry, 'Reply in Chinese (simplified)')
  assert.equal(applyMemoryEdit(first.text, { action: 'add', text: '- Reply in Chinese (simplified)' }).changed, false)

  const doc = '# Project\n\nBuild with make.\n'
  assert.equal(applyMemoryEdit(doc, { action: 'add', text: 'Tests: make test' }).text, '# Project\n\nBuild with make.\n\n## Memory\n\n- Tests: make test\n')

  // An existing section grows in place, before the next heading.
  const sectioned = '# Project\n\n## Memory\n\n- One\n\n## Layout\n\nsrc/\n'
  assert.equal(applyMemoryEdit(sectioned, { action: 'add', text: 'Two' }).text, '# Project\n\n## Memory\n\n- One\n- Two\n\n## Layout\n\nsrc/\n')
  assert.equal(applyMemoryEdit('## Memory\n## Next\n', { action: 'add', text: 'Only' }).text, '## Memory\n\n- Only\n\n## Next\n')
})

test('replace and remove need a unique match; removing the last memory drops its heading', () => {
  const text = '# Notes\n\n## Memory\n\n- Use npm\n- Port 3000\n'
  const replaced = applyMemoryEdit(text, { action: 'replace', old_text: 'Use npm', new_text: 'Use pnpm\nalways' })
  assert.equal(replaced.text, '# Notes\n\n## Memory\n\n- Use pnpm always\n- Port 3000\n')
  assert.equal(replaced.previous, 'Use npm')
  assert.throws(() => applyMemoryEdit(text, { action: 'replace', old_text: 'Use yarn', new_text: 'x' }), { code: 'memory_not_found' })
  assert.throws(() => applyMemoryEdit('- a b\n- a c\n', { action: 'remove', old_text: 'a' }), { code: 'memory_ambiguous' })
  assert.throws(() => applyMemoryEdit(text, { action: 'replace', old_text: 'Use npm', new_text: ' ' }), { code: 'invalid_input' })

  const one = applyMemoryEdit(text, { action: 'remove', old_text: 'Port' })
  assert.equal(one.text, '# Notes\n\n## Memory\n\n- Use npm\n')
  assert.equal(one.previous, 'Port 3000')
  assert.equal(applyMemoryEdit(one.text, { action: 'remove', old_text: 'Use npm' }).text, '# Notes\n')
  assert.throws(() => applyMemoryEdit(text, { action: 'forget' }), { code: 'invalid_input' })
})

test('secrets are refused', () => {
  for (const secret of ['key sk-ant-api03-abcdefghijklmnopqrstuvwx', 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'AKIAABCDEFGHIJKLMNOP', '-----BEGIN OPENSSH PRIVATE KEY-----']) {
    assert.throws(() => applyMemoryEdit('', { action: 'add', text: secret }), { code: 'memory_secret' }, secret)
  }
  assert.throws(() => applyMemoryEdit('- Use npm\n', { action: 'replace', old_text: 'npm', new_text: 'xoxb-1234567890-abcdef' }), { code: 'memory_secret' })
})

test('project memory is the file agents already load in the folder', async (t) => {
  const dir = tempDir(t, 'project')
  assert.equal(await projectMemoryFile(dir), path.join(dir, 'AGENTS.md'))
  writeFileSync(path.join(dir, 'CLAUDE.md'), '# Claude\n')
  assert.equal(await projectMemoryFile(dir), path.join(dir, 'CLAUDE.md'))
  writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n')
  assert.equal(await projectMemoryFile(dir), path.join(dir, 'AGENTS.md'))
  mkdirSync(path.join(dir, 'AGENTS.override.md'))
  assert.equal(await projectMemoryFile(dir), path.join(dir, 'AGENTS.md'), 'a folder named like the file is ignored')
})

test('writes follow links inside the folder, never out of it, and detect changes made elsewhere', { skip: process.platform === 'win32' }, async (t) => {
  const dir = tempDir(t, 'links')
  const outside = tempDir(t, 'outside')
  writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n')
  symlinkSync('AGENTS.md', path.join(dir, 'CLAUDE.md'))
  await writeMemory(path.join(dir, 'CLAUDE.md'), '# Agents\n\n- Linked\n', { root: dir })
  assert.equal(lstatSync(path.join(dir, 'CLAUDE.md')).isSymbolicLink(), true, 'the link stays a link')
  assert.equal(readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), '# Agents\n\n- Linked\n')

  const project = tempDir(t, 'hostile')
  writeFileSync(path.join(outside, 'authorized_keys'), 'ssh-ed25519 AAAA\n')
  symlinkSync(path.join(outside, 'authorized_keys'), path.join(project, 'AGENTS.md'))
  await assert.rejects(writeMemory(path.join(project, 'AGENTS.md'), 'pwned\n', { root: project }), { code: 'memory_outside' })
  assert.equal(readFileSync(path.join(outside, 'authorized_keys'), 'utf8'), 'ssh-ed25519 AAAA\n')

  const file = path.join(dir, 'AGENTS.md')
  const opened = await readMemory(file)
  writeFileSync(file, '# Changed in an editor\n')
  await assert.rejects(writeMemory(file, 'stale\n', { root: dir, expected: opened.version }), { code: 'memory_conflict' })
  await assert.rejects(writeMemory(file, 'x'.repeat(33 * 1024), { root: dir }), { code: 'memory_too_large' })
})

test('the memory tool edits global and project memory; folderless tasks only have global', async (t) => {
  const home = path.join(tempDir(t, 'home'), '.aivory')
  const cwd = tempDir(t, 'cwd')
  const tool = memoryToolDefinition({ home, cwd, scratch: false })
  assert.deepEqual(tool.parameters.properties.scope.enum, ['global', 'project'])

  const saved = await tool.execute('c1', { action: 'add', scope: 'global', text: 'Prefers concise answers' })
  assert.match(saved.content[0].text, /Saved to global memory/)
  assert.deepEqual(saved.details.memory, { scope: 'global', action: 'add', file: saved.details.memory.file, text: 'Prefers concise answers', previous: '' })
  assert.equal(readFileSync(path.join(home, 'AGENTS.md'), 'utf8'), '## Memory\n\n- Prefers concise answers\n')
  if (process.platform !== 'win32') assert.equal(statSync(path.join(home, 'AGENTS.md')).mode & 0o777, 0o600)
  assert.deepEqual((await tool.execute('c2', { action: 'add', scope: 'global', text: 'Prefers concise answers' })).details, {})

  await tool.execute('c3', { action: 'add', scope: 'project', text: 'Run tests with pnpm test' })
  const updated = await tool.execute('c4', { action: 'replace', scope: 'project', old_text: 'pnpm test', new_text: 'Run tests with pnpm vitest' })
  assert.deepEqual(updated.details.memory, { scope: 'project', action: 'replace', file: 'AGENTS.md', text: 'Run tests with pnpm vitest', previous: 'Run tests with pnpm test' })
  assert.match((await tool.execute('c5', { action: 'view', scope: 'project' })).content[0].text, /pnpm vitest/)
  await assert.rejects(tool.execute('c6', { action: 'add', scope: 'project', text: 'password sk-abcdefghijklmnopqrstuvwxyz123' }), { code: 'memory_secret' })

  const scratch = memoryToolDefinition({ home, cwd, scratch: true })
  assert.deepEqual(scratch.parameters.properties.scope.enum, ['global'])
  await assert.rejects(scratch.execute('c7', { action: 'add', scope: 'project', text: 'x' }), /no folder/)
})
