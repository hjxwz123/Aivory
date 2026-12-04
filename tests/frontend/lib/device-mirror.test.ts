import { describe, expect, it } from 'vitest'
import type { WorkMessage, WorkSessionRow, WorkSessionView } from '@/lib/desktop-agent'
import { mirrorLive, mirrorView, rowMeta, viewMeta } from '@/lib/device-mirror'

function view(messages: WorkMessage[], overrides: Partial<WorkSessionView> = {}): WorkSessionView {
  return {
    sessionId: 's1', name: 'Task', path: '/agent/sessions/s1.jsonl', cwd: '/Users/me/app', model: { provider: 'p', id: 'm', name: 'Model', reasoning: false, contextWindow: 1000 },
    thinkingLevel: 'medium', thinkingLevels: ['off', 'medium'], running: false, contextUsage: null, messages,
    stream: { message: null, tools: [] }, readOnly: false, notice: null, ...overrides,
  }
}
const user = (id: string, text: string): WorkMessage => ({ id, role: 'user', timestamp: '2026-01-01T00:00:00Z', blocks: [{ kind: 'text', text }] })
const tool = (id: string, text: string): WorkMessage => ({ id, role: 'tool', timestamp: '2026-01-01T00:00:00Z', toolCallId: 'c', blocks: [{ kind: 'text', text }] })

describe('device mirror', () => {
  it('drops image bytes, the optimistic message and the session file path', () => {
    const mirrored = mirrorView(view([
      { ...user('u1', 'look'), blocks: [{ kind: 'text', text: 'look' }, { kind: 'image', text: '', mimeType: 'image/png', data: 'AAAA' }] },
      user('pending-user', 'sending'),
    ]))
    expect(mirrored.messages).toHaveLength(1)
    expect(mirrored.messages[0].blocks[1]).toEqual({ kind: 'image', text: '', mimeType: 'image/png' })
    expect(JSON.stringify(mirrored)).not.toContain('/agent/sessions')
    expect(mirrored.model).toEqual({ provider: 'p', id: 'm', name: 'Model' })
  })

  it('clips long tool output and keeps the newest turns when the transcript is too large', () => {
    const big = 'x'.repeat(10_000)
    const clipped = mirrorView(view([user('u1', 'hi'), tool('t1', big)]))
    expect(clipped.messages[1].blocks[0].text.length).toBeLessThan(4_200)
    expect(clipped.messages[1].blocks[0].text).toContain('more characters on the device')

    const turns = Array.from({ length: 40 }, (_, index) => [user(`u${index}`, `question ${index} ${'q'.repeat(1_000)}`), tool(`t${index}`, 'y'.repeat(3_000))]).flat()
    const trimmed = mirrorView(view(turns), 30_000)
    expect(trimmed.truncatedBefore).toBeGreaterThan(0)
    expect(trimmed.messages[0].role).toBe('user')
    expect(trimmed.messages.at(-1)?.id).toBe('t39')
    expect(new TextEncoder().encode(JSON.stringify(trimmed)).length).toBeLessThanOrEqual(30_000)
  })

  it('keeps the live payload small: recent tools, output tails and approval names only', () => {
    const live = mirrorLive({
      running: true,
      stream: { message: { id: 'a', role: 'assistant', timestamp: '', blocks: [{ kind: 'text', text: 'z'.repeat(80_000) }] },
        tools: Array.from({ length: 30 }, (_, index) => ({ toolCallId: `c${index}`, toolName: 'bash', status: 'running' as const, output: 'o'.repeat(5_000), summary: '' })) },
      approvals: [{ id: 'p1', toolName: 'bash', details: 'rm -rf secret', truncated: false }],
    }, 20_000)
    expect(new TextEncoder().encode(JSON.stringify(live)).length).toBeLessThanOrEqual(20_000)
    expect(live.approvals).toEqual([{ id: 'p1', toolName: 'bash' }])
    expect(live.stream.tools.at(-1)?.toolCallId).toBe('c29')
  })

  it('labels folders by name only and leaves scratch tasks unlabeled', () => {
    const row: WorkSessionRow = { id: 's', path: '/p', cwd: '/Users/me/projects/site', title: 'T', created: '', modified: '2026-02-01T00:00:00Z', messageCount: 3, open: false, running: false }
    expect(rowMeta(row)).toEqual({ id: 's', title: 'T', workspace: 'site', scratch: false, running: false, message_count: 3, modified_at: Date.parse('2026-02-01T00:00:00Z') })
    expect(viewMeta(view([user('u', 'x'), user('pending-user', 'y')], { scratch: true }), 5).workspace).toBe('')
    expect(viewMeta(view([user('u', 'x'), user('pending-user', 'y')]), 5).message_count).toBe(1)
  })

  it('mirrors the questions the agent waits on, trimmed, without their options', () => {
    const live = mirrorLive({ running: true, questions: [{ id: 'q1', questions: [{ question: 'x'.repeat(400), header: '', multiSelect: false, options: [{ label: 'Secret option', description: '' }] }] }] })
    expect(live.questions).toHaveLength(1)
    expect(live.questions![0].startsWith('x'.repeat(300))).toBe(true)
    expect(live.questions![0].length).toBeLessThan(400)
    expect(JSON.stringify(live)).not.toContain('Secret option')
  })
})
