// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/i18n', () => ({ default: { t: (key: string) => key } }))
vi.mock('@/store/auth', async () => {
  const { create } = await import('zustand')
  return { useAuth: create(() => ({ user: { id: 'user-a' } as { id: string } | null })) }
})

import { useAuth } from '@/store/auth'
import { useReplyNotificationPreferences } from '@/store/reply-notification-preferences'
import { listenForWorkNotificationClicks, notifyApprovals, notifyQuestions, notifyTaskFinished } from '@/lib/work-notifications'

const show = vi.fn(async (_payload: { kind: string; eventId: string }) => true)
const approval = (id: string) => ({ id, toolName: 'bash', details: 'rm -rf build', truncated: false })

beforeEach(() => {
  show.mockClear()
  // Newer Node builds leave jsdom's localStorage undefined without a backing file.
  if (typeof localStorage === 'undefined' || typeof localStorage.clear !== 'function') {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value) },
      removeItem: (key: string) => { store.delete(key) }, clear: () => store.clear(),
    })
  }
  localStorage.clear()
  useAuth.setState({ user: { id: 'user-a' } as never })
  useReplyNotificationPreferences.setState({ accounts: { 'user-a': true } })
  ;(window as { aivoryDesktop?: unknown }).aivoryDesktop = { showWorkNotification: show }
})
afterEach(() => { delete (window as { aivoryDesktop?: unknown }).aivoryDesktop })

describe('work notifications', () => {
  it('reports finished and failed tasks without their content, but not stopped ones', () => {
    notifyTaskFinished('s1', 'run-1', 'done')
    notifyTaskFinished('s1', 'run-2', 'error')
    notifyTaskFinished('s1', 'run-3', 'aborted')
    expect(show.mock.calls).toEqual([
      [{ sessionId: 's1', kind: 'done', eventId: 'run-1', title: 'work:notifications.done.title', body: 'work:notifications.done.body' }],
      [{ sessionId: 's1', kind: 'failed', eventId: 'run-2', title: 'work:notifications.failed.title', body: 'work:notifications.failed.body' }],
    ])
  })

  it('announces each approval request once', () => {
    notifyApprovals('s1', [approval('a1')])
    notifyApprovals('s1', [approval('a1'), approval('a2')])
    notifyApprovals('s1', undefined)
    expect(show.mock.calls.map(([payload]) => [payload.kind, payload.eventId])).toEqual([['approval', 'a1'], ['approval', 'a2']])
    expect(JSON.stringify(show.mock.calls)).not.toContain('rm -rf')
  })

  it('follows the reply notification setting and needs a signed-in account and a desktop shell', () => {
    useReplyNotificationPreferences.setState({ accounts: { 'user-a': false } })
    notifyTaskFinished('s1', 'off', 'done')
    useReplyNotificationPreferences.setState({ accounts: { 'user-a': true } })
    useAuth.setState({ user: null })
    notifyTaskFinished('s1', 'signed-out', 'done')
    useAuth.setState({ user: { id: 'user-a' } as never })
    delete (window as { aivoryDesktop?: unknown }).aivoryDesktop
    notifyTaskFinished('s1', 'web', 'done')
    expect(show).not.toHaveBeenCalled()
  })

  it('opens the clicked task with the latest navigate function', () => {
    const first = vi.fn()
    const second = vi.fn()
    listenForWorkNotificationClicks(first)
    listenForWorkNotificationClicks(second)
    window.dispatchEvent(new CustomEvent('aivory:desktop-work-notification', { detail: { sessionId: 's9' } }))
    window.dispatchEvent(new CustomEvent('aivory:desktop-work-notification', { detail: { sessionId: 42 } }))
    expect(first).not.toHaveBeenCalled()
    expect(second.mock.calls).toEqual([['s9']])
  })

  it('announces each question the agent asks once', () => {
    notifyQuestions('task-q', [{ id: 'question-1', questions: [{ question: 'Secret plan?', header: '', multiSelect: false, options: [] }] }])
    notifyQuestions('task-q', [{ id: 'question-1', questions: [] }])
    expect(show).toHaveBeenCalledTimes(1)
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'task-q', kind: 'question', eventId: 'question-1' }))
    expect(JSON.stringify(show.mock.calls)).not.toContain('Secret plan')
  })
})
