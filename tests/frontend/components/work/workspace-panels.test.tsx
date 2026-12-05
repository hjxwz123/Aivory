// @vitest-environment jsdom
import { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorkEvent } from '@/lib/desktop-agent'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  terminalWrites: vi.fn(),
  terminalOpened: vi.fn(),
}))
const listeners = new Set<(event: WorkEvent) => void>()
const translate = (key: string, values?: { path?: string; index?: number }) => values ? `${key} ${values.path ?? values.index ?? ''}` : key
vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: translate, i18n: { language: 'en' } }),
}))
vi.mock('@/components/work/workspace/workspace-api', () => ({ workspaceCall: mocks.call }))
vi.mock('@/lib/desktop-agent', async (load) => ({
  ...await load<typeof import('@/lib/desktop-agent')>(),
  subscribeAgent(listener: (event: WorkEvent) => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}))
vi.mock('@/components/files/editors/codemirror-editor', () => ({
  default: function MockEditor({ onChange }: { onChange: (value: { bytes: Blob }) => void }) {
    useEffect(() => {
      onChange({ bytes: { text: async () => 'edited' } as Blob })
    }, [onChange])
    return <div data-testid="editor" />
  },
}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    element?: HTMLDivElement
    options = {}
    loadAddon() {}
    onData() {}
    onResize() {}
    open(node: HTMLDivElement) {
      this.element = node
      mocks.terminalOpened()
    }
    write(data: string, done?: () => void) { mocks.terminalWrites(data); done?.() }
    dispose() {}
  },
}))
vi.mock('@/store/theme', () => ({
  useTheme: Object.assign((select: (state: { resolved: 'light' }) => unknown) => select({ resolved: 'light' }), {
    getState: () => ({ resolved: 'light' }),
  }),
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))

const [{ default: WorkspacePanel }, { default: GitPanel }, { default: FilesPanel }, { default: TerminalPanel }] = await Promise.all([
  import('@/components/work/workspace/workspace-panel'),
  import('@/components/work/workspace/git-panel'),
  import('@/components/work/workspace/files-panel'),
  import('@/components/work/workspace/terminal-panel'),
])

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.clearAllMocks()
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width'), addEventListener() {}, removeEventListener() {},
  }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => {
    for (const listener of listeners) listener({ event: 'host.exit', data: { code: 0 } })
    root.unmount()
  })
  container.remove()
  vi.unstubAllGlobals()
})

async function click(text: string) {
  const button = Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.trim() === text || item.getAttribute('aria-label') === text)
  expect(button, text).toBeDefined()
  await act(async () => button?.click())
}

const initialStatus = {
  kind: 'repository', branch: 'main', head: 'hash', upstream: 'origin/main', ahead: 1, behind: 2, truncated: false,
  entries: [{ path: 'note.txt', index: '.', worktree: 'M', conflict: false, untracked: false }],
}
const initialControl = { kind: 'repository', branch: 'main', head: 'hash', scope: '', version: 'version', staged: 0, dirty: true, blocked: null, branches: [{ name: 'main', current: true, occupied: false }] }

