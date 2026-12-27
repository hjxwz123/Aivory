// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AdminCallLogs from '@/pages/admin/AdminCallLogs'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ApiWorkUsage } from '@/api/work-models'

const api = vi.hoisted(() => ({
  listAdminWorkUsage: vi.fn(),
  listAdminWorkModels: vi.fn(),
  deleteAdminWorkUsage: vi.fn(),
  deleteAdminWorkUsageFiltered: vi.fn(),
  usage: vi.fn(),
  models: vi.fn(),
}))
vi.mock('@/api/work-models', () => ({
  listAdminWorkUsage: api.listAdminWorkUsage,
  listAdminWorkModels: api.listAdminWorkModels,
  deleteAdminWorkUsage: api.deleteAdminWorkUsage,
  deleteAdminWorkUsageFiltered: api.deleteAdminWorkUsageFiltered,
}))
vi.mock('@/api', () => ({ adminApi: { usage: api.usage, models: api.models }, ApiError: class extends Error {} }))
vi.mock('@/hooks/use-toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
// A stable t, as react-i18next gives: the pages' effects depend on it.
const i18n = vi.hoisted(() => ({ t: (key: string) => key, i18n: { language: 'en' } }))
vi.mock('react-i18next', () => ({ useTranslation: () => i18n }))

const row: ApiWorkUsage = {
  id: 'wu_1', user_id: 'u1', user_email: 'dev@example.test', user_name: 'Dev', model_id: 'm1', model: 'model-a', model_label: 'Model A',
  api: 'openai-completions', input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0, cost: 0.01, credits: 1,
  status: 'ok', http_status: 200, first_byte_ms: 100, duration_ms: 900, period: '', stream: true, estimated: false, created_at: 1_780_000_000,
} as ApiWorkUsage
const page = (records: ApiWorkUsage[]) => ({
  records, total: records.length,
  totals: { requests: records.length, errors: 0, input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0, credits: 1, cost: 0.01 },
})

let location = ''
function Where() {
  const current = useLocation()
  location = current.pathname + current.search
  return null
}

async function render(path: string) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(createElement(TooltipProvider, null, createElement(MemoryRouter, { initialEntries: [path] },
      createElement(Where),
      createElement(Routes, null, createElement(Route, { path: '/admin/logs/usage', element: createElement(AdminCallLogs) })))))
  })
  return { container, unmount: async () => { await act(async () => root.unmount()); container.remove() } }
}

/** Lazy pages and list requests settle over several ticks: wait for the check. */
async function until(check: () => boolean) {
  for (let i = 0; i < 150 && !check(); i++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  }
  expect(check()).toBe(true)
}

const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('admin call logs: Work mode', () => {
  it('switches between chat and Work calls in the same page', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    api.usage.mockResolvedValue({ records: [], total: 0, total_cost: 0, page: 1, page_size: 50 })
    api.models.mockResolvedValue([])
    api.listAdminWorkModels.mockResolvedValue({ models: [] })
    api.listAdminWorkUsage.mockResolvedValue(page([row]))
    const view = await render('/admin/logs/usage')
    try {
      await until(() => api.usage.mock.calls.length > 0 && Boolean(button('logs.mode.work')))
      expect(api.listAdminWorkUsage).not.toHaveBeenCalled()
      await act(async () => { button('logs.mode.work')?.click() })
      expect(location).toBe('/admin/logs/usage?mode=work')
      await until(() => document.body.textContent?.includes('dev@example.test') ?? false)
      expect(api.listAdminWorkUsage).toHaveBeenCalled()
      await act(async () => { button('logs.mode.chat')?.click() })
      expect(location).toBe('/admin/logs/usage')
    } finally {
      await view.unmount()
    }
  })

  it('deletes one Work call and every Work call the filter shows', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    api.listAdminWorkModels.mockResolvedValue({ models: [] })
    api.listAdminWorkUsage.mockResolvedValue(page([row]))
    api.deleteAdminWorkUsage.mockResolvedValue({ ok: true })
    api.deleteAdminWorkUsageFiltered.mockResolvedValue({ deleted: 1 })
    const view = await render('/admin/logs/usage?mode=work')
    try {
      await until(() => Boolean(button('usage.deleteRow')))
      // Row delete asks first, and doesn't open the row's detail panel.
      await act(async () => { button('usage.deleteRow')?.click() })
      expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull()
      expect(document.body.textContent).toContain('usage.deleteOneConfirm.title')
      await act(async () => { button('usage.deleteConfirm.action')?.click() })
      expect(api.deleteAdminWorkUsage).toHaveBeenCalledWith('wu_1')

      await until(() => api.listAdminWorkUsage.mock.calls.length >= 2 && !button('usage.deleteFiltered')?.disabled)
      await act(async () => { button('usage.deleteFiltered')?.click() })
      expect(document.body.textContent).toContain('usage.deleteConfirm.bodyRange')
      await act(async () => { button('usage.deleteConfirm.action')?.click() })
      const params = api.deleteAdminWorkUsageFiltered.mock.calls[0][0]
      // The default range is the last 7 days; paging never narrows a deletion.
      expect(params.from).toBeGreaterThan(Math.floor(Date.now() / 1000) - 7 * 86_400 - 60)
      expect(params).not.toHaveProperty('page')
      expect(params).not.toHaveProperty('page_size')
    } finally {
      await view.unmount()
    }
  })
})
