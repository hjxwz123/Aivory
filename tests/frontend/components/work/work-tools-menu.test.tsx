// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { TooltipProvider } from '@/components/ui/tooltip'

const mocks = vi.hoisted(() => ({
  openSettings: vi.fn(),
  close: vi.fn(),
  setEnabled: vi.fn(),
  user: { id: 'u1', role: 'user', permissions: { allow_skills: true, skills: { mode: 'all', ids: [] } } } as Record<string, unknown>,
}))
vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/hooks/use-open-settings', () => ({ useOpenSettings: () => mocks.openSettings }))
vi.mock('@/store/auth', () => ({ useAuth: (select: (state: { user: unknown }) => unknown) => select({ user: mocks.user }) }))
vi.mock('@/lib/work-tools', () => {
  const snapshot = {
    loaded: true,
    off: new Set(['server:mcp_admin', 'builtin:image_generation']),
    catalog: {
      features: { artifacts: true, image_generation: true },
      servers: [
        { id: 'umcp_doc', kind: 'usermcp', name: '腾讯文档', icon: 'FileText', description: '', connector_id: 'builtin-tencent-docs', tools: [{ name: 'a' }] },
        { id: 'umcp_mine', kind: 'usermcp', name: 'My Notes', icon: '', description: '', tools: [{ name: 'b' }, { name: 'c' }] },
        { id: 'mcp_admin', kind: 'mcp', name: 'Search', icon: '', description: '', tools: [{ name: 'd' }] },
      ],
      skills: [
        { id: 'sk_mine', source: 'user', name: 'weekly-report', description: 'Week', icon: '', files: 0, version: 1 },
        { id: 'sk_admin', source: 'admin', name: 'review', description: '', icon: '', files: 0, version: 1 },
      ],
    },
  }
  return {
    workToolsSnapshot: () => snapshot,
    subscribeWorkTools: () => () => {},
    setWorkToolEnabled: mocks.setEnabled,
    serverKey: (id: string) => `server:${id}`,
    skillKey: (id: string) => `skill:${id}`,
    builtinKey: (id: string) => `builtin:${id}`,
  }
})

let root: Root
let host: HTMLDivElement
let location = ''
function Where() { location = useLocation().pathname + useLocation().search; return null }

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

async function renderMenu() {
  const { WorkToolsPanel } = await import('@/components/work/work-tools-menu')
  act(() => root.render(
    <MemoryRouter initialEntries={['/work/s1']}>
      <TooltipProvider><Routes><Route path="*" element={<><WorkToolsPanel onClose={mocks.close} /><Where /></>} /></Routes></TooltipProvider>
    </MemoryRouter>,
  ))
}

describe('WorkToolsPanel', () => {
  it('shows where each MCP service and skill comes from, and the built-in tools the server offers', async () => {
    await renderMenu()
    const source = (id: string) => document.querySelector(`[data-work-tools-source="${id}"]`)?.textContent
    expect(source('umcp_doc')).toContain('tools.sourceConnector')
    expect(source('umcp_mine')).toContain('tools.sourceMine')
    expect(source('mcp_admin')).toContain('tools.sourceAdmin')
    expect(source('sk_mine')).toContain('tools.sourceMine')
    expect(source('sk_admin')).toContain('tools.sourceAdmin')
    const switches = [...document.querySelectorAll('[role="switch"]')].map((item) => [item.getAttribute('aria-label'), item.getAttribute('aria-checked')])
    expect(switches.slice(0, 2)).toEqual([['tools.builtinArtifacts', 'true'], ['tools.builtinImages', 'false']])
    act(() => { (document.querySelector('[aria-label="tools.builtinImages"]') as HTMLButtonElement).click() })
    expect(mocks.setEnabled).toHaveBeenCalledWith('builtin:image_generation', true)
  })

  it('adds your own MCP service or skill in the library shared with chat', async () => {
    await renderMenu()
    act(() => { (document.querySelector('[data-work-tools-add="mcp"]') as HTMLButtonElement).click() })
    expect(location).toBe('/skills?create=mcp')
    expect(mocks.close).toHaveBeenCalledTimes(1)
    act(() => { (document.querySelector('[data-work-tools-add="skill"]') as HTMLButtonElement).click() })
    expect(location).toBe('/skills?create=skill')
  })

  it('hides adding skills when the member’s group cannot create them', async () => {
    mocks.user = { id: 'u1', role: 'user', permissions: { allow_skills: false } }
    await renderMenu()
    expect(document.querySelector('[data-work-tools-add="mcp"]')).not.toBeNull()
    expect(document.querySelector('[data-work-tools-add="skill"]')).toBeNull()
  })
})

describe('WorkAddMenu', () => {
  it('counts what is switched on and opens the connectors panel in place, with a way back', async () => {
    mocks.user = { id: 'u1', role: 'user', permissions: { allow_skills: true, skills: { mode: 'all', ids: [] } } }
    const { WorkAddMenu } = await import('@/components/work/work-add-menu')
    act(() => root.render(
      <MemoryRouter><TooltipProvider><WorkAddMenu images={{ onPick: vi.fn() }} connectors /></TooltipProvider></MemoryRouter>,
    ))
    const plus = host.querySelector<HTMLButtonElement>('[data-work-add-menu]')!
    act(() => { plus.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); plus.click() })
    const tools = document.querySelector<HTMLButtonElement>('[data-work-add="tools"]')!
    // Two servers, two skills and Artifacts are enabled. Desktop also includes memory, subagents and todos.
    expect(tools.textContent).toContain(__AIVORY_DESKTOP_AGENT__ ? '8' : '5')
    act(() => tools.click())
    expect(document.querySelector('[data-work-tools-menu]')).not.toBeNull()
    act(() => { document.querySelector<HTMLButtonElement>('[data-work-tools-back]')!.click() })
    expect(document.querySelector('[data-work-add-panel]')).not.toBeNull()
  })
})
