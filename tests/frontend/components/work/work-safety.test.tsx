// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorkMessage, WorkQuestion } from '@/lib/desktop-agent'

vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values?.count !== undefined ? `${key}:${values.count}` : key }),
}))
vi.mock('@/components/chat/markdown', () => ({ Markdown: ({ content }: { content: string }) => content }))

const { WorkPlanCard, WorkPlanReview, WorkTodoPanel } = await import('@/components/work/work-plan')
const { WorkRestoreNotice, WorkRewindDialog } = await import('@/components/work/work-checkpoint')
const { WorkApprovalRequest } = await import('@/components/work/work-permission')
const { visibleTodo } = await import('@/components/work/work-model')

// Dialog bodies fade in with the Web Animations API, which jsdom lacks.
if (typeof Element.prototype.animate !== 'function') {
  Element.prototype.animate = function animate() {
    return { cancel() {}, finish() {}, play() {}, pause() {}, onfinish: null, oncancel: null, finished: Promise.resolve(), addEventListener() {}, removeEventListener() {} } as unknown as Animation
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const render = (element: React.ReactElement) => act(async () => root.render(createElement(TooltipProvider, null, element)))
const click = (node: Element | null) => act(async () => { (node as HTMLElement).click() })
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
async function typeInto(node: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const message = (patch: Partial<WorkMessage>): WorkMessage => ({ id: Math.random().toString(36).slice(2), role: 'tool', timestamp: '', blocks: [], ...patch })

describe('todo list', () => {
  it('shows the latest list while work is left, or while the turn that finished it runs', () => {
    const open = { items: [{ text: 'Read', status: 'done' as const }, { text: 'Write', status: 'in_progress' as const }] }
    const done = { items: [{ text: 'Read', status: 'done' as const }] }
    expect(visibleTodo([message({ role: 'user' }), message({ todo: open })], false)).toBe(open)
    expect(visibleTodo([message({ role: 'user' }), message({ todo: done })], true)).toBe(done)
    expect(visibleTodo([message({ role: 'user' }), message({ todo: done })], false)).toBeNull()
    // A finished list from an earlier turn does not come back; an unfinished one stays.
    expect(visibleTodo([message({ todo: done }), message({ role: 'user' })], true)).toBeNull()
    expect(visibleTodo([message({ todo: open }), message({ role: 'user' })], true)).toBe(open)
    expect(visibleTodo([message({ todo: open }), message({ todo: { items: [] } })], true)).toBeNull()
    expect(visibleTodo([message({ todo: open, isError: true })], true)).toBeNull()
  })

  it('lists the items with progress and collapses to the current step', async () => {
    await render(createElement(WorkTodoPanel, { running: true, todo: { items: [
      { text: 'Read the code', status: 'done' }, { text: 'Fix the bug', status: 'in_progress' }, { text: 'Run tests', status: 'pending' },
    ] } }))
    const panel = container.querySelector('[data-work-todo]')!
    expect(panel.textContent).toContain('todo.progress')
    expect([...panel.querySelectorAll('[data-work-todo-item]')].map((node) => node.getAttribute('data-work-todo-item'))).toEqual(['done', 'in_progress', 'pending'])
    await click(panel.querySelector('button[aria-expanded="true"]'))
    expect(panel.querySelector('[data-work-todo-item]')).toBeNull()
    expect(panel.textContent).toContain('Fix the bug')
  })
})

describe('plan review', () => {
  const request: WorkQuestion = {
    id: 'plan-1', source: 'plan', plan: { summary: 'Rewrite the **parser**.', steps: ['Read parser.ts', 'Rewrite it', 'Run tests'] },
    questions: [{ kind: 'plan', question: 'Read parser.ts', header: '', multiSelect: false, allowText: true, maxText: 4000, options: [] }],
  }

  it('runs the plan asking before changes or with full access, sends changes, or closes it', async () => {
    const onAnswer = vi.fn(async () => {})
    await render(createElement(WorkPlanReview, { request, onAnswer }))
    const card = container.querySelector('[data-work-plan-review]')!
    expect(card.textContent).toContain('Rewrite the **parser**.')
    expect(card.querySelectorAll('ol li')).toHaveLength(3)
    await click(card.querySelector('[data-work-plan-action="ask"]'))
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', [{ selected: ['ask'] }])
    await click(card.querySelector('[data-work-plan-action="full"]'))
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', [{ selected: ['full'] }])

    await click(card.querySelector('[data-work-plan-action="refine"]'))
    const send = card.querySelector<HTMLButtonElement>('[data-work-plan-action="send"]')!
    expect(send.disabled).toBe(true)
    await typeInto(card.querySelector('textarea')!, '  Keep the old API  ')
    await click(send)
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', [{ selected: ['refine'], text: 'Keep the old API' }])

    await click(card.querySelector('[aria-label="plan.dismiss"]'))
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', null)
  })

  it('shows a submitted plan in the transcript with the decision', async () => {
    await render(createElement(WorkPlanCard, { plan: { summary: 'Do it', steps: ['One', 'Two'], decision: 'approved', mode: 'full', feedback: 'Be careful' } }))
    const card = container.querySelector('[data-work-plan="approved"]')!
    expect(card.textContent).toContain('plan.decision.approved.full')
    expect(card.textContent).toContain('Be careful')
    expect(card.querySelector('ol')).toBeNull()
    await click(card.querySelector('button[aria-expanded]'))
    expect(card.querySelectorAll('ol li')).toHaveLength(2)
  })
})

describe('file checkpoints', () => {
  it('lists what rewinding would change and confirms it', async () => {
    const load = vi.fn(async () => ({ files: [{ path: 'src/a.ts', status: 'modified' as const }, { path: 'new.txt', status: 'added' as const }], total: 2 }))
    const onConfirm = vi.fn(async () => {})
    const onOpenChange = vi.fn()
    await render(createElement(WorkRewindDialog, { open: true, onOpenChange, load, onConfirm }))
    await flush()
    const dialog = document.querySelector('[data-work-rewind-dialog]')!
    expect(load).toHaveBeenCalledTimes(1)
    expect(dialog.textContent).toContain('rewind.count:2')
    expect(dialog.textContent).toContain('rewind.action.added')
    await click(dialog.querySelector('[data-work-rewind-confirm]'))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
  })

  it('cannot confirm when nothing changed', async () => {
    await render(createElement(WorkRewindDialog, { open: true, onOpenChange: () => {}, load: async () => ({ files: [], total: 0 }), onConfirm: async () => {} }))
    await flush()
    const dialog = document.querySelector('[data-work-rewind-dialog]')!
    expect(dialog.textContent).toContain('rewind.nothing')
    expect(dialog.querySelector<HTMLButtonElement>('[data-work-rewind-confirm]')!.disabled).toBe(true)
  })

  it('offers to undo a rewind until it is undone', async () => {
    const onUndo = vi.fn(async () => {})
    const notice = message({ id: 'restore-1', role: 'notice', kind: 'restore', restore: { total: 1, files: [{ path: 'a.txt', status: 'modified' }], undo: false, undone: false } })
    await render(createElement(WorkRestoreNotice, { message: notice, disabled: false, onUndo }))
    expect(container.textContent).toContain('rewind.restoredNotice:1')
    await click(container.querySelector('[data-work-restore-undo]'))
    expect(onUndo).toHaveBeenCalledWith('restore-1')
    await render(createElement(WorkRestoreNotice, { message: { ...notice, restore: { ...notice.restore!, undone: true } }, disabled: false, onUndo }))
    expect(container.querySelector('[data-work-restore-undo]')).toBeNull()
    expect(container.textContent).toContain('rewind.wasUndone')
  })
})

describe('guardrail approvals', () => {
  it('says why a risky call asks, and a risky write is allowed once at a time', async () => {
    const onRespond = vi.fn(async () => {})
    await render(createElement(WorkApprovalRequest, { onRespond, request: { id: 'r1', toolName: 'bash', details: 'rm -rf build', truncated: false, scope: 'command', risk: 'delete' } }))
    expect(container.querySelector('[data-work-approval-risk="delete"]')?.textContent).toContain('permissions.risks.delete')
    expect(container.querySelector('[data-work-approval-action="session"]')).not.toBeNull()
    await render(createElement(WorkApprovalRequest, { onRespond, request: { id: 'r2', toolName: 'write', details: '.env', truncated: false, scope: 'edits', risk: 'secrets', once: true } }))
    expect(container.textContent).toContain('permissions.riskOnce')
    expect(container.querySelector('[data-work-approval-action="session"]')).toBeNull()
    await click(container.querySelector('[data-work-approval-action="allow"]'))
    expect(onRespond).toHaveBeenLastCalledWith('r2', { allow: true, scope: 'once' })
  })
})
