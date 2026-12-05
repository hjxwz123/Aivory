// @vitest-environment jsdom
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkMcpView } from '@/lib/desktop-agent'

const { agentCall, toast } = vi.hoisted(() => ({
  agentCall: vi.fn(),
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${JSON.stringify(values)}` : key }),
}))
vi.mock('@/hooks/use-toast', () => ({ toast }))
vi.mock('@/lib/desktop-agent', async (load) => ({
  ...await load<typeof import('@/lib/desktop-agent')>(),
  agentCall,
}))

const { WorkMcpSettings } = await import('@/components/work/work-mcp-settings')
const { connectorToolName, splitCommand } = await import('@/components/work/work-format')

const props = { query: '', dialog: null, onCloseDialog: vi.fn() }

const view: WorkMcpView = {
  shared: [{
    id: 'umcp_1', name: 'team-docs-1a2b', title: 'Team Docs', icon: '', description: 'Handbook', connectorId: '',
    url: 'https://docs.example/{{path1}}/mcp', tools: 2, exposure: 'codemode', enabled: true,
    fields: [{ kind: 'path', name: 'path1', set: false }, { kind: 'header', name: 'Authorization', set: true }],
  }],
  local: [{ name: 'files', transport: 'stdio', command: 'npx -y server-filesystem .', description: '', exposure: 'direct', enabled: true }],
  errors: ['mcp.json: "x" needs a command or a url'],
  file: '/agent/mcp.json',
}

function TestSettings(overrides: { dialog?: 'add' | null }) {
  const [current, setCurrent] = useState<WorkMcpView | null>(null)
  return createElement(WorkMcpSettings, { ...props, ...overrides, view: current, onViewChange: setCurrent })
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
  it('lists shared services with which keys are set (never their values) and saves a key the member enters', async () => {
    await act(async () => root.render(createElement(TestSettings)))
    expect(agentCall).toHaveBeenCalledWith('mcp.list')
    const shared = container.querySelector('[data-work-mcp-shared="team-docs-1a2b"]')!
    expect(shared.textContent).toContain('Team Docs')
    expect(shared.textContent).toContain('library.needsCredentials')
    expect(document.querySelector('[data-work-mcp-field]')).toBeNull()
    await act(async () => [...shared.querySelectorAll('button')].find((button) => button.textContent === 'Team Docs')!.click())
    const detail = document.querySelector('[role="dialog"]')!
    expect(detail.textContent).toContain('mcp.fieldsPath')
    expect(container.querySelector('[data-work-mcp-errors]')?.textContent).toContain('needs a command or a url')
    const authorization = detail.querySelector<HTMLInputElement>('[data-work-mcp-field="header:Authorization"] input')!
    expect(authorization.type).toBe('password')
    expect(authorization.value).toBe('')
    expect(authorization.placeholder).toBe('library.replaceCredential')
    expect(detail.textContent).toContain('library.credentialSaved')

    const path = detail.querySelector<HTMLFormElement>('[data-work-mcp-field="path:path1"]')!
    await act(async () => type(path.querySelector('input')!, '  sk-123  '))
    await act(async () => path.requestSubmit())
    expect(agentCall).toHaveBeenCalledWith('mcp.setValues', { id: 'umcp_1', values: { 'path:path1': 'sk-123' } })
    expect(toast.success).toHaveBeenCalledWith('mcp.saved')

    const clear = [...detail.querySelectorAll<HTMLButtonElement>('[data-work-mcp-field="header:Authorization"] button')].find((button) => button.textContent === 'mcp.clear')!
    await act(async () => clear.click())
    expect(agentCall).toHaveBeenCalledWith('mcp.setValues', { id: 'umcp_1', values: { 'header:Authorization': null } })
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
    expect(agentCall).toHaveBeenCalledWith('mcp.setServer', { name: 'files', local: true, enabled: false })
    const actions = local.querySelector<HTMLButtonElement>('button[aria-label^="library.rowActions"]')!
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
