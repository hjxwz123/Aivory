// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values ? `${key}(${Object.values(values).join('|')})` : key }),
}))

const account = vi.hoisted(() => ({
  catalog: null as unknown,
  byId: new Map<string, unknown>(),
  loaded: true,
}))
vi.mock('@/lib/work-account-state', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/work-account-state')>()
  return { ...actual, useWorkAccount: () => account }
})

const { ModelPicker } = await import('@/components/work/work-composer')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  account.byId = new Map([
    ['glm-4.6', {
      id: 'glm-4.6', label: 'GLM 4.6', icon: '', context_window: 200000, free: false,
      price: { input: 30, output: 110, cache_read: 0, cache_write: 0 }, periods: [{ label: '夜间', start: '00:30', end: '08:30', price: {} }], current_period: '00:30-08:30',
    }],
    ['mini', { id: 'mini', label: 'Mini', icon: '', context_window: 128000, free: true, price: { input: 0, output: 0, cache_read: 0, cache_write: 0 }, periods: [] }],
  ])
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

describe('work model picker', () => {
  it('lists account models first with their context window and credit price, and other providers with their context window', async () => {
    const models = [
      { provider: 'aivory', id: 'glm-4.6', name: 'GLM 4.6', reasoning: true, contextWindow: 200000 },
      { provider: 'aivory', id: 'mini', name: 'Mini', reasoning: false, contextWindow: 128000 },
      { provider: 'openai', id: 'gpt-5', name: 'GPT-5', reasoning: true, contextWindow: 400000 },
    ]
    const onChange = vi.fn()
    await act(async () => root.render(createElement(TooltipProvider, null, createElement(ModelPicker, {
      models, value: { provider: 'aivory', id: 'glm-4.6' }, onChange, providerNames: { openai: 'OpenAI' },
    }))))
    const trigger = container.querySelector<HTMLButtonElement>('button')!
    expect(trigger.textContent).toContain('GLM 4.6')
    await act(async () => {
      trigger.focus()
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    const menu = document.querySelector('[data-work-model-menu]')!
    expect(menu).not.toBeNull()
    expect(menu.querySelector('[role="menuitem"]')).toBeNull()
    const groups = [...menu.querySelectorAll('[data-work-model-group]')]
    expect(groups.map((group) => group.getAttribute('data-work-model-group'))).toEqual(['aivory', 'openai'])
    expect(groups[0].textContent).toContain('account.group')
    expect(groups[0].textContent).toContain('account.default')
    expect(groups[0].textContent).toContain('account.context(200K)')
    expect(groups[0].textContent).toContain('account.priceLine(30|110)')
    expect(groups[0].textContent).toContain('夜间')
    expect(groups[0].textContent).toContain('account.free')
    expect(groups[1].textContent).toContain('OpenAI')
    expect(groups[1].textContent).toContain('account.context(400K)')
    expect(groups[1].textContent).not.toContain('account.priceLine')
  })

  it('omits the picker when there are no models', async () => {
    await act(async () => root.render(createElement(ModelPicker, { models: [], value: null, onChange: vi.fn() })))
    expect(container.querySelector('button')).toBeNull()
  })
})
