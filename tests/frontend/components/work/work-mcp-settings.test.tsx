// @vitest-environment jsdom
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkMcpView } from '@/lib/desktop-agent'

const { agentCall, toast, agentListeners } = vi.hoisted(() => ({
  agentCall: vi.fn(),
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
  agentListeners: new Set<(message: unknown) => void>(),
}))

vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${JSON.stringify(values)}` : key }),
}))
vi.mock('@/hooks/use-toast', () => ({ toast }))
vi.mock('@/lib/desktop-agent', async (load) => ({
  ...await load<typeof import('@/lib/desktop-agent')>(),
  agentCall,
  subscribeAgent: (listener: (message: unknown) => void) => {
    agentListeners.add(listener)
    return () => agentListeners.delete(listener)
  },
}))

const { WorkMcpSettings } = await import('@/components/work/work-mcp-settings')
const { useMcpSignInToasts } = await import('@/components/work/use-mcp-sign-in-toasts')
const { connectorToolName, splitCommand } = await import('@/components/work/work-format')

const props = { query: '', dialog: null, failed: false, onCloseDialog: vi.fn(), onReload: vi.fn(), onDiscover: vi.fn() }

const view: WorkMcpView = {
  local: [
    { name: 'files', transport: 'stdio', command: 'npx -y server-filesystem .', description: '', exposure: 'direct', enabled: true },
    { name: 'amap-maps', transport: 'stdio', command: 'npx -y @amap/amap-maps-mcp-server', description: '地点搜索', exposure: 'codemode', enabled: true,
      catalog: { source: 'modelscope', id: '@amap/amap-maps', title: '高德地图', logo: 'https://resources.modelscope.cn/amap.png' } },
  ],
  errors: ['mcp.json: "x" needs a command or a url'],
  file: '/agent/mcp.json',
}

function TestSettings(overrides: { dialog?: 'add' | null; initial?: WorkMcpView | null }) {
  const [current, setCurrent] = useState<WorkMcpView | null>(overrides.initial === undefined ? view : overrides.initial)
  return createElement(WorkMcpSettings, { ...props, dialog: overrides.dialog ?? null, view: current, onViewChange: setCurrent })
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  agentCall.mockReset()
  agentCall.mockImplementation(async () => view)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const type = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('work MCP settings', () => {
  it('signs a remote connector in through the browser instead of an API key, and reports how it ended', async () => {
    const remote: WorkMcpView = {
      local: [
        { name: 'docs', transport: 'http', url: 'https://mcp.docs.example/mcp', description: '', exposure: 'codemode', enabled: true, auth: 'signed-out' },
        { name: 'public', transport: 'http', url: 'https://public.example/mcp', description: '', exposure: 'codemode', enabled: true },
      ],
      errors: [], file: '/agent/mcp.json',
    }
    const onReload = vi.fn()
    agentCall.mockImplementation(async (method: string) => (method === 'mcp.signIn' ? { started: true } : remote))
    // The page reports how sign-ins ended, whichever tab is open.
    function Remote() {
      const [current, setCurrent] = useState<WorkMcpView | null>(remote)
      useMcpSignInToasts(current, onReload)
      return createElement(WorkMcpSettings, { ...props, onReload, view: current, onViewChange: setCurrent })
    }
    await act(async () => root.render(createElement(Remote)))
    expect(container.querySelector('[data-work-mcp-local="public"] [data-work-mcp-account]')).toBeNull()
    const signIn = container.querySelector<HTMLButtonElement>('[data-work-mcp-local="docs"] [data-work-mcp-account="signed-out"]')!
    expect(signIn.textContent).toBe('mcp.signIn')
    await act(async () => signIn.click())
    expect(agentCall).toHaveBeenCalledWith('mcp.signIn', { name: 'docs' })
    const pending = container.querySelector<HTMLButtonElement>('[data-work-mcp-local="docs"] [data-work-mcp-account="signing-in"]')!
    expect(pending.textContent).toBe('mcp.signingIn')
    await act(async () => pending.click())
    expect(agentCall).toHaveBeenCalledWith('mcp.cancelSignIn', { name: 'docs' })

    await act(async () => { for (const listener of agentListeners) listener({ event: 'mcp.signIn', data: { name: 'docs', status: 'signed-in' } }) })
    expect(toast.success).toHaveBeenCalledWith('mcp.signedInToast:{"name":"docs"}')
    expect(onReload).toHaveBeenCalledTimes(1)
    await act(async () => { for (const listener of agentListeners) listener({ event: 'mcp.signIn', data: { name: 'docs', status: 'failed', message: 'invalid_client' } }) })
    expect(toast.error).toHaveBeenCalledWith('mcp.signInFailed: invalid_client')
  })

  it('shows installed servers as cards, ModelScope ones with their logo and title, and edits exposure and JSON', async () => {
    await act(async () => root.render(createElement(TestSettings)))
    expect(agentCall).not.toHaveBeenCalled()
    expect(container.querySelector('[data-work-mcp-errors]')?.textContent).toContain('needs a command or a url')
    const amap = container.querySelector('[data-work-mcp-local="amap-maps"]')!
    expect(amap.querySelector('h3')?.textContent).toBe('高德地图')
    expect(amap.textContent).not.toContain('library.modelScope')
    expect(amap.querySelector('p')?.textContent).toBe('地点搜索')
    expect(amap.querySelector('img')?.getAttribute('src')).toBe('https://resources.modelscope.cn/amap.png')
    expect(amap.querySelector('a[href="https://www.modelscope.cn/mcp/servers/@amap/amap-maps"]')).not.toBeNull()
    const files = container.querySelector('[data-work-mcp-local="files"]')!
    expect(files.textContent).not.toContain('library.localCommand')
    expect(files.textContent).toContain('npx -y server-filesystem .')

    const actions = amap.querySelector<HTMLButtonElement>('button[aria-label^="library.rowActions"]')!
    await act(async () => actions.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })))
    await act(async () => document.querySelector<HTMLElement>('[role="menuitem"]')!.click())
    const detail = document.querySelector('[role="dialog"]')!
    expect(detail.textContent).toContain('高德地图')
    expect(detail.textContent).toContain('library.configHint')
    agentCall.mockResolvedValueOnce({ command: 'npx', args: ['-y', '@amap/amap-maps-mcp-server'], env: { AMAP_MAPS_API_KEY: 'k' } })
    await act(async () => [...detail.querySelectorAll('button')].find((button) => button.textContent === 'library.editJson')!.click())
    expect(agentCall).toHaveBeenCalledWith('mcp.localConfig', { name: 'amap-maps' })
    expect(document.querySelector('textarea')?.value).toContain('AMAP_MAPS_API_KEY')
  })

  it('offers Discover when nothing is installed', async () => {
    const onDiscover = vi.fn()
    await act(async () => root.render(createElement(WorkMcpSettings, { ...props, onDiscover, view: { local: [], errors: [], file: '/agent/mcp.json' }, onViewChange: vi.fn() })))
    expect(container.textContent).toContain('library.mineEmptyConnectors')
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'library.goDiscover')!.click())
    expect(onDiscover).toHaveBeenCalled()
  })

  it('adds a local command server, switches and removes servers', async () => {
    await act(async () => root.render(createElement(TestSettings, { dialog: 'add' })))
    const form = document.querySelector<HTMLFormElement>('[data-work-mcp-add]')!
    const [name, value] = form.querySelectorAll('input')
    await act(async () => { type(name, 'github'); type(value, 'npx -y "@scope/server github" --read-only') })
    await act(async () => form.requestSubmit())
    expect(agentCall).toHaveBeenCalledWith('mcp.add', { name: 'github', config: { command: 'npx', args: ['-y', '@scope/server github', '--read-only'] } })

    expect(props.onCloseDialog).toHaveBeenCalled()
    await act(async () => root.render(createElement(TestSettings)))
    const local = container.querySelector('[data-work-mcp-local="files"]')!
    await act(async () => local.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
    expect(agentCall).toHaveBeenCalledWith('mcp.setServer', { name: 'files', enabled: false })
    const actions = container.querySelector<HTMLButtonElement>('[data-work-mcp-local="files"] button[aria-label^="library.rowActions"]')!
    await act(async () => actions.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })))
    await act(async () => document.querySelector<HTMLElement>('[role="menuitem"][data-destructive], [role="menuitem"]:last-child')!.click())
    expect(agentCall).not.toHaveBeenCalledWith('mcp.remove', { name: 'files' })
    const confirm = [...document.querySelectorAll('button')].find((button) => button.textContent === 'library.remove')!
    await act(async () => confirm.click())
    expect(agentCall).toHaveBeenCalledWith('mcp.remove', { name: 'files' })
  })

  it('reads command lines and MCP tool names', () => {
    expect(splitCommand(`uvx 'mcp server' --port 3 "a b"`)).toEqual(['uvx', 'mcp server', '--port', '3', 'a b'])
    expect(connectorToolName('mcp__team_docs_1a2b__get_page')).toBe('get_page')
    expect(connectorToolName('mcp__fetch-doc_1a2b3c4d')).toBe('fetch-doc')
    expect(connectorToolName('read')).toBeNull()
  })
})
