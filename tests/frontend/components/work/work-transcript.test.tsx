// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkSessionView } from '@/lib/desktop-agent'

vi.mock('@/store/workspaces', () => ({ useWorkspaces: { getState: () => ({ activeId: null, lockedWorkspaceId: null }) } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/chat/markdown', () => ({
  Markdown: ({ content }: { content: string }) => createElement('div', { 'data-markdown': '' }, content),
}))

const { WorkTranscript } = await import('@/components/work/work-transcript')
const { agentBridge, workModeAvailable } = await import('@/lib/desktop-agent')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  delete (window as { aivoryDesktop?: unknown }).aivoryDesktop
})

const base: WorkSessionView = {
  sessionId: 's', name: 'n', path: '', cwd: '/w', model: null, thinkingLevel: null, thinkingLevels: [], running: false,
  contextUsage: null, readOnly: false, notice: null, stream: { message: null, tools: [] },
  messages: [
    { id: 'u', role: 'user', timestamp: '', blocks: [{ kind: 'text', text: 'what is in a.txt?' }] },
    { id: 'a1', role: 'assistant', timestamp: '', blocks: [{ kind: 'toolCall', text: '{"path":"a.txt"}', toolCallId: 't1', toolName: 'read', summary: 'a.txt' }] },
    { id: 'r', role: 'tool', timestamp: '', toolCallId: 't1', toolName: 'read', blocks: [{ kind: 'text', text: 'hello' }] },
    { id: 'a2', role: 'assistant', timestamp: '', blocks: [{ kind: 'text', text: 'It says hello.' }], usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: 0 }, model: 'p/m' },
  ],
}

describe('work transcript', () => {
  it('shows the user message, a collapsed process with the tool, and the answer', async () => {
    await act(async () => root.render(createElement(WorkTranscript, { view: base, stream: base.stream })))
    expect(container.textContent).toContain('what is in a.txt?')
    expect(container.querySelector('[data-markdown]')?.textContent).toBe('It says hello.')
    expect(container.querySelector('[data-work-tool]')?.closest('[inert]')).not.toBeNull()
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
    await act(async () => toggle.click())
    const row = container.querySelector('[data-work-tool="read"]')!
    expect(row.getAttribute('data-state')).toBe('done')
    expect(row.textContent).toContain('a.txt')
    expect(row.closest('[inert]')).toBeNull()
    const details = row.querySelector('button')!
    await act(async () => details.click())
    expect(details.getAttribute('aria-expanded')).toBe('true')
    expect(Array.from(row.querySelectorAll('dt'), (label) => label.textContent)).toEqual(['session.tool.input', 'session.tool.output'])
    expect(Array.from(row.querySelectorAll('dd pre'), (body) => body.textContent?.trim())).toEqual(['{\n  "path": "a.txt"\n}', 'hello'])
  })

  it('keeps the process open and marks a running tool while the agent works', async () => {
    const running: WorkSessionView = { ...base, running: true, messages: base.messages.slice(0, 2) }
    const stream = { message: null, tools: [{ toolCallId: 't1', toolName: 'read', status: 'running' as const, output: '', summary: 'a.txt' }] }
    await act(async () => root.render(createElement(WorkTranscript, { view: running, stream })))
    expect(container.querySelector('[data-work-tool="read"]')?.getAttribute('data-state')).toBe('running')
  })
  it('offers sibling navigation and replay without removing the failed response', async () => {
    const view: WorkSessionView = {
      ...base,
      branches: { u: { index: 0, siblings: ['u', 'sibling'] } },
      retry: { userId: 'u', status: 'error', error: 'provider unavailable' },
    }
    const onSwitchBranch = vi.fn()
    const onRetry = vi.fn()
    await act(async () => root.render(createElement(WorkTranscript, { view, stream: view.stream, onSwitchBranch, onRetry })))
    const next = container.querySelector<HTMLButtonElement>('[aria-label="chat:actions.nextBranch"]')
    expect(next).not.toBeNull()
    await act(async () => next?.click())
    expect(onSwitchBranch).toHaveBeenCalledWith('sibling')
    const retry = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'session.retryRequest')
    await act(async () => retry?.click())
    expect(onRetry).toHaveBeenCalledOnce()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('provider unavailable')
  })

})

describe('work mode gating', () => {
  it('is unavailable outside the desktop build even when a bridge object exists', () => {
    ;(window as { aivoryDesktop?: unknown }).aivoryDesktop = { agent: { call: vi.fn(), subscribe: vi.fn() } }
    expect(__AIVORY_DESKTOP_AGENT__).toBe(false)
    expect(agentBridge()).toBeNull()
    expect(workModeAvailable()).toBe(false)
  })
})