describe('desktop workspace panels', () => {
  it('previews a Git diff, sends the version on stage and disables writes while the agent runs', async () => {
    mocks.call.mockImplementation(async (_session: string, method: string) => ({
      'git.status': initialStatus,
      'git.control': initialControl,
      'git.diff': { kind: 'text', patch: '@@ -1 +1 @@\n-old\n+new\n@@ -9 +9 @@\n-a\n+b\n' },
      'git.write': { ok: true },
    }[method]))
    const render = (running: boolean) => act(async () => root.render(<TooltipProvider><GitPanel sessionId="s" revision={0} running={running} /></TooltipProvider>))
    await render(false)
    expect(container.textContent).toContain('↑1 ↓2')
    await click('note.txt')
    expect(container.textContent).toContain('+new')
    await click('workspace.diff.next')
    expect(container.textContent).toContain('1/2')
    await click('workspace.git.stage')
    expect(mocks.call).toHaveBeenCalledWith('s', 'git.write', { action: 'stage', path: 'note.txt', expected: 'version' })
    await click('workspace.back')
    await render(true)
    expect(container.querySelector<HTMLButtonElement>('[aria-label="workspace.git.stageFile note.txt"]')?.disabled).toBe(true)
  })

  it('keeps the editor mounted and shows a version conflict from a file save', async () => {
    const { AgentError } = await import('@/lib/desktop-agent')
    mocks.call.mockImplementation(async (_session: string, method: string) => {
      if (method === 'files.list') return { entries: [{ path: 'note.txt', name: 'note.txt', kind: 'file' }] }
      if (method === 'files.status') return { entries: [{ path: 'note.txt', state: 'modified' }] }
      if (method === 'files.read') return { kind: 'text', path: 'note.txt', text: 'original', version: 'v1', size: 8 }
      throw new AgentError('conflict', 'changed')
    })
    await act(async () => root.render(<TooltipProvider><FilesPanel sessionId="s" revision={0} active /></TooltipProvider>))
    expect(container.querySelector('[title="workspace.files.state.modified"]')?.textContent).toBe('M')
    await click('note.txtM')
    expect(container.textContent).toContain('original')
    await click('workspace.files.edit')
    await vi.waitFor(() => expect(container.querySelector('[data-testid="editor"]')).not.toBeNull())
    await click('settings.save')
    expect(mocks.call).toHaveBeenCalledWith('s', 'files.write', { path: 'note.txt', text: 'edited', version: 'v1' })
    expect(container.textContent).toContain('workspace.files.conflict')
    expect(container.querySelector('[data-testid="editor"]')).not.toBeNull()
  })

  it('replays a terminal once, keeps receiving output while detached and reuses the xterm instance', async () => {
    const terminal = { id: 't', cols: 80, rows: 24, exit: null }
    mocks.call.mockImplementation(async (_session: string, method: string) => {
      if (method === 'terminal.list') return [terminal]
      if (method === 'terminal.attach') return { ...terminal, seq: 2, data: 'snapshot' }
      return { ok: true }
    })
    await act(async () => root.render(<TerminalPanel sessionId="s" revision={0} />))
    expect(mocks.terminalWrites).toHaveBeenCalledWith('snapshot')
    await act(async () => root.render(null))
    for (const listener of listeners) listener({ event: 'terminal.output', data: { sessionId: 's', terminalId: 't', seq: 2, data: 'already replayed' } })
    for (const listener of listeners) listener({ event: 'terminal.output', data: { sessionId: 's', terminalId: 't', seq: 3, data: 'live' } })
    await act(async () => root.render(<TerminalPanel sessionId="s" revision={0} />))
    expect(mocks.terminalOpened).toHaveBeenCalledTimes(1)
    expect(mocks.terminalWrites.mock.calls).toEqual([['snapshot'], ['live']])
    await click('workspace.terminal.close 1')
    expect(mocks.call).toHaveBeenCalledWith('s', 'terminal.close', { terminalId: 't' })
  })

  it('remembers the panel width, switches tabs and refreshes only for events in the selected session', async () => {
    mocks.call.mockImplementation(async (_session: string, method: string) => {
      if (method === 'git.status') return initialStatus
      if (method === 'git.control') return initialControl
      return { entries: [], truncated: false }
    })
    const onTabChange = vi.fn()
    container.getBoundingClientRect = () => ({ width: 1400 }) as DOMRect
    function Harness() {
      const [tab, setTab] = useState<'changes' | 'files' | 'terminal' | 'preview'>('changes')
      return <WorkspacePanel sessionId="s" open running={false} tab={tab} changeCount={1}
        onTabChange={(next) => { onTabChange(next); setTab(next) }} onClose={() => {}} />
    }
    await act(async () => root.render(<TooltipProvider><Harness /></TooltipProvider>))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('workspace.tabs.changes1')
    await click('workspace.tabs.files')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
    expect(onTabChange).toHaveBeenCalledWith('files')
    const tab = container.querySelector('[role="tab"][aria-selected="true"]')
    expect(tab?.textContent).toBe('workspace.tabs.files')
    const panel = document.getElementById(tab?.getAttribute('aria-controls') ?? '')
    expect(panel?.getAttribute('role')).toBe('tabpanel')
    expect(panel?.hidden).toBe(false)
    const separator = container.querySelector('[role="separator"]')
    const before = Number(separator?.getAttribute('aria-valuenow'))
    await act(async () => separator?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    expect(Number(separator?.getAttribute('aria-valuenow'))).toBe(before + 16)
    expect(localStorage.getItem('aivory.work.panelWidth')).toBe(String(before + 16))
    mocks.call.mockClear()
    await act(async () => {
      for (const listener of listeners) listener({ event: 'workspace.changed', data: { sessionId: 'different' } })
      await new Promise((resolve) => setTimeout(resolve, 200))
    })
    expect(mocks.call).not.toHaveBeenCalled()
    await act(async () => {
      for (const listener of listeners) listener({ event: 'workspace.changed', data: { sessionId: 's' } })
      await new Promise((resolve) => setTimeout(resolve, 200))
    })
    expect(mocks.call).toHaveBeenCalledWith('s', 'files.list', { path: '' })
    expect(mocks.call).not.toHaveBeenCalledWith('s', 'git.status')
  })

  it('keeps the conversation wide enough: narrower rows clamp the panel or open it as a sheet', async () => {
    mocks.call.mockImplementation(async (_session: string, method: string) => {
      if (method === 'git.status') return initialStatus
      if (method === 'git.control') return initialControl
      return { entries: [], truncated: false }
    })
    localStorage.setItem('aivory.work.panelWidth', '900')
    // A 1024px window with the sidebar collapsed: the panel docks but shrinks
    // to leave the conversation 520px, without forgetting the chosen width.
    container.getBoundingClientRect = () => ({ width: 1024 }) as DOMRect
    const panel = <TooltipProvider><WorkspacePanel sessionId="s" open running={false} tab="changes" changeCount={0} onTabChange={() => {}} onClose={() => {}} /></TooltipProvider>
    await act(async () => root.render(panel))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
    const separator = container.querySelector('[role="separator"]')
    expect(Number(separator?.getAttribute('aria-valuenow'))).toBe(504)
    expect(Number(separator?.getAttribute('aria-valuemax'))).toBe(504)
    expect(localStorage.getItem('aivory.work.panelWidth')).toBe('900')
    await act(async () => root.unmount())

    // With the sidebar open (744px left), the panel slides over as a sheet.
    root = createRoot(container)
    container.getBoundingClientRect = () => ({ width: 744 }) as DOMRect
    await act(async () => root.render(panel))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
    expect(container.querySelector('[data-work-panel]')).toBeNull()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('workspace.tabs.changes')
  })
})
