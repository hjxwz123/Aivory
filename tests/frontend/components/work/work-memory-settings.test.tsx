// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { agentCall, toast } = vi.hoisted(() => ({
  agentCall: vi.fn(),
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/use-toast', () => ({ toast }))
vi.mock('@/lib/desktop-agent', () => ({
  agentCall,
  AgentError: class AgentError extends Error {
    constructor(readonly code: string, message: string) { super(message) }
  },
}))
vi.mock('@/lib/work-tools', () => ({
  builtinKey: (id: string) => `builtin:${id}`,
  setWorkToolEnabled: vi.fn(),
  subscribeWorkTools: () => () => {},
  workToolsSnapshot: () => snapshot,
}))
const snapshot = { catalog: { servers: [], skills: [] }, off: new Set<string>(), loaded: true }

const { AgentError } = await import('@/lib/desktop-agent')
const { WorkMemorySettings } = await import('@/components/work/work-memory-settings')

const file = (text: string, version: string, extra: Record<string, unknown> = {}) => ({
  scope: 'global', path: '/home/me/.aivory/AGENTS.md', display: '~/.aivory/AGENTS.md', name: 'AGENTS.md',
  text, exists: Boolean(text), version, size: text.length, limit: 32 * 1024, ...extra,
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  agentCall.mockReset()
  Object.values(toast).forEach((fn) => fn.mockReset())
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

function type(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(textarea, value)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('WorkMemorySettings', () => {
  it('edits global memory with the version it opened, and reloads when the file changed elsewhere', async () => {
    let global = file('- Reply in Chinese\n', 'v1')
    agentCall.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
      if (method === 'memory.projects') return []
      if (method === 'memory.get') return global
      if (method === 'memory.put') {
        if (params.version !== global.version) throw new AgentError('memory_conflict', 'changed')
        global = file(`${String(params.text).trim()}\n`, 'v2')
        return global
      }
      throw new Error(method)
    })
    await act(async () => root.render(createElement(WorkMemorySettings)))
    await flush()
    expect(container.textContent).toContain('~/.aivory/AGENTS.md')
    const textarea = container.querySelector<HTMLTextAreaElement>('[data-work-memory-editor="global"] textarea')!
    expect(textarea.value).toBe('- Reply in Chinese\n')
    const save = container.querySelector<HTMLButtonElement>('[data-work-memory-save]')!
    expect(save.disabled).toBe(true)

    type(textarea, '- Reply in Chinese\n- Prefer pnpm')
    expect(save.disabled).toBe(false)
    await act(async () => save.click())
    expect(agentCall).toHaveBeenCalledWith('memory.put', { scope: 'global', text: '- Reply in Chinese\n- Prefer pnpm', version: 'v1' })
    expect(toast.success).toHaveBeenCalledWith('memory.saved')
    expect(textarea.value).toBe('- Reply in Chinese\n- Prefer pnpm\n')

    // The agent changed the file meanwhile: the save is refused and the newer text loads.
    type(textarea, 'stale edit')
    global = file('- Changed by the agent\n', 'v3')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-work-memory-save]')!.click())
    await flush()
    expect(toast.warning).toHaveBeenCalledWith('memory.conflict')
    expect(textarea.value).toBe('- Changed by the agent\n')
  })

  it('lists chosen folders and edits a folder\'s memory in place', async () => {
    agentCall.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
      if (method === 'memory.projects') {
        return [
          { path: '/work/site', name: 'site', exists: true, file: 'CLAUDE.md', size: 2048, hasMemory: true },
          { path: '/work/gone', name: 'gone', exists: false, file: 'AGENTS.md', size: 0, hasMemory: false },
        ]
      }
      if (method === 'memory.get') {
        return params.scope === 'project'
          ? file('# Site\n\n- Tests: pnpm test\n', 'p1', { scope: 'project', path: '/work/site/CLAUDE.md', display: '/work/site/CLAUDE.md', name: 'CLAUDE.md' })
          : file('', 'g0')
      }
      throw new Error(method)
    })
    await act(async () => root.render(createElement(WorkMemorySettings)))
    await flush()
    const rows = [...container.querySelectorAll<HTMLButtonElement>('[data-work-memory-project]')]
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('CLAUDE.md · 2.0 KB'),
      expect.stringContaining('memory.folderMissing'),
    ])
    expect(rows[1].disabled).toBe(true)
    await act(async () => rows[0].click())
    await flush()
    expect(agentCall).toHaveBeenCalledWith('memory.get', { scope: 'project', path: '/work/site' })
    expect(container.querySelector<HTMLTextAreaElement>('[data-work-memory-editor="project"] textarea')?.value).toContain('pnpm test')
  })
})
