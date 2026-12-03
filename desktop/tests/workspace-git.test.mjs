import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git, gitStatus, gitControl, gitDiff, gitWrite, gitHistory, gitCommit, gitCommitDiff } from '../agent/workspace-git.mjs'
import { fileStatus, readFile } from '../agent/workspace-files.mjs'

test('Git changes, versioned writes, scoped status and commit history work in a real repository', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'aivory-git-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const run = (...args) => git(cwd, args, { write: true })
  await run('init', '-b', 'main')
  await run('config', 'user.name', 'Alloxyme')
  await run('config', 'user.email', '149080948+hjxwz123@users.noreply.github.com')
  await run('config', 'commit.gpgsign', 'false')
  await mkdir(join(cwd, 'sub'))
  await writeFile(join(cwd, 'sub/a.txt'), 'first\n')
  await run('add', '.')
  await run('commit', '-m', 'initial')
  await writeFile(join(cwd, 'sub/a.txt'), 'second\n')
  await writeFile(join(cwd, 'untracked file.txt'), 'new file\n')
  assert.deepEqual((await fileStatus(join(cwd, 'sub'))).entries, [{ path: 'a.txt', state: 'modified' }])
  assert.ok((await gitStatus(cwd)).entries.some(({ path, untracked }) => path === 'untracked file.txt' && untracked))
  assert.match((await gitDiff(cwd, 'sub/a.txt', 'unstaged')).patch, /-first\n\+second/)
  assert.match((await gitDiff(cwd, 'untracked file.txt', 'untracked', { readText: (path) => readFile(cwd, path) })).patch, /\+new file/)
  const control = await gitControl(cwd)
  const write = async (input) => gitWrite(cwd, { ...input, expected: (await gitControl(cwd)).version })
  await write({ action: 'stage', path: 'sub/a.txt' })
  await assert.rejects(gitWrite(cwd, { action: 'stage', path: 'untracked file.txt', expected: control.version }), { code: 'state_changed' })
  await write({ action: 'unstage', path: 'sub/a.txt' })
  assert.equal((await gitControl(cwd)).staged, 0)
  await write({ action: 'stage', path: 'sub/a.txt' })
  const { head } = await write({ action: 'commit', message: 'change note' })
  await write({ action: 'create-branch', branch: 'notes' })
  assert.ok((await gitControl(cwd)).branches.some(({ name }) => name === 'notes'))
  const history = await gitHistory(cwd, { limit: 1 })
  assert.equal(history.commits[0].hash, head)
  assert.equal((await gitHistory(cwd, { cursor: history.nextCursor })).commits[0].subject, 'initial')
  assert.deepEqual((await gitCommit(cwd, head)).files, [{ path: 'sub/a.txt', status: 'M', additions: 1, deletions: 1 }])
  assert.match((await gitCommitDiff(cwd, head, 'sub/a.txt')).patch, /-first\n\+second/)
})
