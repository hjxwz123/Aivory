import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import JSZip from 'jszip'
import { loadWorkSdk } from '../agent/sdk-identity.mjs'
import { WorkSkills } from '../agent/work-skills.mjs'
import { installBundledSkills } from '../user-data.cjs'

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

test('first launch registers the three bundled skills and keeps local changes on later launches', async (t) => {
  const profile = await mkdtemp(path.join(tmpdir(), 'aivory-bundled-skills-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const agentDir = path.join(profile, 'agent')
  const library = new WorkSkills({ agentDir, parseFrontmatter })
  const existing = path.join(library.dir, 'frontend-design', 'SKILL.md')
  const customized = '---\nname: frontend-design\ndescription: Custom frontend workflow\n---\n\nUse the project theme.\n'
  await mkdir(path.dirname(existing), { recursive: true })
  await writeFile(existing, customized)

  await installBundledSkills(profile)
  await library.load()
  assert.deepEqual(library.view().map(({ name, enabled }) => [name, enabled]), [
    ['find-skills', true], ['frontend-design', true], ['skill-creator', true],
  ])
  assert.equal(await readFile(existing, 'utf8'), customized)
  const found = library.view().find(({ name }) => name === 'find-skills')
  assert.match(found.logo, /^data:image\/png;base64,iVBORw0KGgo/)
  assert.match(found.descriptions.zh, /查找/)
  assert.equal(library.view().find(({ name }) => name === 'frontend-design').descriptions, undefined)
  await library.setEnabled('find-skills', false)
  assert.deepEqual(library.view().find(({ name }) => name === 'find-skills'), { ...found, enabled: false })
  await library.remove('skill-creator')
  await installBundledSkills(profile)
  await library.load()
  assert.deepEqual(library.view().map(({ name, enabled }) => [name, enabled]), [['find-skills', false], ['frontend-design', true]])
  assert.equal(await readFile(existing, 'utf8'), customized)
})

test('existing bundled skills receive metadata without re-enabling or reinstalling them', async (t) => {
  const profile = await mkdtemp(path.join(tmpdir(), 'aivory-bundled-metadata-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const agentDir = path.join(profile, 'agent')
  const library = new WorkSkills({ agentDir, parseFrontmatter })
  const bundledDirectory = new URL('../agent/bundled-skills/', import.meta.url)
  for (const name of ['find-skills', 'frontend-design']) {
    const folder = path.join(library.dir, name)
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(folder, 'SKILL.md'), await readFile(new URL(`${name}/SKILL.md`, bundledDirectory)))
  }
  await writeFile(path.join(agentDir, '.bundled-skills-v1'), '1\n')
  await library.setEnabled('find-skills', false)

  await installBundledSkills(profile)
  await library.load()
  const [findSkill, designSkill] = library.view()
  assert.deepEqual(library.view().map(({ name }) => name), ['find-skills', 'frontend-design'])
  assert.equal(findSkill.enabled, false)
  assert.ok(findSkill.logo && findSkill.descriptions.en)
  assert.ok(designSkill.logo && designSkill.descriptions.zh)
  assert.match(designSkill.description, /^Design or improve frontend/)
})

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

test('ModelScope downloads keep their origin and switch, and get a loadable name', async (t) => {
  const { library } = await fixture(t)
  await library.install({ source: 'text', document })
  const catalog = { source: 'modelscope', id: '@Work-Fisher/Storyboard_Pipeline', title: '分镜流水线', logo: 'https://resources.modelscope.cn/s.png' }
  const zip = new JSZip()
  const folder = zip.folder('skills-storyboard-master-0123abcd')
  folder.file('SKILL.md', '---\nname: >-\n  Storyboard Pipeline\ndescription: 把故事拆成分镜\n---\n\nRun scripts/board.py.\n')
  folder.file('scripts/board.py', 'print("board")')
  const archiveBytes = await zip.generateAsync({ type: 'nodebuffer', platform: 'UNIX', compression: 'DEFLATE' })
  await library.install({ source: 'archive', archive: archiveBytes, catalog })
  const installed = library.view().find((entry) => entry.catalog?.id === catalog.id)
  assert.equal(installed.name, 'storyboard-pipeline')
  assert.equal(installed.title, '分镜流水线')
  assert.deepEqual(installed.catalog, catalog)
  assert.equal(await readFile(path.join(library.dir, installed.name, 'scripts/board.py'), 'utf8'), 'print("board")')
  assert.match(await readFile(path.join(library.dir, installed.name, 'SKILL.md'), 'utf8'), /^---\nname: storyboard-pipeline\ndescription: 把故事拆成分镜\n---/)

  await library.setEnabled(installed.name, false)
  const reread = new WorkSkills({ agentDir: path.dirname(library.dir), parseFrontmatter })
  await reread.load()
  assert.deepEqual(reread.view().find((entry) => entry.name === installed.name), { ...installed, enabled: false })
  await assert.rejects(library.install({ source: 'archive', archive: archiveBytes, catalog }), { code: 'skill_exists' })
  // Without a valid origin an archive is not accepted, and account skills are gone.
  await assert.rejects(library.install({ source: 'archive', archive: archiveBytes, catalog: { ...catalog, source: 'aivory' } }), { code: 'invalid_skill' })
  await assert.rejects(library.install({ source: 'account', skill: { id: 'a1', name: 'x', instructions: 'y' }, files: [] }), { code: 'invalid_skill' })
  assert.equal(library.view().find((entry) => entry.name === 'weekly-report').catalog, undefined)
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
