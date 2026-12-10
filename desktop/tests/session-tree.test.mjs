import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { interruptedTurn, lastRequestText, OUTCOME_ENTRY, persistSessionNow, REQUEST_ENTRY, unfinishedTurn } from '../agent/session-tree.mjs'
import { projectSessionInfo } from '../agent/projection.mjs'

const request = (id, text) => ({ type: 'custom', id, customType: REQUEST_ENTRY, data: { text, images: [] } })
const message = (id, role, stopReason) => ({ type: 'message', id, message: { role, content: [], ...(stopReason ? { stopReason } : {}) } })
const outcome = (id, userId) => ({ type: 'custom', id, customType: OUTCOME_ENTRY, data: { userId, status: 'aborted' } })

test('a new session file is written as soon as asked, once, and later entries append as usual', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aivory-persist-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const header = { type: 'session', id: 's1', cwd: '/w' }
  const manager = { flushed: false, persist: true, sessionFile: path.join(dir, 'nested', 's1.jsonl'), fileEntries: [header, request('r1', 'Hello')] }
  assert.equal(persistSessionNow(manager), true)
  assert.equal(manager.flushed, true)
  assert.deepEqual(readFileSync(manager.sessionFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line)), [header, request('r1', 'Hello')])
  assert.equal(persistSessionNow(manager), false, 'an already written file is left to Pi')
  assert.equal(persistSessionNow({ ...manager, flushed: false, persist: false }), false, 'in-memory sessions stay in memory')
  assert.equal(persistSessionNow(null), false)
})

test('the last request names a task whose first turn has not started', () => {
  assert.equal(lastRequestText([request('r1', 'First'), message('u1', 'user'), request('r2', 'Second')]), 'Second')
  assert.equal(lastRequestText([message('u1', 'user')]), '')
})

test('a turn without a reply or outcome is unfinished; replies, outcomes and older turns are not', () => {
  // Pi had not written the user message yet.
  assert.deepEqual(unfinishedTurn([request('r1', 'Hi')]), { request: { text: 'Hi', images: [] }, userId: null })
  // The user message was written, the reply never came.
  assert.deepEqual(unfinishedTurn([request('r1', 'Hi'), message('u1', 'user')]), { request: { text: 'Hi', images: [] }, userId: 'u1' })
  assert.equal(unfinishedTurn([request('r1', 'Hi'), message('u1', 'user'), message('a1', 'assistant', 'stop')]), null)
  assert.equal(unfinishedTurn([request('r1', 'Hi'), message('u1', 'user'), outcome('o1', 'u1')]), null)
  assert.equal(unfinishedTurn([message('u0', 'user'), message('a0', 'assistant', 'stop')]), null)
  assert.equal(unfinishedTurn([]), null)
})

test('closing during a continuation keeps the original user and any saved tool rounds', () => {
  const branch = [request('r1', 'Hi'), message('u1', 'user'), message('a1', 'assistant', 'toolUse'), message('t1', 'toolResult')]
  assert.equal(unfinishedTurn(branch).userId, 'u1')
  branch.push(outcome('o1', 'u1'), { ...request('r2', ''), data: { resumeUserId: 'u1' } })
  assert.deepEqual(unfinishedTurn(branch), { request: { resumeUserId: 'u1' }, userId: 'u1' })
  branch.push(message('a2', 'assistant', 'toolUse'), message('t2', 'toolResult'), outcome('o2', 'u1'))
  assert.equal(unfinishedTurn(branch), null)
  assert.equal(interruptedTurn(branch).resumable, true)
  branch.push({ ...request('r3', ''), data: { resumeUserId: 'u1' } }, message('a3', 'assistant', 'stop'))
  assert.equal(unfinishedTurn(branch), null)
  assert.equal(interruptedTurn(branch), null)
})

test('the session list names a task with no messages yet after its request, never Pi\'s placeholder', () => {
  const info = { id: 's', path: '/s.jsonl', cwd: '/w', created: new Date(0), modified: new Date(0), messageCount: 0, firstMessage: '(no messages)' }
  assert.equal(projectSessionInfo(info, { request: 'Draft the launch email' }).title, 'Draft the launch email')
  assert.equal(projectSessionInfo(info, {}).title, '')
  assert.equal(projectSessionInfo({ ...info, messageCount: 2, firstMessage: 'Real first message' }, { request: 'ignored' }).title, 'Real first message')
})
