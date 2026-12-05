// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorkPreset } from '@/lib/desktop-agent'

const { agentCall, toast, navigate, openSettings } = vi.hoisted(() => ({
  agentCall: vi.fn(),
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
  navigate: vi.fn(),
  openSettings: vi.fn(),
}))

vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${JSON.stringify(values)}` : key }),
}))
vi.mock('@/hooks/use-toast', () => ({ toast }))
vi.mock('@/hooks/use-open-settings', () => ({ useOpenSettings: () => openSettings }))
vi.mock('react-router-dom', async (load) => ({ ...await load<typeof import('react-router-dom')>(), useNavigate: () => navigate }))
vi.mock('@/lib/desktop-agent', async (load) => ({ ...await load<typeof import('@/lib/desktop-agent')>(), agentCall }))

const { PresetPicker, PresetDialog } = await import('@/components/work/work-presets')
const { HandoffDialog } = await import('@/components/work/work-handoff-dialog')
const { presetSummary } = await import('@/components/work/work-format')
const { readDraft } = await import('@/components/work/work-drafts')
const { useWork } = await import('@/store/work')

const presets: WorkPreset[] = [
  { name: 'Review', provider: 'mock', model: 'mock-2', permission: 'read-only', instructions: 'Only review.' },
  { name: 'Notes', instructions: 'Write in short bullets.' },
]
const models = [{ provider: 'mock', id: 'mock-2', name: 'Mock Two', reasoning: false, thinkingLevels: ['off' as const], contextWindow: 1000 }]

if (typeof Element.prototype.animate !== 'function') {
  Element.prototype.animate = function animate() {
    return { cancel() {}, finish() {}, play() {}, pause() {}, onfinish: null, oncancel: null, finished: Promise.resolve(), addEventListener() {}, removeEventListener() {} } as unknown as Animation
  }
}

let container: HTMLDivElement
let root: Root

const stored = new Map<string, string>()

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
  stored.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value) },
    removeItem: (key: string) => { stored.delete(key) },
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  agentCall.mockReset()
  navigate.mockReset()
  toast.success.mockReset()
  toast.error.mockReset()
  useWork.setState({ models, presets, views: {}, streams: {} })
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('work presets', () => {
  it('describes a preset by the model and permission it sets', () => {
    const t = (key: string) => key
    expect(presetSummary(t, presets[0], (provider, id) => (provider === 'mock' && id === 'mock-2' ? 'Mock Two' : undefined))).toBe('Mock Two · permissions.modes.read-only.label')
    expect(presetSummary(t, presets[1])).toBe('')
    expect(presetSummary(t, { provider: 'gone', model: 'x', thinkingLevel: 'high' })).toBe('x · session.thinkingLevels.high')
  })

  it('offers presets in the composer, with none and a way to manage them; hidden while there are none', async () => {
    const onChange = vi.fn()
    await act(async () => root.render(createElement(TooltipProvider, null, createElement(PresetPicker, { presets: [], models, value: null, onChange }))))
    expect(container.querySelector('[data-work-preset-picker]')).toBeNull()

    await act(async () => root.render(createElement(TooltipProvider, null, createElement(PresetPicker, { presets, models, value: 'Review', onChange }))))
    const trigger = container.querySelector<HTMLButtonElement>('[data-work-preset-picker]')!
    expect(trigger.textContent).toContain('Review')
    await act(async () => {
      trigger.focus()
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    const menu = document.querySelector('[data-work-preset-menu]')!
    expect(menu.querySelector('[data-work-preset-option="Review"]')?.textContent).toContain('Mock Two · permissions.modes.read-only.label')
    expect(menu.querySelector('[data-work-preset-option="Notes"]')?.textContent).toContain('Write in short bullets.')
    expect(menu.querySelector('[data-work-preset-option="Review"]')?.getAttribute('aria-checked')).toBe('true')
    await act(async () => menu.querySelector<HTMLElement>('[data-work-preset-option="Notes"]')!.click())
    expect(onChange).toHaveBeenCalledWith('Notes')
  })

  it('saves a new preset and renames one, keeping fields it does not show', async () => {
    agentCall.mockImplementation(async () => ({ file: '/agent/presets.json', presets }))
    const onClose = vi.fn()
    await act(async () => root.render(createElement(PresetDialog, { open: true, preset: null, onClose })))
    const form = document.querySelector<HTMLFormElement>('[data-work-preset-form]')!
    await act(async () => {
      type(form.querySelector<HTMLInputElement>('[data-work-preset-name]')!, ' Bugs ')
      type(form.querySelector<HTMLTextAreaElement>('[data-work-preset-instructions]')!, '  Find the cause first.  ')
    })
    await act(async () => form.requestSubmit())
    expect(agentCall).toHaveBeenCalledWith('presets.save', { name: 'Bugs', preset: { instructions: 'Find the cause first.' } })
    expect(onClose).toHaveBeenCalled()
    expect(toast.success).toHaveBeenCalledWith('presets.saved')

    await act(async () => root.render(createElement(PresetDialog, { open: true, preset: presets[0], onClose })))
    const edit = document.querySelector<HTMLFormElement>('[data-work-preset-form]')!
    expect(edit.querySelector<HTMLInputElement>('[data-work-preset-name]')!.value).toBe('Review')
    await act(async () => type(edit.querySelector<HTMLInputElement>('[data-work-preset-name]')!, 'Code review'))
    await act(async () => edit.requestSubmit())
    expect(agentCall).toHaveBeenLastCalledWith('presets.save', {
      name: 'Code review', previous: 'Review', preset: { provider: 'mock', model: 'mock-2', permission: 'read-only', instructions: 'Only review.' },
    })
  })

  it('hands a task off: the summary becomes the new task\'s draft and the new task opens', async () => {
    agentCall.mockImplementation(async (method: string) => {
      if (method === 'sessions.handoff') {
        return { sessionId: 'next', name: '', path: '', cwd: '/w', model: null, thinkingLevel: null, thinkingLevels: [], running: false, contextUsage: null,
          messages: [], stream: { message: null, tools: [] }, draft: '## Context\nDone A.\n\n## Task\nDo B.' }
      }
      throw new Error(`unexpected ${method}`)
    })
    const onClose = vi.fn()
    await act(async () => root.render(createElement(HandoffDialog, { task: { id: 's1', title: 'Login fix' }, onClose })))
    const form = document.querySelector<HTMLFormElement>('[data-work-handoff]')!
    expect(form.textContent).toContain('handoff.body:{"name":"Login fix"}')
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!
    expect(submit.disabled).toBe(true)
    await act(async () => type(form.querySelector('textarea')!, '  Do B next  '))
    await act(async () => form.requestSubmit())
    expect(agentCall).toHaveBeenCalledWith('sessions.handoff', { sessionId: 's1', goal: 'Do B next' })
    expect(readDraft('next')).toBe('## Context\nDone A.\n\n## Task\nDo B.')
    expect(navigate).toHaveBeenCalledWith('/work/next')
    expect(onClose).toHaveBeenCalled()
    expect(useWork.getState().views.next?.sessionId).toBe('next')
  })
})
