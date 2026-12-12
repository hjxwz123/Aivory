import { test } from 'node:test'
import assert from 'node:assert/strict'
import { link, mkdtemp, mkdir, realpath, rm, symlink, truncate, writeFile as put } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { listFiles, locateFile, MAX_DOCUMENT_BYTES, readDocument, readFile, searchFiles, writeFile } from '../agent/workspace-files.mjs'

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

test('concurrent saves from the same version have exactly one winner, including through a hard link', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'aivory-concurrent-save-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await put(join(root, 'note'), 'initial')
  await link(join(root, 'note'), join(root, 'alias'))
  const edits = ['a'.repeat(400_000), 'short']
  for (let i = 0; i < 5; i++) {
    const { version } = await readFile(root, 'note')
    const values = edits.map((text) => text + i)
    const results = await Promise.allSettled(['note', 'alias'].map((name, index) => writeFile(root, name, values[index], version)))
    const winner = results.findIndex((result) => result.status === 'fulfilled')
    assert.notEqual(winner, -1)
    assert.equal(results[1 - winner].reason?.code, 'conflict')
    const saved = await readFile(root, 'alias')
    assert.equal(saved.version, results[winner].value.version)
    assert.equal(saved.text, values[winner])
  }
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

test('PDF and Office files are read whole for the previewers, within the workspace and a size limit', { skip: process.platform === 'win32' }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'aivory-docs-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'root')
  await mkdir(join(root, 'docs'), { recursive: true })
  const pdf = Buffer.from('%PDF-1.7\n\0binary')
  await put(join(root, 'docs', 'Report.PDF'), pdf)
  await put(join(base, 'secret.pdf'), pdf)
  await symlink(join(base, 'secret.pdf'), join(root, 'escape.pdf'))
  assert.deepEqual(await readDocument(root, 'docs/Report.PDF'), { path: 'docs/Report.PDF', size: pdf.length, kind: 'document', data: pdf.toString('base64') })
  await assert.rejects(readDocument(root, 'escape.pdf'), { code: 'outside' })
  await assert.rejects(readDocument(root, '../secret.pdf'), { code: 'outside' })
  await assert.rejects(readDocument(root, 'docs'), { code: 'unsupported' })
  await assert.rejects(readDocument(root, 'notes.txt'), { code: 'unsupported' })
  await assert.rejects(readDocument(root, 'missing.docx'), { code: 'not_found' })
  await put(join(root, 'big.xlsx'), '')
  await truncate(join(root, 'big.xlsx'), MAX_DOCUMENT_BYTES + 1)
  assert.equal((await readDocument(root, 'big.xlsx')).kind, 'too-large')

  const real = await realpath(root)
  assert.deepEqual(await locateFile(root, 'docs/Report.PDF'), { path: join(real, 'docs', 'Report.PDF'), kind: 'file' })
  assert.deepEqual(await locateFile(root, 'docs'), { path: join(real, 'docs'), kind: 'directory' })
  await assert.rejects(locateFile(root, 'escape.pdf'), { code: 'outside' })
  await assert.rejects(locateFile(root, '/etc/passwd'), { code: 'invalid_path' })

  const markdownLink = { markdownLink: true }
  const filename = 'Report 更新 #1.md'
  const saved = join(real, 'docs', filename)
  await put(saved, 'Report')
  const relative = 'docs/' + encodeURIComponent(filename)
  for (const href of [relative + '#L12', relative + ':12:3', pathToFileURL(saved).href + '#L12', join(root, relative)]) {
    assert.deepEqual(await locateFile(root, href, markdownLink), { path: saved, kind: 'file' })
  }
  assert.deepEqual(await locateFile(root, './docs/', markdownLink), { path: join(real, 'docs'), kind: 'directory' })
  await assert.rejects(locateFile(root, pathToFileURL(join(base, 'secret.pdf')).href, markdownLink), { code: 'outside' })
  await assert.rejects(locateFile(root, 'escape.pdf', markdownLink), { code: 'outside' })
  await assert.rejects(locateFile(root, 'file://server/share/file.md', markdownLink), { code: 'invalid_path' })
  await assert.rejects(locateFile(root, 'missing.md#L5', markdownLink), { code: 'not_found' })
})
