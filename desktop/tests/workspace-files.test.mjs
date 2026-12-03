import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, symlink, writeFile as put } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listFiles, readFile, searchFiles, writeFile } from '../agent/workspace-files.mjs'

test('workspace files can be listed, searched and saved, and stale edits are refused', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'aivory-files-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'src'))
  await put(join(root, 'src/note.txt'), 'hello needle\n')
  assert.deepEqual((await listFiles(root, '')).entries.map(({ name }) => name), ['src'])
  assert.equal((await searchFiles(root, 'note', 'name')).results[0].path, 'src/note.txt')
  assert.deepEqual((await searchFiles(root, 'needle', 'content')).results[0], { path: 'src/note.txt', line: 1, text: 'hello needle' })
  const original = await readFile(root, 'src/note.txt')
  const saved = await writeFile(root, 'src/note.txt', 'new text', original.version)
  await assert.rejects(writeFile(root, 'src/note.txt', 'stale', original.version), { code: 'conflict' })
  assert.equal((await readFile(root, 'src/note.txt')).version, saved.version)
  assert.equal((await readFile(root, 'src/note.txt')).text, 'new text')
})

test('raster images are previewed and paths cannot escape the workspace', { skip: process.platform === 'win32' }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'aivory-files-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  await put(join(root, 'image.png'), png)
  await symlink(tmpdir(), join(root, 'outside'))
  assert.equal((await listFiles(root, '')).entries.find(({ name }) => name === 'outside').kind, 'other')
  await assert.rejects(readFile(root, 'outside/unknown.txt'))
  await assert.rejects(readFile(root, '../outside'))
  assert.deepEqual(await readFile(root, 'image.png'), {
    kind: 'image', path: 'image.png', size: png.length, mimeType: 'image/png', data: png.toString('base64'),
  })
})
