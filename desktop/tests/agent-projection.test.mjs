import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LIMITS, contentBlocks, partialOutput, projectEntries, projectMessage, projectSessionInfo, projectTranscript, sessionTitle, toolSummary, truncate } from '../agent/projection.mjs'
import { OUTCOME_ENTRY, REQUEST_ENTRY } from '../agent/session-tree.mjs'

test('bookkeeping entries and system prompts are left out of the transcript', () => {
  const entries = [
    { type: 'model_change', id: 'a' },
    { type: 'thinking_level_change', id: 'b' },
    { type: 'message', id: 'c', timestamp: '2026-12-03T00:00:00.000Z', message: { role: 'system', content: 'secret prompt' } },
    { type: 'message', id: 'd', timestamp: '2026-12-03T00:00:01.000Z', message: { role: 'user', content: 'hi', timestamp: 1 } },
    { type: 'compaction', id: 'e', timestamp: '2026-12-03T00:00:02.000Z' },
    { type: 'custom', id: 'f', customType: 'x', data: {} },
    { type: 'custom_message', id: 'g', display: false, content: 'hidden' },
  ]
  const view = projectEntries(entries)
  assert.deepEqual(view.map((message) => [message.id, message.role]), [['d', 'user'], ['e', 'notice']])
  assert.equal(view[1].kind, 'compaction')
})

test('a legacy retry of an added instruction stays grouped and keeps its branch controls', () => {
  const custom = (id, parentId, customType) => ({ type: 'custom', id, parentId, customType })
  const message = (id, parentId, role) => ({ type: 'message', id, parentId, message: { role, content: [] } })
  const entries = [
    custom('r1', null, REQUEST_ENTRY), message('u1', 'r1', 'user'), message('a1', 'u1', 'assistant'),
    message('s1', 'a1', 'user'), custom('o1', 's1', OUTCOME_ENTRY),
    custom('retry', 'a1', REQUEST_ENTRY), message('s2', 'retry', 'user'), message('a2', 's2', 'assistant'),
    custom('r2', 'a2', REQUEST_ENTRY), message('u2', 'r2', 'user'),
  ]
  const branch = entries.filter(({ id }) => id !== 's1' && id !== 'o1')
  const view = projectTranscript({ getEntries: () => entries }, branch)
  assert.deepEqual(view.messages.filter(({ role }) => role === 'user').map(({ id, steering }) => [id, steering]),
    [['u1', undefined], ['s2', true], ['u2', undefined]])
  assert.deepEqual(view.branches, { s2: { siblings: ['s1', 's2'], index: 1 } })
})

test('assistant messages carry text, thinking, tool calls, usage and errors', () => {
  const message = projectMessage({
    role: 'assistant', provider: 'mock', model: 'm1', stopReason: 'error', errorMessage: 'rate limited',
    usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: 0.001 } },
    content: [
      { type: 'thinking', thinking: 'consider' },
      { type: 'thinking', thinking: '', redacted: true, thinkingSignature: 'opaque' },
      { type: 'text', text: 'Done.' },
      { type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'ls   -la\n src' } },
    ],
  }, 'id-1', 1_700_000_000_000)
  assert.equal(message.model, 'mock/m1')
  assert.equal(message.error, 'rate limited')
  assert.deepEqual(message.usage, { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: 0.001 })
  assert.deepEqual(message.blocks.map((block) => block.kind), ['thinking', 'thinking', 'text', 'toolCall'])
  assert.equal(message.blocks[1].redacted, true)
  assert.equal(message.blocks[3].summary, 'ls -la src')
  assert.equal(message.timestamp, new Date(1_700_000_000_000).toISOString())
})

test('large tool payloads are truncated and images never travel as data', () => {
  const huge = 'x'.repeat(LIMITS.toolOutput + 50)
  const result = projectMessage({ role: 'toolResult', toolCallId: 't1', toolName: 'read', isError: false, content: [
    { type: 'text', text: huge }, { type: 'image', data: 'AAAA'.repeat(1000), mimeType: 'image/png' },
  ] }, 'r1')
  assert.equal(result.role, 'tool')
  assert.ok(result.blocks[0].text.length < huge.length)
  assert.match(result.blocks[0].text, /50 more characters/)
  assert.deepEqual(result.blocks[1], { kind: 'image', text: '', mimeType: 'image/png' })
  const write = contentBlocks([{ type: 'toolCall', id: 'w', name: 'write', arguments: { path: 'a.txt', content: 'y'.repeat(10_000) } }], 'assistant')
  assert.ok(write[0].text.length <= LIMITS.toolArgs + 40)
  assert.equal(write[0].summary, 'a.txt')
})

test('historical assistant introductions show the work-mode identity without changing original messages', () => {
  const original = '我是运行在 pi 编码助手环境中的 AI 编程助手。'
  const message = { role: 'assistant', content: [{ type: 'text', text: original }] }
  const view = projectMessage(message, 'intro', 0)
  assert.equal(view.blocks[0].text, '我是运行在 Aivory 工作模式中的 AI 编程助手。')
  assert.equal(message.content[0].text, original)
  assert.equal(projectMessage({ ...message, role: 'user' }, 'user', 0).blocks[0].text, original)
  assert.equal(contentBlocks('Pi handles session compaction.', 'assistant')[0].text, 'Pi handles session compaction.')
})

test('titles, session rows and partial output', () => {
  assert.equal(sessionTitle('  Named  ', []), 'Named')
  assert.equal(sessionTitle('', [{ role: 'user', blocks: [{ kind: 'text', text: 'first\nline' }] }]), 'first line')
  assert.equal(sessionTitle(undefined, []), '')
  const row = projectSessionInfo({ id: 's', path: '/x/s.jsonl', cwd: '/w', created: new Date(0), modified: new Date(1000), messageCount: 3, firstMessage: 'hello' }, { open: true, running: false })
  assert.deepEqual(row, { id: 's', path: '/x/s.jsonl', cwd: '/w', title: 'hello', created: new Date(0).toISOString(), modified: new Date(1000).toISOString(), messageCount: 3, open: true, running: false })
  assert.equal(partialOutput({ content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] }), 'ab')
  assert.equal(partialOutput(null), '')
  assert.equal(toolSummary({ query: 'find me' }), 'find me')
  assert.equal(toolSummary(null), '')
  // subagent calls name their agents.
  assert.equal(toolSummary({ agent: 'scout', task: 'Find\n the auth code' }), 'scout · Find the auth code')
  assert.equal(toolSummary({ tasks: [{ agent: 'scout', task: 'a' }, { agent: 'reviewer', task: 'b' }] }), 'scout, reviewer')
  assert.equal(toolSummary({ chain: [{ agent: 'scout', task: 'a' }, { agent: 'planner', task: '{previous}' }] }), 'scout → planner')
  assert.equal(toolSummary({ tasks: ['not', 'agents'], query: 'q' }), 'q')
  assert.equal(truncate('abc', 5), 'abc')
})

test('edit tool results carry a bounded inline patch', () => {
  const patch = '@@ -1 +1 @@\n-old\n+' + 'a'.repeat(80_000)
  const message = { role: 'toolResult', toolName: 'edit', details: { patch }, content: [] }
  const projected = projectMessage(message, 'result', 0)
  assert.match(projected.patch, /^@@ -1 \+1 @@/)
  assert.ok(projected.patch.length < 66_000)
  assert.equal(projectMessage({ ...message, toolName: 'bash' }, 'other', 0).patch, undefined)
})
