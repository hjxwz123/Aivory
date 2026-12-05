import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import JSZip from 'jszip'
import { loadWorkSdk } from '../agent/sdk-identity.mjs'
import { WorkSkills } from '../agent/work-skills.mjs'

const { parseFrontmatter } = await loadWorkSdk()
const document = '---\nname: weekly-report\ndescription: >-\n  Write the weekly report.\n  Use the shared template.\n---\n\nCheck scripts/run.sh.\n'

async function fixture(t) {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'aivory-skill-'))
  t.after(() => rm(agentDir, { recursive: true, force: true }))
  const library = new WorkSkills({ agentDir, parseFrontmatter })
  await library.load()
  return { library, agentDir }
}

const archive = (zip) => zip.generateAsync({ type: 'base64', platform: 'UNIX', compression: 'DEFLATE' })

test('ZIP imports preserve the skill document, executable scripts and nested assets', async (t) => {
  const { library, agentDir } = await fixture(t)
  const zip = new JSZip()
  zip.file('pack/weekly-report/SKILL.md', document)
  zip.file('pack/weekly-report/scripts/run.sh', '#!/bin/sh\necho hello\n', { unixPermissions: 0o100755 })
  zip.file('pack/weekly-report/templates/report.md', '# Report\n')
  const data = await archive(zip)
  await library.install({ source: 'zip', data })
  const skill = path.join(library.dir, 'weekly-report')
  assert.equal(await readFile(path.join(skill, 'SKILL.md'), 'utf8'), document)
  assert.equal(await readFile(path.join(skill, 'scripts/run.sh'), 'utf8'), '#!/bin/sh\necho hello\n')
  assert.equal(await readFile(path.join(skill, 'templates/report.md'), 'utf8'), '# Report\n')
  if (process.platform !== 'win32') assert.equal((await stat(path.join(skill, 'scripts/run.sh'))).mode & 0o700, 0o700)
  assert.equal(library.view()[0].description, 'Write the weekly report. Use the shared template.')
  await assert.rejects(library.install({ source: 'zip', data }), { code: 'skill_exists' })

  await library.setEnabled('weekly-report', false)
  const restarted = new WorkSkills({ agentDir, parseFrontmatter })
  await restarted.load()
  assert.equal(restarted.view()[0].enabled, false)
  assert.deepEqual(restarted.enabledPaths, [])
  await restarted.setEnabled('weekly-report', true)
  assert.deepEqual(restarted.enabledPaths, [path.join(skill, 'SKILL.md')])
  await restarted.remove('weekly-report')
  assert.deepEqual(await readdir(library.dir), [])
})

test('unsafe ZIPs and documents leave no partial install', async (t) => {
  const { library } = await fixture(t)
  for (const [filename, permissions] of [
    ['pack/../escaped.md', 0o100644],
    ['pack/C:/escaped.md', 0o100644],
    ['pack/link.md', 0o120777],
    ['pack/SKILL.MD', 0o100644],
  ]) {
    const zip = new JSZip()
    zip.file('pack/SKILL.md', document)
    zip.file(filename, 'content', { unixPermissions: permissions })
    await assert.rejects(library.install({ source: 'zip', data: await archive(zip) }), { code: 'invalid_skill' })
    assert.deepEqual(await readdir(library.dir), [])
  }
  const zip = new JSZip()
  zip.file('SKILL.md', document)
  zip.file('large.txt', Buffer.alloc(9 * 1024 * 1024))
  await assert.rejects(library.install({ source: 'zip', data: await archive(zip) }), { code: 'invalid_skill' })
  await assert.rejects(library.install({ source: 'text', document: 'just markdown' }), { code: 'invalid_skill' })
  assert.deepEqual(await readdir(library.dir), [])
})

test('pasted and account skills are local packages and preserve downloaded assets', async (t) => {
  const { library } = await fixture(t)
  await library.install({ source: 'text', document })
  const skill = { id: 'a1', name: '图表处理', description: '生成表格', instructions: 'See scripts/chart.py' }
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
  await library.install({ source: 'account', skill, files: [
    { path: 'scripts/chart.py', data: Buffer.from('print("chart")').toString('base64') },
    { path: 'images/sample.png', data: png.toString('base64') },
  ] })
  const imported = library.view().find((entry) => entry.accountId === 'a1')
  assert.equal(imported.source, 'account')
  assert.equal(imported.title, skill.name)
  assert.deepEqual(await readFile(path.join(library.dir, imported.name, 'images/sample.png')), png)
  assert.equal(await readFile(path.join(library.dir, imported.name, 'scripts/chart.py'), 'utf8'), 'print("chart")')
  await assert.rejects(library.install({ source: 'account', skill, files: [] }), { code: 'skill_exists' })
})

test('the work skill library discovers plain folders, tracks edits and forgets removed skills', async (t) => {
  const { library } = await fixture(t)
  const folder = path.join(library.dir, 'weekly-report')
  const file = path.join(folder, 'SKILL.md')
  await mkdir(folder)
  await writeFile(file, document)
  assert.equal(await library.load(), true)
  assert.equal(await library.load(), false)
  assert.deepEqual(library.enabledPaths, [file])
  assert.deepEqual((await readdir(folder)), ['SKILL.md'])

  await writeFile(file, document.replace('Check scripts/run.sh.', 'Check the project log.'))
  assert.equal(await library.load(), true)
  await library.setEnabled('weekly-report', false)
  await writeFile(file, document)
  assert.equal(await library.load(), true)
  assert.deepEqual(library.enabledPaths, [])

  await rm(file)
  assert.equal(await library.load(), true)
  assert.deepEqual(library.view(), [])
})
