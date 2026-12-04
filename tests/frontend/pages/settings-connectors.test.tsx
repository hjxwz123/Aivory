// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ApiConnector } from '@/api/connectors'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(async () => ({ ok: true })),
}))
vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/api/connectors', () => ({ listConnectors: mocks.list, connectConnector: mocks.connect, disconnectConnector: mocks.disconnect }))
vi.mock('@/hooks/use-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const tencent: ApiConnector = {
  id: 'builtin-tencent-docs', name: '腾讯文档', icon: 'FileText', color: '#1E6FFF', description: '在线文档', category: 'docs',
  fields: [{ key: 'token', label: 'MCP 授权码', target: 'header', secret: true, placeholder: '粘贴' }],
  setup_url: 'https://docs.qq.com/open/auth/mcp.html', docs_url: '', builtin: true, connection: null,
}
const github: ApiConnector = {
  ...tencent, id: 'builtin-github', name: 'GitHub', category: 'dev', description: 'Repos',
  connection: { server_id: 'umcp_1', enabled: true, tool_count: 12, last_synced_at: 1 },
}

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  mocks.list.mockResolvedValue([tencent, github])
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as typeof window.matchMedia
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

let location = ''
function Where() { location = useLocation().pathname + useLocation().search; return null }

async function render() {
  const { default: Connectors } = await import('@/pages/settings/Connectors')
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/']}>
        <TooltipProvider><Routes><Route path="*" element={<><Connectors /><Where /></>} /></Routes></TooltipProvider>
      </MemoryRouter>,
    )
  })
}

describe('Settings → Connectors', () => {
  it('shows connected services first, filters by category and search, and connects with the member’s token', async () => {
    await render()
    const cards = () => [...host.querySelectorAll('[data-connector-card]')].map((card) => card.getAttribute('data-connector-card'))
    expect(cards()).toEqual(['builtin-github', 'builtin-tencent-docs'])
    expect(host.textContent).toContain('settings:connectors.connected')

    const tab = [...host.querySelectorAll('[role="tab"]')].find((item) => item.textContent === 'settings:connectors.categories.docs') as HTMLButtonElement
    act(() => tab.click())
    expect(cards()).toEqual(['builtin-tencent-docs'])

    mocks.connect.mockResolvedValue({ ...tencent, connection: { server_id: 'umcp_2', enabled: true, tool_count: 8, last_synced_at: 2 } })
    act(() => (host.querySelector('[data-connector-card="builtin-tencent-docs"]') as HTMLButtonElement).click())
    const dialog = document.querySelector('[data-connector-dialog="builtin-tencent-docs"]')!
    const submit = dialog.querySelector('[data-connector-action="connect"]') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    const input = dialog.querySelector('[data-connector-field="token"]') as HTMLInputElement
    expect(input.type).toBe('password')
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'secret-token')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { submit.click() })
    expect(mocks.connect).toHaveBeenCalledWith('builtin-tencent-docs', { token: 'secret-token' })
    expect(document.querySelector('[data-connector-action="disconnect"]')).not.toBeNull()
    await act(async () => { (document.querySelector('[data-connector-action="disconnect"]') as HTMLButtonElement).click() })
    expect(mocks.disconnect).toHaveBeenCalledWith('builtin-tencent-docs')
  }, 20_000)

  it('sends any other MCP service to the personal library shared with chat', async () => {
    const { useSettingsModal } = await import('@/store/settings-modal')
    useSettingsModal.getState().openSettings('connectors')
    await render()
    act(() => (host.querySelector('[data-connector-custom]') as HTMLButtonElement).click())
    expect(location).toBe('/skills?create=mcp')
    expect(useSettingsModal.getState().open).toBe(false)
  })
})
