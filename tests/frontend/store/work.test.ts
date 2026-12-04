import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkEvent, WorkSessionView } from '@/lib/desktop-agent'

const { calls, listeners, responses, notifications } = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; params: Record<string, unknown> }>,
  listeners: [] as Array<(event: WorkEvent) => void>,
  responses: new Map<string, Array<unknown>>(),
  notifications: { finished: [] as unknown[][], approvals: [] as unknown[][] },
}))

vi.mock('@/lib/work-notifications', () => ({
  notifyTaskFinished: (...args: unknown[]) => notifications.finished.push(args),
  notifyApprovals: (...args: unknown[]) => notifications.approvals.push(args),
  notifyQuestions: () => {},
}))

vi.mock('@/lib/desktop-agent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/desktop-agent')>()
  return {
    ...actual,
    agentCall: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params })
      const queue = responses.get(method)
      const next = queue?.length ? queue.shift() : { ok: true }
      if (next instanceof Error) throw next
      return next
    }),
    subscribeAgent: vi.fn((listener: (event: WorkEvent) => void) => {
      listeners.push(listener)
      return () => {}
    }),
  }
})

const { useWork, PENDING_ID } = await import('@/store/work')
const { AgentError } = await import('@/lib/desktop-agent')

function view(overrides: Partial<WorkSessionView> = {}): WorkSessionView {
  return {
    sessionId: 's1', name: 'Task', path: '/x', cwd: '/w', model: null, thinkingLevel: 'medium', thinkingLevels: ['off', 'medium'],
    running: false, contextUsage: null, messages: [], stream: { message: null, tools: [] }, readOnly: false, notice: null, ...overrides,
  }
}
const emit = (event: WorkEvent) => listeners.forEach((listener) => listener(event))

beforeEach(() => {
  calls.length = 0
  notifications.finished.length = 0
  notifications.approvals.length = 0
  responses.clear()
  useWork.setState({ views: {}, streams: {}, errors: {}, notices: {}, sessions: [], hostStopped: false, unread: {}, viewing: null })
  useWork.getState().init()
})

