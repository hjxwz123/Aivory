import assert from 'node:assert/strict'
import { test } from 'node:test'
import { askUserTool, formatAnswers, normalizeQuestions, UserQuestions } from '../agent/ask-user.mjs'
import { REQUEST_ENTRY, OUTCOME_ENTRY, workTime } from '../agent/session-tree.mjs'

test('a question waits for the user, checks the answer against its options and reports it to the agent', async () => {
  let changes = 0
  const questions = new UserQuestions(() => { changes++ })
  const tool = askUserTool(() => questions)
  const result = tool.execute('call-1', { questions: [
    { question: 'Which framework?', header: 'Framework', options: [{ label: 'React' }, { label: 'Vue', description: 'Smaller' }, { label: 'React' }] },
    { question: 'Extras?', multiSelect: true, options: [{ label: 'Tests' }, { label: 'Docs' }] },
    { question: '' },
  ] })
  await new Promise((resolve) => setImmediate(resolve))
  const [request] = questions.requests
  assert.equal(request.questions.length, 2)
  assert.deepEqual(request.questions[0].options.map(({ label }) => label), ['React', 'Vue'])
  assert.equal(questions.answer(request.id, [{ selected: ['Svelte'] }, { selected: ['Tests'] }]), 'invalid')
  assert.equal(questions.answer(request.id, [{ selected: ['React', 'Vue'] }, { selected: ['Tests'] }]), 'invalid')
  assert.equal(questions.answer(request.id, [{ selected: [] }, { selected: ['Tests'] }]), 'invalid')
  assert.equal(questions.answer(request.id, [{ selected: ['Vue'] }, { selected: ['Tests', 'Docs'], text: ' and a README ' }]), 'ok')
  const { content, details } = await result
  assert.equal(content[0].text, 'The user answered:\n1. Which framework?\n   → Vue\n2. Extras?\n   → Tests; Docs; and a README')
  assert.deepEqual(details.answers[1], { selected: ['Tests', 'Docs'], text: 'and a README' })
  assert.deepEqual(questions.requests, [])
  assert.equal(questions.answer(request.id, null), 'expired')
  assert.ok(changes >= 2)
})

test('stopping the run or dismissing the question lets the agent continue on its own', async () => {
  const questions = new UserQuestions(() => {})
  const controller = new AbortController()
  const aborted = questions.ask(normalizeQuestions({ questions: [{ question: 'Deploy now?' }] }), controller.signal)
  controller.abort()
  assert.equal(await aborted, null)
  const dismissed = questions.ask(normalizeQuestions({ questions: [{ question: 'Deploy now?' }] }))
  questions.answer(questions.requests[0].id, null)
  assert.equal(await dismissed, null)
  const stopped = questions.ask(normalizeQuestions({ questions: [{ question: 'Deploy now?' }] }))
  questions.stop()
  assert.equal(await stopped, null)
  assert.match(formatAnswers([], null), /dismissed/)
  await assert.rejects(askUserTool(() => questions).execute('c', { questions: [] }), /at least one question/)
})

test('work time adds up each request until its last message and leaves the open run to the live timer', () => {
  const at = (seconds) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString()
  const entries = [
    { type: 'custom', customType: REQUEST_ENTRY, timestamp: at(0) },
    { type: 'message', timestamp: at(1) },
    { type: 'message', timestamp: at(30) },
    { type: 'custom', customType: 'aivory.toolPermission', timestamp: at(500) },
    { type: 'custom', customType: REQUEST_ENTRY, timestamp: at(600) },
    { type: 'custom', customType: OUTCOME_ENTRY, timestamp: at(610) },
    { type: 'custom', customType: REQUEST_ENTRY, timestamp: at(700) },
    { type: 'message', timestamp: at(720) },
  ]
  assert.equal(workTime(entries), 30_000 + 10_000 + 20_000)
  assert.equal(workTime(entries, { openLast: true }), 40_000)
  assert.equal(workTime([]), 0)
})
