import { describe, expect, it } from 'vitest'
import { buildTurns, isConnectionError, matchCommands, modelKey, splitTurn } from '@/components/work/work-model'
import type { WorkMessage } from '@/lib/desktop-agent'

const user = (id: string, text: string): WorkMessage => ({ id, role: 'user', timestamp: '', blocks: [{ kind: 'text', text }] })
const assistant = (id: string, blocks: WorkMessage['blocks']): WorkMessage => ({ id, role: 'assistant', timestamp: '', blocks })
const tool = (id: string, toolCallId: string, text: string): WorkMessage => ({ id, role: 'tool', timestamp: '', toolCallId, blocks: [{ kind: 'text', text }] })

describe('work transcript model', () => {
  const messages: WorkMessage[] = [
    user('u1', 'fix the bug'),
    assistant('a1', [{ kind: 'thinking', text: 'look first' }, { kind: 'text', text: 'Reading.' }, { kind: 'toolCall', text: '{}', toolCallId: 't1', toolName: 'read', summary: 'a.ts' }]),
    tool('r1', 't1', 'contents'),
    assistant('a2', [{ kind: 'text', text: 'Fixed it.' }]),
    { id: 'n1', role: 'notice', timestamp: '', kind: 'compaction', blocks: [] },
    user('u2', 'thanks'),
  ]

  it('groups messages into turns with tool results keyed by call id', () => {
    const turns = buildTurns(messages)
    expect(turns.map((turn) => turn.key)).toEqual(['u1', 'u2'])
    expect(turns[0].assistants.map((message) => message.id)).toEqual(['a1', 'a2'])
    expect(turns[0].results.t1.id).toBe('r1')
    expect(turns[0].notices).toHaveLength(1)
  })

  it('puts thinking, narration and tool calls in the process and the final reply in the answer', () => {
    const { steps, answer } = splitTurn(buildTurns(messages)[0], null)
    expect(steps.map((step) => step.type)).toEqual(['thinking', 'text', 'tool'])
    expect(answer?.id).toBe('a2')
  })

  it('treats a live message that still calls tools as process, not answer', () => {
    const turn = buildTurns([user('u', 'go')])[0]
    const calling = assistant('live', [{ kind: 'text', text: 'checking' }, { kind: 'toolCall', text: '{}', toolCallId: 'x', toolName: 'bash' }])
    expect(splitTurn(turn, calling).answer).toBeNull()
    const replying = assistant('live', [{ kind: 'text', text: 'done' }])
    expect(splitTurn(turn, replying).answer).toBe(replying)
  })

  it('keys models by provider and id', () => {
    expect(modelKey({ provider: 'p', id: 'm' })).toBe('p/m')
    expect(modelKey(null)).toBe('')
  })

  it('gives an extension command its own turn, with the messages it adds', () => {
    const message = (id: string, role: WorkMessage['role'], extra: Partial<WorkMessage> = {}): WorkMessage => ({ id, role, timestamp: '', blocks: [{ kind: 'text', text: id }], ...extra })
    const turns = buildTurns([
      message('u1', 'user'), message('a1', 'assistant'),
      message('c1', 'notice', { kind: 'command' }), message('m1', 'notice', { kind: 'custom', source: 'greeter' }),
      message('u2', 'user'),
    ])
    expect(turns.map((turn) => [turn.key, turn.user?.id ?? null, turn.command?.id ?? null, turn.notices.map(({ id }) => id)])).toEqual([
      ['u1', 'u1', null, []], ['c1', null, 'c1', ['m1']], ['u2', 'u2', null, []],
    ])
  })

  it('matches commands by name, those starting with the text first', () => {
    const commands = ['scout-and-plan', 'plan', 'implement'].map((name) => ({ name, description: '', kind: 'prompt' as const }))
    expect(matchCommands(commands, 'PL').map(({ name }) => name)).toEqual(['plan', 'scout-and-plan', 'implement'])
    expect(matchCommands(commands, '')).toHaveLength(3)
    expect(matchCommands(commands, 'zzz')).toEqual([])
  })
})

describe('isConnectionError', () => {
  it('recognizes failures to reach the server from Node, the SDKs and Chromium', () => {
    for (const error of [
      'Request timed out.: Connect Timeout Error (attempted addresses: 104.21.41.163:443, timeout: 10000ms) (UND_ERR_CONNECT_TIMEOUT)',
      'Connection error.',
      'fetch failed',
      'connect ECONNREFUSED 127.0.0.1:8080',
      'getaddrinfo ENOTFOUND api.example.com',
      'net::ERR_PROXY_CONNECTION_FAILED',
    ]) expect(isConnectionError(error), error).toBe(true)
  })
  it('leaves what the model or a tool reported as it is', () => {
    for (const error of ['provider unavailable', '400 Invalid request: model not found', 'Rate limit exceeded', '', null, undefined]) {
      expect(isConnectionError(error), String(error)).toBe(false)
    }
  })
})