describe('work store', () => {
  it('marks tasks that finish off screen as unread until they are opened', async () => {
    useWork.getState().setViewing('s1')
    emit({ event: 'session.finished', data: { sessionId: 's1', runId: 'r1', status: 'done' } })
    emit({ event: 'session.finished', data: { sessionId: 's2', runId: 'r2', status: 'done' } })
    emit({ event: 'session.finished', data: { sessionId: 's3', runId: 'r3', status: 'aborted' } })
    emit({ event: 'session.finished', data: { sessionId: 's4', runId: 'r4', status: 'error' } })
    expect(useWork.getState().unread).toEqual({ s2: true, s4: true })
    useWork.getState().setViewing('s2')
    expect(useWork.getState().unread).toEqual({ s4: true })
    // Deleted tasks drop their mark when the list refreshes.
    responses.set('sessions.list', [[{ id: 's2', path: '', cwd: '/w', title: 't', created: '', modified: '', messageCount: 1, open: false, running: false }]])
    await useWork.getState().loadSessions()
    expect(useWork.getState().unread).toEqual({})
  })

  it('shows the sent message at once and replaces it with the appended one', async () => {
    responses.set('sessions.open', [view()])
    await useWork.getState().openSession('s1')
    await useWork.getState().prompt('s1', 'hello')
    let current = useWork.getState().views.s1
    expect(current.running).toBe(true)
    expect(current.messages.map((message) => message.id)).toEqual([PENDING_ID])

    emit({ event: 'session.append', data: { sessionId: 's1', message: { id: 'e1', role: 'user', timestamp: '', blocks: [{ kind: 'text', text: 'hello' }] } } })
    emit({ event: 'session.append', data: { sessionId: 's1', message: { id: 'e1', role: 'user', timestamp: '', blocks: [] } } })
    current = useWork.getState().views.s1
    expect(current.messages.map((message) => message.id)).toEqual(['e1'])
  })

  it('removes the pending message when sending fails', async () => {
    responses.set('sessions.open', [view()])
    await useWork.getState().openSession('s1')
    responses.set('session.prompt', [new AgentError('session_busy', 'busy')])
    await expect(useWork.getState().prompt('s1', 'again')).rejects.toMatchObject({ code: 'session_busy' })
    expect(useWork.getState().views.s1.messages).toEqual([])
    expect(useWork.getState().views.s1.running).toBe(false)
  })

  it('merges live state, streams and snapshots, and marks sessions stopped when the host exits', async () => {
    responses.set('sessions.open', [view()])
    await useWork.getState().openSession('s1')
    emit({ event: 'session.state', data: { sessionId: 's1', name: null, model: { provider: 'p', id: 'm', name: 'M', reasoning: false, contextWindow: 1 }, thinkingLevel: 'off', thinkingLevels: ['off'], running: true, contextUsage: null } })
    expect(useWork.getState().views.s1).toMatchObject({ name: 'Task', running: true, thinkingLevel: 'off' })
    emit({ event: 'session.stream', data: { sessionId: 's1', message: null, tools: [{ toolCallId: 't', toolName: 'bash', status: 'running', output: '', summary: 'ls' }] } })
    expect(useWork.getState().streams.s1.tools).toHaveLength(1)
    emit({ event: 'session.view', data: view({ name: 'Renamed', messages: [{ id: 'm1', role: 'user', timestamp: '', blocks: [] }] }) })
    expect(useWork.getState().views.s1.name).toBe('Renamed')
    expect(useWork.getState().streams.s1.tools).toEqual([])
    emit({ event: 'session.state', data: { sessionId: 's1', name: null, model: null, thinkingLevel: null, thinkingLevels: [], running: true, contextUsage: null } })
    emit({ event: 'host.exit', data: { code: 0 } })
    expect(useWork.getState().hostStopped).toBe(true)
    expect(useWork.getState().views.s1.running).toBe(false)
  })

  it('reopens a session once when the host was restarted', async () => {
    responses.set('session.abort', [new AgentError('session_not_open', 'gone'), { ok: true }])
    responses.set('sessions.open', [view()])
    await useWork.getState().abort('s1')
    expect(calls.map((call) => call.method)).toEqual(['session.abort', 'sessions.open', 'session.abort'])
  })

  it('removes retry notices on completion, a settled snapshot, or host exit', () => {
    const sessionId = 's1'
    const retry = () => emit({ event: 'session.notice', data: { sessionId, kind: 'retry', attempt: 1, maxAttempts: 3, message: 'overloaded' } })
    const finish = () => emit({ event: 'session.noticeCleared', data: { sessionId, kind: 'retry' } })
    retry()
    expect(useWork.getState().notices.s1?.kind).toBe('retry')
    finish()
    expect(useWork.getState().notices.s1).toBeNull()

    retry()
    emit({ event: 'session.view', data: view() })
    expect(useWork.getState().notices.s1).toBeNull()

    retry()
    emit({ event: 'session.notice', data: { sessionId, kind: 'compacting' } })
    finish()
    expect(useWork.getState().notices.s1?.kind).toBe('compacting')
    emit({ event: 'host.exit', data: { code: 0 } })
    expect(useWork.getState().notices).toEqual({})
  })

  it('starts a session in a folder and sends the first message', async () => {
    responses.set('sessions.create', [view({ sessionId: 'new' })])
    const id = await useWork.getState().startSession({ cwd: '/w', permission: 'ask', text: 'go', provider: 'p', modelId: 'm' })
    expect(id).toBe('new')
    expect(calls.map((call) => call.method)).toEqual(['sessions.create', 'session.prompt'])
    expect(calls[0].params).toEqual({ cwd: '/w', permission: 'ask', provider: 'p', modelId: 'm' })
  })

  it('starts a folderless session and mirrors pending tool decisions from the host', async () => {
    const approval = { id: 'one', toolName: 'write', details: 'a.txt', truncated: false }
    responses.set('sessions.create', [view({ scratch: true, permission: 'ask', approvals: [] })])
    await useWork.getState().startSession({ text: 'start', permission: 'ask' })
    expect(calls[0].params).toEqual({ permission: 'ask' })
    expect(useWork.getState().views.s1.scratch).toBe(true)

    emit({ event: 'session.state', data: view({ running: true, permission: 'ask', approvals: [approval] }) })
    expect(useWork.getState().views.s1.approvals).toEqual([approval])
    await useWork.getState().respondPermission('s1', 'one', { allow: false })
    expect(calls.at(-1)).toEqual({ method: 'session.respondPermission', params: { sessionId: 's1', id: 'one', allow: false } })
    await useWork.getState().respondPermission('s1', 'one', { allow: false, reason: '  edit b.txt instead ' })
    expect(calls.at(-1)?.params).toEqual({ sessionId: 's1', id: 'one', allow: false, reason: 'edit b.txt instead' })
    await useWork.getState().respondPermission('s1', 'one', { allow: true, scope: 'session', reason: 'ignored' })
    expect(calls.at(-1)?.params).toEqual({ sessionId: 's1', id: 'one', allow: true, scope: 'session' })
    emit({ event: 'host.exit', data: { code: 0 } })
    expect(useWork.getState().views.s1.approvals).toEqual([])
  })

  it('queues messages while running, restores them on stop, and mirrors the queue', async () => {
    responses.set('sessions.open', [view({ running: true })])
    await useWork.getState().openSession('s1')
    responses.set('session.steer', [{ accepted: true, queued: true }])
    await useWork.getState().steer('s1', 'also this')
    expect(calls.at(-1)).toEqual({ method: 'session.steer', params: { sessionId: 's1', text: 'also this', images: [] } })
    expect(useWork.getState().views.s1.messages).toEqual([])

    emit({ event: 'session.state', data: { ...view({ running: true }), queue: { steering: ['also this'], followUp: [] } } })
    expect(useWork.getState().views.s1.queue).toEqual({ steering: ['also this'], followUp: [] })
    emit({ event: 'session.state', data: view({ running: true }) })
    expect(useWork.getState().views.s1.queue).toEqual({ steering: ['also this'], followUp: [] })

    responses.set('session.abort', [{ ok: true, queue: { steering: ['also this'], followUp: [] } }])
    expect(await useWork.getState().abort('s1')).toEqual({ steering: ['also this'], followUp: [] })
    responses.set('session.abort', [{ ok: true }])
    expect(await useWork.getState().abort('s1')).toEqual({ steering: [], followUp: [] })

    // A steer that arrives after the turn ended starts a new one.
    emit({ event: 'session.view', data: view({ running: false }) })
    responses.set('session.steer', [{ accepted: true }])
    await useWork.getState().steer('s1', 'late')
    expect(useWork.getState().views.s1.running).toBe(true)
  })

  it('compacts, clears the queue, loads images and reveals folders through the host', async () => {
    responses.set('session.clearQueue', [{ steering: ['a'], followUp: ['b'] }])
    expect(await useWork.getState().clearQueue('s1')).toEqual({ steering: ['a'], followUp: ['b'] })
    await useWork.getState().compact('s1')
    responses.set('session.image', [{ mimeType: 'image/png', data: 'AAAA' }])
    expect(await useWork.getState().loadImage('s1', 'm1', 2)).toEqual({ mimeType: 'image/png', data: 'AAAA' })
    await useWork.getState().revealWorkspace('/w')
    expect(calls.map(({ method, params }) => [method, params])).toEqual([
      ['session.clearQueue', { sessionId: 's1' }],
      ['session.compact', { sessionId: 's1' }],
      ['session.image', { sessionId: 's1', messageId: 'm1', index: 2 }],
      ['workspaces.reveal', { path: '/w' }],
    ])
  })

  it('keeps sent image data on the optimistic message only', async () => {
    responses.set('sessions.open', [view()])
    await useWork.getState().openSession('s1')
    await useWork.getState().prompt('s1', 'see', [{ mimeType: 'image/png', data: 'AAAA' }])
    expect(useWork.getState().views.s1.messages[0].blocks[1]).toEqual({ kind: 'image', mimeType: 'image/png', data: 'AAAA', text: '' })
  })

  it('passes finished runs and approval requests to notifications', () => {
    const approval = { id: 'req-1', toolName: 'bash', details: 'ls', truncated: false }
    emit({ event: 'session.state', data: view({ running: true, approvals: [approval] }) })
    emit({ event: 'session.view', data: view({ approvals: [] }) })
    emit({ event: 'session.finished', data: { sessionId: 's1', runId: 'run-1', status: 'done' } })
    expect(notifications.approvals).toEqual([['s1', [approval]], ['s1', []]])
    expect(notifications.finished).toEqual([['s1', 'run-1', 'done']])
  })

  it('keeps questions and work time from live state, answers through the host, and clears the run on host exit', async () => {
    emit({ event: 'session.view', data: view({ workMs: 5_000, runStartedAt: null }) })
    const question = { id: 'q1', questions: [{ question: 'Which?', header: '', multiSelect: false, options: [{ label: 'A', description: '' }] }] }
    emit({ event: 'session.state', data: { sessionId: 's1', name: null, model: null, thinkingLevel: null, thinkingLevels: [], running: true, contextUsage: null, questions: [question], runStartedAt: 1_000 } })
    expect(useWork.getState().views.s1.questions).toEqual([question])
    expect(useWork.getState().views.s1.workMs).toBe(5_000)
    expect(useWork.getState().views.s1.runStartedAt).toBe(1_000)
    await useWork.getState().answerQuestion('s1', 'q1', [{ selected: ['A'] }])
    expect(calls.at(-1)).toEqual({ method: 'session.answer', params: { sessionId: 's1', id: 'q1', answers: [{ selected: ['A'] }] } })
    emit({ event: 'session.state', data: { sessionId: 's1', name: null, model: null, thinkingLevel: null, thinkingLevels: [], running: false, contextUsage: null, questions: [], runStartedAt: null, workMs: 9_000 } })
    expect(useWork.getState().views.s1.runStartedAt).toBeNull()
    expect(useWork.getState().views.s1.workMs).toBe(9_000)
    emit({ event: 'session.state', data: { sessionId: 's1', name: null, model: null, thinkingLevel: null, thinkingLevels: [], running: true, contextUsage: null, questions: [question], runStartedAt: 2_000 } })
    emit({ event: 'host.exit', data: { code: 0 } })
    expect(useWork.getState().views.s1.questions).toEqual([])
    expect(useWork.getState().views.s1.runStartedAt).toBeNull()
  })
})
