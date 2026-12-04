// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values?.count !== undefined ? `${key}:${values.count}` : key }) }))
vi.mock('@/hooks/use-toast', () => ({ toast: { error: vi.fn() } }))

const { WorkComposer, QueuedMessages, ContextMeter } = await import('@/components/work/work-composer')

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
})

const render = (element: React.ReactElement) => act(async () => root.render(createElement(TooltipProvider, null, element)))
const textarea = () => container.querySelector('textarea')!
async function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(textarea(), value)
    textarea().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const action = (name: string) => container.querySelector<HTMLButtonElement>(`[data-work-action="${name}"]`)

describe('work composer', () => {
  it('queues a draft while the agent runs and keeps the stop button', async () => {
    const onQueue = vi.fn(async () => true)
    const onSubmit = vi.fn(async () => true)
    const onStop = vi.fn()
    await render(createElement(WorkComposer, { placeholder: 'p', running: true, onSubmit, onQueue, onStop }))
    expect(action('queue')).toBeNull()
    expect(action('stop')).not.toBeNull()
    await type('  also check tests  ')
    expect(action('queue')).not.toBeNull()
    await act(async () => action('queue')!.click())
    expect(onQueue).toHaveBeenCalledWith('also check tests', [])
    expect(onSubmit).not.toHaveBeenCalled()
    expect(textarea().value).toBe('')

    await type('second')
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(onQueue).toHaveBeenLastCalledWith('second', [])
    await act(async () => action('stop')!.click())
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('does not send while running without a queue handler', async () => {
    const onSubmit = vi.fn(async () => true)
    await render(createElement(WorkComposer, { placeholder: 'p', running: true, onSubmit }))
    await type('hello')
    expect(action('queue')).toBeNull()
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(textarea().value).toBe('hello')
  })

  it('puts restored messages in front of the current draft', async () => {
    const props = { placeholder: 'p', onSubmit: vi.fn(async () => true) }
    await render(createElement(WorkComposer, props))
    await type('draft')
    await render(createElement(WorkComposer, { ...props, prefill: { text: 'queued one', key: 1, append: true } }))
    expect(textarea().value).toBe('queued one\n\ndraft')
    await render(createElement(WorkComposer, { ...props, prefill: { text: 'replace', key: 2 } }))
    expect(textarea().value).toBe('replace')
  })
})

describe('queued messages', () => {
  it('lists up to three messages, counts the rest and withdraws them', async () => {
    const onWithdraw = vi.fn()
    await render(createElement(QueuedMessages, { items: ['one', 'two', '', 'four'], onWithdraw }))
    const items = Array.from(container.querySelectorAll('[data-work-queue] li'), (item) => item.textContent)
    expect(items).toEqual(['one', 'two', 'session.imagePlaceholder', 'session.queuedMore:1'])
    expect(container.textContent).toContain('session.queuedHint')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-work-queue] button')!.click())
    expect(onWithdraw).toHaveBeenCalledTimes(1)
    await render(createElement(QueuedMessages, { items: ['one'], idle: true }))
    expect(container.textContent).toContain('session.queuedIdleHint')
    expect(container.querySelector('[data-work-queue] button')).toBeNull()
    await render(createElement(QueuedMessages, { items: [] }))
    expect(container.querySelector('[data-work-queue]')).toBeNull()
  })
})

describe('context meter', () => {
  it('is a plain indicator without a compaction handler and a menu trigger with one', async () => {
    await render(createElement(ContextMeter, { percent: 82.4 }))
    expect(container.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('session.context')
    expect(container.textContent).toContain('82%')
    await render(createElement(ContextMeter, { percent: 82.4, tokens: 105_000, contextWindow: 128_000, onCompact: vi.fn() }))
    const trigger = container.querySelector('button[aria-haspopup="menu"]')
    expect(trigger?.getAttribute('aria-label')).toBe('session.context')
    await render(createElement(ContextMeter, { percent: null, onCompact: vi.fn() }))
    expect(container.innerHTML).toBe('')
  })
})

describe('work composer drafts and mentions', () => {
  const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) })

  it('keeps an unsent draft per task and clears it once sent', async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value) },
      removeItem: (key: string) => { stored.delete(key) },
    })
    const onSubmit = vi.fn(async () => true)
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, draftKey: 'task-a' }))
    await type('half a thought')
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, draftKey: 'task-b' }))
    expect(textarea().value).toBe('')
    await type('other task')
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, draftKey: 'task-a' }))
    expect(textarea().value).toBe('half a thought')
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, draftKey: 'task-b' }))
    expect(textarea().value).toBe('other task')
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(onSubmit).toHaveBeenCalledWith('other task', [])
    await wait(350)
    expect(JSON.parse(localStorage.getItem('aivory.work.drafts') ?? '{}')).toEqual({ 'task-a': expect.objectContaining({ text: 'half a thought' }) })
    vi.unstubAllGlobals()
  })

  it('suggests workspace files after @ and inserts the chosen path', async () => {
    const searchFiles = vi.fn(async () => ['src/app.ts', 'docs/read me.md'])
    const onSubmit = vi.fn(async () => true)
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, searchFiles }))
    await type('check @')
    expect(container.querySelector('[data-work-mentions]')?.textContent).toBe('mentions.hint')
    await type('check @rea')
    await wait(160)
    expect(searchFiles).toHaveBeenLastCalledWith('rea')
    const options = container.querySelectorAll('[role="option"]')
    expect(options).toHaveLength(2)
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(textarea().value).toBe('check @"docs/read me.md" ')
    expect(container.querySelector('[data-work-mentions]')).toBeNull()
    expect(onSubmit).not.toHaveBeenCalled()

    // Escape closes the list without sending; email-like text never opens it.
    await type('mail a@b')
    expect(container.querySelector('[data-work-mentions]')).toBeNull()
    await type('see @x')
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(container.querySelector('[data-work-mentions]')).toBeNull()
  })
})
