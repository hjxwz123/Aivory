// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { ApiWorkUsage } from '@/api/work-models'
import { UsageRecords } from '@/pages/usage/UsageRecords'

const { listMyWorkUsage, usageRecords } = vi.hoisted(() => ({
  listMyWorkUsage: vi.fn(),
  usageRecords: vi.fn(),
}))
vi.mock('@/api/work-models', () => ({ listMyWorkUsage }))
vi.mock('@/api', () => ({ authApi: { usageRecords } }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key === 'usage:records.none' ? '—' : key,
    i18n: { resolvedLanguage: 'en' },
  }),
}))

it('shows each work request’s task title in the usage table and narrow list', async () => {
  const request: ApiWorkUsage = {
    id: 'request-1', user_id: 'member', work_session_id: 'task-1', work_session_title: '整理项目交接材料',
    model_id: 'model-1', model: 'model', model_label: 'Account model', api: 'openai-completions',
    input_tokens: 10, output_tokens: 2, cache_read_tokens: 0, cache_write_tokens: 0,
    cost: 0, credits: 1, status: 'ok', http_status: 200, first_byte_ms: 20, duration_ms: 100,
    period: '', stream: true, estimated: false, created_at: 1_780_000_000,
  }
  usageRecords.mockResolvedValue({ records: [], total: 0 })
  listMyWorkUsage.mockResolvedValue({
    records: [request, { ...request, id: 'request-2', work_session_id: undefined, work_session_title: undefined }],
    total: 2,
  })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(async () => root.render(<UsageRecords className="" timeZone="UTC" />))
    const workTab = [...container.querySelectorAll('button')].find((button) => button.textContent === 'usage:work.kinds.work')
    expect(workTab).toBeDefined()
    await act(async () => workTab?.click())

    expect(listMyWorkUsage).toHaveBeenCalledWith({ page: 1, page_size: 20 })
    const titleColumn = [...container.querySelectorAll('thead th')].findIndex((header) => header.textContent === 'usage:work.taskTitle')
    expect(titleColumn).toBeGreaterThanOrEqual(0)
    const [firstRow, oldRow] = container.querySelectorAll<HTMLTableRowElement>('tbody tr')
    expect(firstRow.cells[titleColumn].textContent).toBe(request.work_session_title)
    expect(oldRow.cells[titleColumn].textContent).toBe('—')
    const [firstItem, oldItem] = container.querySelectorAll('[data-work-usage] ul > li')
    expect(firstItem.textContent).toContain(request.work_session_title)
    expect(firstItem.textContent).toContain(request.model_label)
    expect(oldItem.textContent).toContain(request.model_label)
    expect(oldItem.textContent).not.toContain(request.work_session_title)
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})
