// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkExtension, WorkExtensionsCatalog, WorkMessage, WorkQuestion, WorkSubagentRun, WorkTaskExtensions } from '@/lib/desktop-agent'

const { agentCall, toast, setWorkToolEnabled } = vi.hoisted(() => ({
  agentCall: vi.fn(),
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
  setWorkToolEnabled: vi.fn(),
}))

vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${JSON.stringify(values)}` : key }),
}))
vi.mock('@/hooks/use-toast', () => ({ toast }))
vi.mock('@/hooks/use-open-settings', () => ({ useOpenSettings: () => vi.fn() }))
vi.mock('@/components/chat/markdown', () => ({ Markdown: ({ content }: { content: string }) => createElement('div', { 'data-markdown': true }, content) }))
vi.mock('@/lib/desktop-agent', () => ({
  agentCall,
  AgentError: class AgentError extends Error {
    constructor(readonly code: string, message: string) { super(message) }
  },
}))
vi.mock('@/lib/work-tools', () => ({
  builtinKey: (id: string) => `builtin:${id}`,
  setWorkToolEnabled,
  subscribeWorkTools: () => () => {},
  workToolsSnapshot: () => snapshot,
}))
const snapshot = { catalog: { servers: [], skills: [] }, off: new Set<string>(), loaded: true }

const { AgentError } = await import('@/lib/desktop-agent')
const { TooltipProvider } = await import('@/components/ui/tooltip')
const { WorkQuestionCard } = await import('@/components/work/work-question')
const { TurnOutputs } = await import('@/components/work/work-outputs')
const { WorkExtensionBar } = await import('@/components/work/work-extensions')
const { WorkExtensionsSettings } = await import('@/components/work/work-extensions-settings')

// Dialog bodies fade in with the Web Animations API, which jsdom lacks.
if (typeof Element.prototype.animate !== 'function') {
  Element.prototype.animate = function animate() {
    return { cancel() {}, finish() {}, play() {}, pause() {}, onfinish: null, oncancel: null, finished: Promise.resolve(), addEventListener() {}, removeEventListener() {} } as unknown as Animation
  }
}

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // Dialogs read the layout from a media query.
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  agentCall.mockReset()
  setWorkToolEnabled.mockReset()
  Object.values(toast).forEach((fn) => fn.mockReset())
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

const render = (element: React.ReactElement) => act(async () => root.render(createElement(TooltipProvider, null, element)))
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click() })
function type(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(textarea, value)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const byText = (text: string) => [...document.querySelectorAll('button')].find((button) => button.textContent === text)

describe('extension dialogs on the question card', () => {
  const ask = (item: Partial<WorkQuestion['questions'][number]>): WorkQuestion => ({
    id: 'd1', source: 'extension',
    questions: [{ question: 'Deploy where?', header: '', multiSelect: false, options: [], ...item }],
  })

  it('a choice picks with one click and offers no free text', async () => {
    const onAnswer = vi.fn(async () => {})
    await render(createElement(WorkQuestionCard, { request: ask({ kind: 'select', allowText: false, options: [{ label: 'staging', description: '' }, { label: 'prod', description: '' }] }), onAnswer }))
    expect(container.querySelector('[data-work-question="extension"]')?.getAttribute('aria-label')).toBe('questions.extensionTitle')
    expect(container.querySelector('textarea')).toBeNull()
    // One click answers, so there is only a cancel button.
    expect(container.querySelector('[data-work-question-action="submit"]')).toBeNull()
    expect(container.querySelector('[data-work-question-action="skip"]')?.textContent).toBe('questions.cancel')
    await click(container.querySelector('[data-work-question-option="prod"]'))
    expect(onAnswer).toHaveBeenCalledWith('d1', [{ selected: ['prod'] }])
  })

  it('yes/no shows localized labels and the message, with "no" as the only way out', async () => {
    const onAnswer = vi.fn(async () => {})
    await render(createElement(WorkQuestionCard, { request: ask({ kind: 'confirm', detail: 'Removes 3 files.', allowText: false, options: [{ label: 'yes', description: '' }, { label: 'no', description: '' }] }), onAnswer }))
    expect(container.textContent).toContain('Removes 3 files.')
    expect([...container.querySelectorAll('[data-work-question-option]')].map((node) => node.textContent?.slice(1))).toEqual(['questions.yes', 'questions.no'])
    expect(container.querySelector('[data-work-question-action]')).toBeNull()
    await click(container.querySelector('[data-work-question-option="no"]'))
    expect(onAnswer).toHaveBeenCalledWith('d1', [{ selected: ['no'] }])
  })

  it('an editor starts from its text and sends it exactly, new lines included', async () => {
    const onAnswer = vi.fn(async () => {})
    await render(createElement(WorkQuestionCard, { request: ask({ kind: 'editor', prefill: 'line 1\n', maxText: 64_000 }), onAnswer }))
    const editor = container.querySelector('textarea')!
    expect(editor.value).toBe('line 1\n')
    expect(editor.rows).toBe(8)
    type(editor, '  indented\nline 2\n')
    await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(onAnswer).not.toHaveBeenCalled()
    await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })))
    expect(onAnswer).toHaveBeenCalledWith('d1', [{ selected: [], text: '  indented\nline 2\n' }])
  })

  it('an input can be answered empty', async () => {
    const onAnswer = vi.fn(async () => {})
    await render(createElement(WorkQuestionCard, { request: ask({ kind: 'input', placeholder: 'branch name' }), onAnswer }))
    expect(container.querySelector('textarea')?.placeholder).toBe('branch name')
    await click(container.querySelector('[data-work-question-action="submit"]'))
    expect(onAnswer).toHaveBeenCalledWith('d1', [{ selected: [], text: '' }])
  })
})

describe('subagent card', () => {
  const run: WorkSubagentRun = {
    mode: 'parallel',
    tasks: [
      { agent: 'scout', source: 'builtin', task: 'Find the auth code', status: 'done', steps: [{ tool: 'grep', summary: 'login', status: 'done' }], stepCount: 3, output: '- **Files**: `src/auth.ts`\nmore', error: '', model: 'mock/mock-1', usage: { input: 1200, output: 300, cost: 0, turns: 2 } },
      { agent: 'docs', source: 'project', task: 'Check the docs', status: 'error', steps: [], stepCount: 0, output: '', error: 'Model unavailable', model: '', usage: { input: 0, output: 0, cost: 0, turns: 0 } },
    ],
  }
  const block = { kind: 'toolCall' as const, text: '{}', toolCallId: 'c1', toolName: 'subagent' }
  const steps = [{ type: 'tool' as const, key: 'a:0', block }]

  it('lists each agent with its status, and expands to steps, answer and usage', async () => {
    const result: WorkMessage = { id: 'r1', role: 'tool', timestamp: '', blocks: [], toolCallId: 'c1', toolName: 'subagent', subagent: run }
    await render(createElement(TurnOutputs, { steps, results: { c1: result } }))
    const card = container.querySelector('[data-work-subagent="parallel"]')!
    expect(card.textContent).toContain('outputs.subagentMode.parallel:{"count":2}')
    expect(card.textContent).toContain('outputs.subagentDone:{"done":1,"total":2}')
    const scout = container.querySelector('[data-work-subagent-task="scout"]')!
    expect(scout.getAttribute('data-state')).toBe('done')
    // The preview is the answer's first line as plain text.
    expect(scout.querySelector('button')?.textContent).toContain('Files: src/auth.ts')
    const docs = container.querySelector('[data-work-subagent-task="docs"]')!
    expect(docs.textContent).toContain('outputs.subagentSource.project')
    expect(docs.textContent).toContain('Model unavailable')
    await click(scout.querySelector('button'))
    expect(scout.textContent).toContain('Find the auth code')
    expect(scout.textContent).toContain('outputs.subagentEarlier:{"count":2}')
    expect(scout.querySelector('[data-markdown]')?.textContent).toBe('- **Files**: `src/auth.ts`\nmore')
    expect(scout.textContent).toContain('mock-1')
  })

  it('shows a run in progress from the live stream', async () => {
    const live = { ...run, tasks: [{ ...run.tasks[0], status: 'running' as const, steps: [{ tool: 'read', summary: 'src/auth.ts', status: 'running' as const }], output: '' }] }
    await render(createElement(TurnOutputs, { steps, results: {}, toolOf: () => ({ toolCallId: 'c1', toolName: 'subagent', status: 'running' as const, output: '', summary: '', subagent: live }) }))
    expect(container.querySelector('[data-work-subagent]')?.getAttribute('aria-busy')).toBe('true')
    const row = container.querySelector('[data-work-subagent-task="scout"]')!
    expect(row.getAttribute('data-state')).toBe('running')
    expect(row.textContent).toContain(' · src/auth.ts')
  })
})

const extension = (status: WorkExtension['status'], extra: Partial<WorkExtension> = {}): WorkExtension => ({
  id: `/repo/.pi/extensions/${status}.ts`, scope: 'project', kind: 'file', name: `ext-${status}`, path: `/repo/.pi/extensions/${status}.ts`,
  files: [{ path: `${status}.ts`, size: 120 }], fileCount: 1, size: 120, hash: 'a'.repeat(64), dependencies: false, error: null, status, ...extra,
})

describe('extensions in a task', () => {
  const state = (extra: Partial<WorkTaskExtensions> = {}): WorkTaskExtensions => ({
    enabled: true, loaded: [], pending: [], errors: [], statuses: [], widgets: [], ...extra,
  })

  it('shows status chips, text widgets and load errors; nothing while extensions are off', async () => {
    await render(createElement(WorkExtensionBar, { extensions: { ...state({ statuses: [{ key: 'x', text: 'y' }] }), enabled: false }, running: false, onReload: vi.fn() }))
    expect(container.querySelector('[data-work-extension-bar]')).toBeNull()
    await render(createElement(WorkExtensionBar, {
      extensions: state({ statuses: [{ key: 'build', text: 'Build green' }], widgets: [{ key: 'todo', lines: ['- one', '- two'], placement: 'aboveEditor' }], errors: [{ name: 'lint', message: 'SyntaxError' }] }),
      running: false, onReload: vi.fn(),
    }))
    expect(container.querySelector('[data-work-extension-status="build"]')?.textContent).toBe('Build green')
    expect(container.querySelector('[data-work-extension-widget="todo"]')?.textContent).toBe('- one\n- two')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('extensions.loadFailed:{"name":"lint","message":"SyntaxError"}')
  })

  it('reviews waiting extensions: approving sends the reviewed hash, then the task reloads', async () => {
    const onReload = vi.fn(async () => {})
    agentCall.mockResolvedValue({})
    await render(createElement(WorkExtensionBar, { extensions: state({ pending: [extension('new'), extension('changed', { dependencies: true })] }), running: false, onReload }))
    await click(container.querySelector('[data-work-extension-pending="2"]'))
    const dialog = document.querySelector('[data-work-extension-review]')!
    expect(document.body.textContent).toContain('extensions.warning')
    await click(dialog.querySelector('[data-work-extension="ext-changed"] button[aria-expanded]'))
    expect(dialog.textContent).toContain('extensions.dependencies')
    await click(dialog.querySelector('[data-work-extension-trust="ext-new"]'))
    expect(agentCall).toHaveBeenCalledWith('extensions.trust', { path: '/repo/.pi/extensions/new.ts', hash: 'a'.repeat(64) })
    expect(dialog.querySelector('[data-work-extension="ext-new"]')?.getAttribute('data-state')).toBe('trusted')
    await click(document.querySelector('[data-work-extension-reload]'))
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('a file changed since the review is refused with a clear message', async () => {
    agentCall.mockRejectedValue(new AgentError('extension_changed', 'changed'))
    await render(createElement(WorkExtensionBar, { extensions: state({ pending: [extension('new')] }), running: false, onReload: vi.fn() }))
    await click(container.querySelector('[data-work-extension-pending="1"]'))
    await click(document.querySelector('[data-work-extension-trust="ext-new"]'))
    expect(toast.error).toHaveBeenCalledWith('extensions.changedSinceReview')
    expect(document.querySelector('[data-work-extension="ext-new"]')?.getAttribute('data-state')).toBe('new')
  })
})

describe('extensions settings', () => {
  const catalog = (enabled: boolean): WorkExtensionsCatalog => ({
    enabled,
    extensionsDir: '/home/me/.aivory/agent/extensions',
    agentsDir: '/home/me/.aivory/agent/agents',
    global: [extension('trusted', { scope: 'global', name: 'notify', path: '/home/me/.aivory/agent/extensions/notify.ts' })],
    agents: [
      { name: 'scout', description: 'Fast recon', tools: ['read', 'grep'], model: '', source: 'builtin', file: '' },
      { name: 'worker', description: 'Does the work', tools: null, model: '', source: 'builtin', file: '' },
    ],
    folders: [{ path: '/repo', name: 'repo', extensions: [extension('changed')], agents: [{ name: 'docs', description: 'Docs', tools: null, model: '', source: 'project', file: '/repo/.pi/agents/docs.md' }] }],
  })

  it('switches extensions on, approves and revokes, and lists agents', async () => {
    agentCall.mockImplementation(async (method: string) => method === 'extensions.list' ? catalog(false) : {})
    await render(createElement(WorkExtensionsSettings))
    await flush()
    expect(container.querySelector('[data-work-extensions-global]')?.textContent).toContain('notify')
    expect(container.querySelector('[data-work-extensions-folder="repo"]')?.textContent).toContain('extensions.status.changed')
    expect([...container.querySelectorAll('[data-work-agent]')].map((node) => node.getAttribute('data-work-agent'))).toEqual(['scout', 'worker', 'docs'])
    expect(container.querySelector('[data-work-agent="scout"]')?.textContent).toContain('extensions.agentTools:{"tools":"read, grep"}')
    expect(container.querySelector('[data-work-agents-folder="repo"]')?.textContent).toContain('extensions.folderAgentsHint')

    await click(container.querySelector('[data-work-extensions-switch]'))
    expect(agentCall).toHaveBeenCalledWith('extensions.setEnabled', { enabled: true })
    await click(container.querySelector('[data-work-extension-trust="ext-changed"]'))
    expect(agentCall).toHaveBeenCalledWith('extensions.trust', { path: '/repo/.pi/extensions/changed.ts', hash: 'a'.repeat(64) })
    await click(container.querySelector('[data-work-extension-revoke="notify"]'))
    expect(agentCall).toHaveBeenCalledWith('extensions.revoke', { path: '/home/me/.aivory/agent/extensions/notify.ts' })
    await click(byText('extensions.revealFolder'))
    expect(agentCall).toHaveBeenCalledWith('extensions.reveal', { folder: 'extensions' })

    await click(container.querySelector('[data-work-subagents-switch]'))
    expect(setWorkToolEnabled).toHaveBeenCalledWith('builtin:subagent', false)
  })
})
