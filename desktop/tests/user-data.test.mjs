import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import userData from '../user-data.cjs'

test('migrates the desktop profile and relocates only app-owned workspace references', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'aivory-profile-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const old = path.join(root, 'old')
  const target = path.join(root, '.aivory')
  const task = path.join(old, 'agent', 'workspaces', 'task-example')
  const sessions = path.join(old, 'agent', 'sessions')
  await mkdir(task, { recursive: true })
  await mkdir(sessions)
  await writeFile(path.join(task, 'output.txt'), 'output')
  await writeFile(path.join(old, 'server.json'), '{"baseUrl":"https://example.test/"}')
  const body = JSON.stringify({ id: 'entry', type: 'message', message: { role: 'user', content: 'hello' } })
  for (const [name, cwd] of [['app', task], ['external', root]]) {
    const header = JSON.stringify({ type: 'session', cwd })
    await writeFile(path.join(sessions, name + '.jsonl'), header + '\n' + body + '\n')
  }
  await userData.migrateUserData(old, target)
  const nextTask = path.join(target, 'agent', 'workspaces', 'task-example')
  assert.equal(await readFile(path.join(nextTask, 'output.txt'), 'utf8'), 'output')
  assert.match(await readFile(path.join(target, 'server.json'), 'utf8'), /example.test/)
  const [header, entry] = (await readFile(path.join(target, 'agent', 'sessions', 'app.jsonl'), 'utf8')).split('\n')
  assert.equal(JSON.parse(header).cwd, nextTask)
  assert.equal(entry, body)
  const [external] = (await readFile(path.join(target, 'agent', 'sessions', 'external.jsonl'), 'utf8')).split('\n')
  assert.equal(JSON.parse(external).cwd, root)
  await writeFile(path.join(target, 'server.json'), 'current')
  await userData.migrateUserData(old, target)
  assert.equal(await readFile(path.join(target, 'server.json'), 'utf8'), 'current')

  const fixedProfile = path.join(root, 'fixed-profile')
  await userData.migrateUserData(old, fixedProfile, { migrateServer: false })
  await assert.rejects(readFile(path.join(fixedProfile, 'server.json')), { code: 'ENOENT' })
  assert.equal(await readFile(path.join(fixedProfile, 'agent', 'workspaces', 'task-example', 'output.txt'), 'utf8'), 'output')
})
