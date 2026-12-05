// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import AdminWorkModels from '@/pages/admin/AdminWorkModels'

const mocks = vi.hoisted(() => ({ api: vi.fn() }))
vi.mock('@/api/client', () => ({ api: mocks.api, ApiError: class extends Error {} }))
vi.mock('@/i18n/work-resources', () => ({}))
vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}))

it('offers Gemini in the admin model editor and saves the native protocol and channel binding', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} }))
  const scrollIntoView = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = vi.fn()
  mocks.api.mockImplementation(async (path, options) => {
    if (path === '/admin/work/channels') return [{ id: 'channel-1', name: 'Gemini', base_url: 'https://generativelanguage.googleapis.com/v1beta', enabled: true }]
    if (path === '/admin/work/models' && options?.method === 'POST') return { id: 'model-1', ...options.body }
    if (path === '/admin/work/models') return { models: [], credits_per_usd: 10, time_zone: 'UTC' }
    throw new Error(`unexpected ${path}`)
  })
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const button = (label: string) => [...document.querySelectorAll('button')].find((node) => node.textContent === label)!
  const typeInto = (id: string, value: string) => {
    const input = document.getElementById(id) as HTMLInputElement
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }

  try {
    await act(async () => root.render(<TooltipProvider><AdminWorkModels /></TooltipProvider>))
    await act(async () => button('admin:workModels.newModel').click())
    const trigger = document.querySelector('[role="combobox"][aria-label="admin:workModels.fields.api"]')!
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent === 'Gemini API')!
    await act(async () => option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(trigger.textContent).toContain('Gemini API')
    const upstream = document.querySelector<HTMLInputElement>('input[id^="wm-up-"]')!
    await act(async () => {
      typeInto('wm-model', 'studio-pro')
      typeInto('wm-label', 'Gemini Pro')
      typeInto(upstream.id, 'gemini-3.1-pro-preview')
    })
    const reasoning = [...document.querySelectorAll<HTMLElement>('[role="switch"]')].find((item) => item.closest('label')?.textContent?.includes('workModels.fields.reasoning'))!
    await act(async () => reasoning.click())
    const levels = document.querySelector('[aria-label="admin:workModels.fields.thinkingLevels"]')!
    expect([...levels.querySelectorAll('button')].map((item) => item.textContent)).toEqual([
      'work:session.thinkingLevels.low', 'work:session.thinkingLevels.medium', 'work:session.thinkingLevels.high',
    ])
    await act(async () => button('work:session.thinkingLevels.medium').click())
    await act(async () => button('common:actions.save').click())
    expect(mocks.api).toHaveBeenCalledWith('/admin/work/models', {
      method: 'POST', body: expect.objectContaining({
        model: 'studio-pro', api: 'google-generative-ai', reasoning: true, thinking_levels: ['medium'],
        channels: [{ channel_id: 'channel-1', upstream_model: 'gemini-3.1-pro-preview', priority: 1, weight: 100 }],
      }),
    })
  } finally {
    await act(async () => root.unmount())
    container.remove()
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    vi.unstubAllGlobals()
  }
})

it('turns on channel affinity with a duration and shows it in the model list', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} }))
  const scrollIntoView = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = vi.fn()
  const row = {
    id: 'model-1', model: 'gpt-5.2', label: 'GPT 5.2', description: '', icon: '', api: 'openai-responses', reasoning: false, thinking_levels: [], vision: false,
    context_window: 400000, max_output_tokens: 0, price: { input: 1, output: 2, cache_read: 0, cache_write: 0 }, price_periods: [],
    channel_affinity: false, channel_affinity_minutes: 60, enabled: true, sort_order: 0, created_at: 1, updated_at: 1,
    channels: [{ channel_id: 'a', upstream_model: '', priority: 1, weight: 100 }, { channel_id: 'b', upstream_model: '', priority: 2, weight: 100 }],
  }
  mocks.api.mockImplementation(async (path, options) => {
    if (path === '/admin/work/channels') return [{ id: 'a', name: 'Primary', enabled: true }, { id: 'b', name: 'Backup', enabled: true }]
    if (path === '/admin/work/models/model-1' && options?.method === 'PATCH') return { ...row, ...options.body }
    if (path === '/admin/work/models') return { models: [row], credits_per_usd: 10, time_zone: 'UTC' }
    throw new Error(`unexpected ${path}`)
  })
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const button = (label: string) => [...document.querySelectorAll('button')].find((node) => node.textContent === label)!
  const typeInto = (id: string, value: string) => {
    const input = document.getElementById(id) as HTMLInputElement
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }

  try {
    await act(async () => root.render(<TooltipProvider><AdminWorkModels /></TooltipProvider>))
    expect(document.querySelector('[data-work-affinity-badge]')).toBeNull()
    await act(async () => (document.querySelector('[aria-label="admin:common.edit: GPT 5.2"]') as HTMLElement).click())
    const section = document.querySelector('[data-work-affinity]')!
    expect(section.getAttribute('data-work-affinity')).toBe('off')
    expect(document.getElementById('wm-affinity')).toBeNull()
    await act(async () => (section.querySelector('[role="switch"]') as HTMLElement).click())
    expect(section.getAttribute('data-work-affinity')).toBe('on')
    expect((document.getElementById('wm-affinity') as HTMLInputElement).value).toBe('60')
    expect(section.querySelector('[data-work-affinity-summary]')?.textContent).toBe('admin:workModels.affinity.summary')

    await act(async () => typeInto('wm-affinity', '0'))
    expect(section.querySelector('[data-work-affinity-summary]')?.textContent).toBe('admin:workModels.affinity.invalid')
    expect((button('common:actions.save') as HTMLButtonElement).disabled).toBe(true)

    const presets = [...section.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
    expect(presets).toHaveLength(5)
    await act(async () => presets[1].click())
    expect((document.getElementById('wm-affinity') as HTMLInputElement).value).toBe('30')
    expect(presets[1].getAttribute('aria-pressed')).toBe('true')
    await act(async () => typeInto('wm-affinity', '90'))
    await act(async () => button('common:actions.save').click())
    expect(mocks.api).toHaveBeenCalledWith('/admin/work/models/model-1', {
      method: 'PATCH', body: expect.objectContaining({ channel_affinity: true, channel_affinity_minutes: 90 }),
    })
    expect(document.querySelector('[data-work-affinity-badge]')).not.toBeNull()
  } finally {
    await act(async () => root.unmount())
    container.remove()
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    vi.unstubAllGlobals()
  }
})
