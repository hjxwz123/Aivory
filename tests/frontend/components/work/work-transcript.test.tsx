// @vitest-environment jsdom
import { act, createElement, isValidElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiWorkCatalogModel } from '@/api/work-models'
import type { WorkMessage, WorkSessionView, WorkStream, WorkSubagentRun } from '@/lib/desktop-agent'
import { EMPTY_WORK_ACCOUNT, setWorkAccountSnapshot } from '@/lib/work-account-state'

const { copy } = vi.hoisted(() => ({ copy: vi.fn(async () => true) }))

vi.mock('@/store/workspaces', () => ({ useWorkspaces: { getState: () => ({ activeId: null, lockedWorkspaceId: null }) } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({
  i18n: { language: 'en' }, t: (key: string, values?: { credits?: string; count?: number }) => {
    if (key === 'session.usage.calls') return `${key}:${values?.count}`
    return values?.credits === undefined ? key : `${key}:${values.credits}`
  },
}) }))
vi.mock('@/hooks/use-clipboard', () => ({ useCopy: () => ({ copied: false, copy }) }))
const tooltips = vi.hoisted(() => [] as unknown[])
vi.mock('@/components/ui/tooltip', () => ({ Tooltip: ({ children, content }: { children: React.ReactNode; content: unknown }) => { tooltips.push(content); return children } }))
vi.mock('@/components/chat/image-lightbox', () => ({
  ImageLightbox: ({ src, filename }: { src: string; filename?: string }) => createElement('div', { 'data-lightbox': src, 'data-filename': filename }),
}))
vi.mock('@/components/chat/markdown', () => ({
  Markdown: ({ content }: { content: string }) => createElement('div', { 'data-markdown': '' }, content),
}))

const { WorkTranscript } = await import('@/components/work/work-transcript')
const { agentBridge, workModeAvailable } = await import('@/lib/desktop-agent')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setWorkAccountSnapshot(EMPTY_WORK_ACCOUNT)
  delete (window as { aivoryDesktop?: unknown }).aivoryDesktop
})

const base: WorkSessionView = {
  sessionId: 's', name: 'n', path: '', cwd: '/w', model: null, thinkingLevel: null, thinkingLevels: [], running: false,
  contextUsage: null, readOnly: false, notice: null, stream: { message: null, tools: [] },
  messages: [
    { id: 'u', role: 'user', timestamp: '', blocks: [{ kind: 'text', text: 'what is in a.txt?' }] },
    { id: 'a1', role: 'assistant', timestamp: '', blocks: [{ kind: 'toolCall', text: '{"path":"a.txt"}', toolCallId: 't1', toolName: 'read', summary: 'a.txt' }] },
    { id: 'r', role: 'tool', timestamp: '', toolCallId: 't1', toolName: 'read', blocks: [{ kind: 'text', text: 'hello' }] },
    { id: 'a2', role: 'assistant', timestamp: '', blocks: [{ kind: 'text', text: 'It says hello.' }], usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: 0 }, model: 'p/m' },
  ],
}

describe('work transcript', () => {
  it('shows the timestamp, configured model icon, zero credits and copy on previous replies', async () => {
    const model: ApiWorkCatalogModel = {
      id: 'studio-flash', label: 'Hy4 flash', description: '', icon: '🐋', api: 'openai-responses', reasoning: false, thinking_levels: [],
      vision: false, context_window: 128000, max_output_tokens: 8192, free: true, periods: [],
      price: { input: 0, output: 0, cache_read: 0, cache_write: 0 }, base_price: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    }
    setWorkAccountSnapshot({ catalog: null, byId: new Map([[model.id, model]]), loaded: true })
    const timestamp = '2026-11-23T14:21:00.000Z'
    const view: WorkSessionView = { ...base, messages: [
      base.messages[0],
      { ...base.messages[3], timestamp, model: 'aivory/studio-flash' },
      { id: 'u2', role: 'user', timestamp: '', blocks: [{ kind: 'text', text: 'Follow up' }] },
    ] }
    await act(async () => root.render(createElement(WorkTranscript, { view, stream: view.stream })))
    const footer = container.querySelector('[data-work-reply-footer]')!
    expect(footer.previousElementSibling?.textContent).toBe('It says hello.')
    expect(footer.textContent).toContain('🐋Hy4 flash')
    expect(footer.textContent).toContain('account.credits:0')
    expect(footer.querySelector('time')?.dateTime).toBe(timestamp)
    await act(async () => footer.querySelector<HTMLButtonElement>('button[aria-label="session.copy"]')!.click())
    expect(copy).toHaveBeenCalledWith('It says hello.')
    // Token counts sit behind an info button instead of in the footer text.
    expect(footer.textContent).not.toContain('session.tokens')
    const info = footer.querySelector<HTMLButtonElement>('[data-work-reply-usage]')!
    expect(info.getAttribute('aria-label')).toBe('session.usage.label')
    const shown = document.createElement('div')
    await act(async () => {
      createRoot(shown).render(tooltips.filter((content) => isValidElement(content)).at(-1) as React.ReactElement)
    })
    const details = shown.querySelector('[data-work-usage-details]')!
    expect([...details.querySelectorAll('dt')].map((node) => node.textContent))
      .toEqual(['session.usage.input', 'session.usage.cacheRead', 'session.usage.cacheWrite', 'session.usage.output', 'session.usage.total'])
    expect([...details.querySelectorAll('dd')].map((node) => node.textContent)).toEqual(['1', '0', '0', '2', '3'])
  })

  it('counts subagent usage once across live updates, stored results and older transcripts', async () => {
    const assistant: WorkMessage = { ...base.messages[3], id: 'delegate', blocks: [
      { kind: 'toolCall', text: '{}', toolName: 'subagent', toolCallId: 'scout' },
      { kind: 'toolCall', text: '{}', toolName: 'codemode', toolCallId: 'script' },
    ] }
    const run: WorkSubagentRun = { mode: 'single', tasks: [{
      agent: 'scout', source: 'builtin', task: 'Inspect', status: 'done', steps: [], stepCount: 0, output: '', error: '', model: 'aivory/paid',
      usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 3, totalTokens: 20, cost: 0.25, turns: 2 },
    }] }
    const nestedSubagentUsage = { 'script/1': [
      { model: 'custom/free', usage: { input: 7, output: 3, cost: 0.75, turns: 1 } },
      { model: 'aivory/paid', usage: { input: 1, output: 3, cost: 0.25, turns: 1 } },
    ] }
    const stream: WorkStream = { message: null, tools: [
      { toolCallId: 'scout', toolName: 'subagent', status: 'running', output: '', summary: '', subagent: { ...run, tasks: [{
        ...run.tasks[0], status: 'running', usage: { input: 4, output: 1, cost: 0.125, turns: 1 },
      }] } },
      { toolCallId: 'script', toolName: 'codemode', status: 'done', output: '', summary: '', nestedSubagentUsage },
    ] }
    const running = { ...base, running: true, messages: [base.messages[0], assistant] }
    await act(async () => root.render(createElement(WorkTranscript, { view: running, stream })))
    expect(container.querySelector('[data-work-live-usage]')?.textContent).toContain('account.liveUsage:0.375')

    const results: WorkMessage[] = [
      { id: 'r1', role: 'tool', timestamp: '', toolName: 'subagent', toolCallId: 'scout', blocks: [], subagent: run },
      { id: 'r2', role: 'tool', timestamp: '', toolName: 'codemode', toolCallId: 'script', blocks: [], isError: true, nestedSubagentUsage },
    ]
    await act(async () => root.render(createElement(WorkTranscript, { view: { ...running, messages: [...running.messages, ...results] }, stream })))
    expect(container.querySelector('[data-work-live-usage]')?.textContent).toContain('account.liveUsage:0.5')

    const answer = { ...base.messages[3], usage: undefined }
    const finished = { ...base, messages: [...running.messages, ...results, answer] }
    tooltips.length = 0
    await act(async () => root.render(createElement(WorkTranscript, { view: finished, stream: finished.stream })))
    expect(container.querySelector('[data-work-reply-credits]')?.textContent).toContain('account.credits:0.5')
    const details = document.createElement('div')
    const tooltipRoot = createRoot(details)
    await act(async () => tooltipRoot.render(tooltips.filter((content) => isValidElement(content)).at(-1) as React.ReactElement))
    expect([...details.querySelectorAll('[data-work-usage-details] dd')].map((node) => node.textContent)).toEqual(['19', '2', '3', '13', '37'])
    expect(details.textContent).toContain('session.usage.calls:5')
    await act(async () => tooltipRoot.unmount())
  })

  it('shows attached files as chips and the Artifacts and images a turn produced under the answer', async () => {
    const loadFile = vi.fn(async () => ({ mimeType: 'image/png', data: 'iVBORw0KGgo=' }))
    const view: WorkSessionView = { ...base, messages: [
      { id: 'u', role: 'user', timestamp: '', blocks: [{ kind: 'text', text: 'Make a page from this\n\n<attached_files>\n- /Users/me/brief.pdf\n</attached_files>' }] },
      { id: 'a1', role: 'assistant', timestamp: '', blocks: [
        { kind: 'toolCall', text: '{"path":"site"}', toolCallId: 'p1', toolName: 'publish_artifact', summary: 'site' },
        { kind: 'toolCall', text: '{"prompt":"fox"}', toolCallId: 'g1', toolName: 'generate_image', summary: 'fox' },
        { kind: 'toolCall', text: '{"prompt":"make it blue","action":"edit","images":["generated-images/fox.png"]}', toolCallId: 'g2', toolName: 'generate_image', summary: 'make it blue' },
      ] },
      { id: 'r1', role: 'tool', timestamp: '', toolCallId: 'p1', toolName: 'publish_artifact', blocks: [{ kind: 'text', text: 'Published' }],
        artifact: { url: 'https://aivory.test/api/public/web-artifacts/wa_1/', title: 'Launch page', entry: 'index.html', files: 3, size: 2048, folder: 'Artifacts/Launch page (abc123)' } },
      { id: 'r2', role: 'tool', timestamp: '', toolCallId: 'g1', toolName: 'generate_image', blocks: [{ kind: 'text', text: 'Saved' }],
        images: [{ path: 'generated-images/fox.png', mimeType: 'image/png', size: 10 }] },
      { id: 'r3', role: 'tool', timestamp: '', toolCallId: 'g2', toolName: 'generate_image', blocks: [{ kind: 'text', text: 'Edited' }],
        images: [{ path: 'generated-images/fox-2.png', mimeType: 'image/png', size: 10 }] },
      { id: 'a2', role: 'assistant', timestamp: '', blocks: [{ kind: 'text', text: 'Done.' }] },
    ] }
    await act(async () => root.render(createElement(WorkTranscript, { view, stream: view.stream, onLoadFile: loadFile })))
    expect(container.textContent).toContain('Make a page from this')
    expect(container.textContent).not.toContain('attached_files')
    expect(container.querySelector('[data-work-attached-files] li')?.getAttribute('title')).toBe('/Users/me/brief.pdf')
    const card = container.querySelector('[data-work-artifact]')!
    expect(card.textContent).toContain('Launch page')
    expect(card.querySelector<HTMLAnchorElement>('[data-work-artifact-open]')?.href).toBe('https://aivory.test/api/public/web-artifacts/wa_1/')
    expect(loadFile).toHaveBeenCalledWith('generated-images/fox.png')
    expect(container.querySelector('[data-work-generated-image] img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
    // An edit is labelled as one, not as a new generation.
    expect([...container.querySelectorAll('[data-work-tool="generate_image"] button > span.font-medium')].map((node) => node.textContent))
      .toEqual(['session.toolNames.generate_image', 'session.toolNames.edit_image'])
  })

  it('shows what the agent saved to, changed in or removed from memory', async () => {
    const view: WorkSessionView = { ...base, messages: [
      { id: 'u', role: 'user', timestamp: '', blocks: [{ kind: 'text', text: 'Remember: reply in Chinese, and tests use pnpm' }] },
      { id: 'a1', role: 'assistant', timestamp: '', blocks: [
        { kind: 'toolCall', text: '{}', toolCallId: 'm1', toolName: 'memory', summary: 'Reply in Chinese' },
        { kind: 'toolCall', text: '{}', toolCallId: 'm2', toolName: 'memory', summary: 'pnpm' },
        { kind: 'toolCall', text: '{}', toolCallId: 'm3', toolName: 'memory', summary: 'npm' },
      ] },
      { id: 'r1', role: 'tool', timestamp: '', toolCallId: 'm1', toolName: 'memory', blocks: [{ kind: 'text', text: 'Saved' }],
        memory: { scope: 'global', action: 'add', file: '~/.aivory/AGENTS.md', text: 'Reply in Chinese', previous: '' } },
      { id: 'r2', role: 'tool', timestamp: '', toolCallId: 'm2', toolName: 'memory', blocks: [{ kind: 'text', text: 'Updated' }],
        memory: { scope: 'project', action: 'replace', file: 'CLAUDE.md', text: 'Tests: pnpm test', previous: 'Tests: npm test' } },
      { id: 'r3', role: 'tool', timestamp: '', toolCallId: 'm3', toolName: 'memory', isError: true, blocks: [{ kind: 'text', text: 'not found' }] },
      { id: 'a2', role: 'assistant', timestamp: '', blocks: [{ kind: 'text', text: 'Noted.' }] },
    ] }
    await act(async () => root.render(createElement(WorkTranscript, { view, stream: view.stream })))
    const changes = [...container.querySelectorAll('[data-work-memory] [data-work-memory-change]')]
    expect(changes.map((item) => item.getAttribute('data-work-memory-change'))).toEqual(['add', 'replace'])
    expect(changes[0].textContent).toContain('outputs.memoryAdd')
    expect(changes[0].textContent).toContain('outputs.memoryGlobal')
    expect(changes[0].textContent).toContain('Reply in Chinese')
    expect(changes[1].textContent).toContain('outputs.memoryProject')
    expect(changes[1].textContent).toContain('CLAUDE.md')
    expect(changes[1].querySelector('.line-through')?.textContent).toBe('Tests: npm test')
    expect(Boolean(container.querySelector('[data-work-memory-view]'))).toBe(__AIVORY_DESKTOP_AGENT__)
  })

  it('shows the completed process and elapsed time in a compact expandable row', async () => {
    const view = { ...base, messages: base.messages.map((message, index) => ({
      ...message, timestamp: new Date(Date.UTC(2026, 10, 23, 14, 21, index * 3)).toISOString(),
    })) }
    await act(async () => root.render(createElement(WorkTranscript, { view, stream: view.stream })))
    expect(container.textContent).toContain('what is in a.txt?')
    expect(container.querySelector('[data-markdown]')?.textContent).toBe('It says hello.')
    expect(container.querySelector('[data-work-tool]')?.closest('[inert]')).not.toBeNull()
    const log = container.querySelector('[data-work-log]')!
    const toggle = log.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
    expect(toggle.textContent?.replace('session.log.done', '').trim()).toBe('9.0s')
    expect(log.className).not.toMatch(/\bbg-/)
    expect(toggle.className).not.toMatch(/\bbg-/)
    await act(async () => toggle.click())
    const row = container.querySelector('[data-work-tool="read"]')!
    expect(row.getAttribute('data-state')).toBe('done')
    expect(row.textContent).toContain('a.txt')
    expect(row.closest('[inert]')).toBeNull()
    const details = row.querySelector('button')!
    await act(async () => details.click())
    expect(details.getAttribute('aria-expanded')).toBe('true')
    // A read shows what came back; its arguments are already in the row.
    expect(Array.from(row.querySelectorAll('pre'), (body) => body.textContent?.trim())).toEqual(['hello'])
  })

  it('summarizes the files a finished turn edited and opens the changes panel', async () => {
    const patch = '--- a.txt\n+++ a.txt\n@@ -1,2 +1,2 @@\n-old\n+new\n same\n'
    const view: WorkSessionView = {
      ...base,
      messages: [
        base.messages[0],
        { id: 'a1', role: 'assistant', timestamp: '', blocks: [{ kind: 'toolCall', text: '{"path":"src/a.txt","oldText":"old","newText":"new"}', toolCallId: 't1', toolName: 'edit', summary: 'src/a.txt' }] },
        { id: 'r', role: 'tool', timestamp: '', toolCallId: 't1', toolName: 'edit', blocks: [{ kind: 'text', text: 'Edited' }], patch },
        { id: 'a2', role: 'assistant', timestamp: '', blocks: [{ kind: 'text', text: 'Done.' }] },
      ],
    }
    const onOpenChanges = vi.fn()
    await act(async () => root.render(createElement(WorkTranscript, { view, stream: view.stream, onOpenChanges })))
    const summary = container.querySelector('[data-work-changes]')!
    expect(summary.textContent).toContain('session.changes.title')
    expect(summary.textContent).toContain('a.txt')
    expect(summary.textContent).toContain('+1')
    expect(summary.textContent).toContain('−1')
    const view_ = Array.from(summary.querySelectorAll('button')).find((button) => button.textContent === 'session.changes.view')
    await act(async () => view_?.click())
    expect(onOpenChanges).toHaveBeenCalledOnce()
  })

  it('shows a codemode script with the calls it made, live and once finished', async () => {
    const code = 'const [a, b] = await Promise.all([tools.read({ path: "a.txt" }), tools.bash({ command: "ls" })])\nreturn a'
    const call = { kind: 'toolCall' as const, text: JSON.stringify({ code }), toolCallId: 'c1', toolName: 'codemode', summary: 'const [a, b] = …' }
    const running: WorkSessionView = { ...base, running: true, messages: [base.messages[0], { id: 'a1', role: 'assistant', timestamp: '', blocks: [call] }] }
    const stream = { message: null, tools: [{ toolCallId: 'c1', toolName: 'codemode', status: 'running' as const, output: '', summary: call.summary,
      calls: [{ id: 'c1/1', toolName: 'read', status: 'done' as const, summary: 'a.txt' }, { id: 'c1/2', toolName: 'bash', status: 'running' as const, summary: 'ls' }] }] }
    await act(async () => root.render(createElement(WorkTranscript, { view: running, stream })))
    const row = container.querySelector('[data-work-tool="codemode"]')!
    expect(row.querySelector('button > span.font-medium')?.textContent).toBe('session.toolNames.codemode')
    await act(async () => row.querySelector('button')!.click())
    expect(row.querySelector('[data-work-script] pre')?.textContent).toBe(code)
    expect([...row.querySelectorAll('[data-work-script-call]')].map((item) => [item.getAttribute('data-work-script-call'), item.getAttribute('data-state')]))
      .toEqual([['read', 'done'], ['bash', 'running']])

    const finished: WorkSessionView = { ...base, messages: [
      base.messages[0],
      { id: 'a1', role: 'assistant', timestamp: '', blocks: [call] },
      { id: 'r1', role: 'tool', timestamp: '', toolCallId: 'c1', toolName: 'codemode', blocks: [{ kind: 'text', text: 'Script completed' }],
        calls: [{ id: 'c1/1', toolName: 'read', status: 'done', summary: 'a.txt' }, { id: 'c1/2', toolName: 'bash', status: 'error', summary: 'ls', error: 'Tool execution was not approved.' }], callsIncomplete: true },
      { id: 'a2', role: 'assistant', timestamp: '', blocks: [{ kind: 'text', text: 'Done.' }] },
    ] }
    await act(async () => root.render(createElement(WorkTranscript, { view: finished, stream: finished.stream })))
    const log = container.querySelector<HTMLButtonElement>('[data-work-log] button[aria-expanded="false"]')
    if (log) await act(async () => log.click())
    const done = container.querySelector('[data-work-tool="codemode"]')!
    const toggle = done.querySelector('button')!
    if (toggle.getAttribute('aria-expanded') === 'false') await act(async () => toggle.click())
    const failed = done.querySelector('[data-work-script-call="bash"]')!
    expect(failed.getAttribute('data-state')).toBe('error')
    expect(failed.textContent).toContain('Tool execution was not approved.')
    expect(done.textContent).toContain('session.scriptCallsIncomplete')
    expect(done.textContent).toContain('Script completed')
  })

  it('keeps the process open and marks a running tool while the agent works', async () => {
    const running: WorkSessionView = { ...base, running: true, messages: base.messages.slice(0, 2) }
    const stream = { message: null, tools: [{ toolCallId: 't1', toolName: 'read', status: 'running' as const, output: '', summary: 'a.txt' }] }
    await act(async () => root.render(createElement(WorkTranscript, { view: running, stream })))
    expect(container.querySelector('[data-work-tool="read"]')?.getAttribute('data-state')).toBe('running')
  })
  it('offers sibling navigation and replay without removing the failed response', async () => {
    const view: WorkSessionView = {
      ...base,
      branches: { u: { index: 0, siblings: ['u', 'sibling'] } },
      retry: { userId: 'u', status: 'error', error: 'provider unavailable' },
    }
    const onSwitchBranch = vi.fn()
    const onRetry = vi.fn()
    await act(async () => root.render(createElement(WorkTranscript, { view, stream: view.stream, onSwitchBranch, onRetry })))
    const next = container.querySelector<HTMLButtonElement>('[aria-label="chat:actions.nextBranch"]')
    expect(next).not.toBeNull()
    await act(async () => next?.click())
    expect(onSwitchBranch).toHaveBeenCalledWith('sibling')
    const retry = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'session.retryRequest')
    await act(async () => retry?.click())
    expect(onRetry).toHaveBeenCalledOnce()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('provider unavailable')
    expect(container.querySelector('[data-work-connection-error]')).toBeNull()
  })

  it('says plainly that the server could not be reached, with the raw error under details', async () => {
    const raw = 'Request timed out.: Connect Timeout Error (attempted addresses: 104.21.41.163:443, timeout: 10000ms) (UND_ERR_CONNECT_TIMEOUT)'
    const view: WorkSessionView = { ...base, retry: { userId: 'u', status: 'error', error: raw } }
    await act(async () => root.render(createElement(WorkTranscript, { view, stream: view.stream, onRetry: vi.fn() })))
    const alert = container.querySelector('[data-work-connection-error]')
    expect(alert?.querySelector('p')?.textContent).toBe('session.connectionError')
    expect(alert?.querySelector('details summary')?.textContent).toBe('session.errorDetails')
    expect(alert?.querySelector('details > p')?.textContent).toBe(raw)
  })

  it('explains a legacy relay rejection and preserves its original error', async () => {
    const raw = 'aivory API error (401): {"code":"authentication_error","message":"The Aivory work request could not be verified.","type":"authentication_error"}'
    const view: WorkSessionView = { ...base, retry: { userId: 'u', status: 'error', error: raw } }
    await act(async () => root.render(createElement(WorkTranscript, { view, stream: view.stream })))
    const alert = container.querySelector('[role="alert"]')
    expect(alert?.querySelector('p')?.textContent).toBe('session.legacyWorkProofError')
    expect(alert?.querySelector('details > p')?.textContent).toBe(raw)
  })

  it('offers to resume a task with progress and keeps its tool output visible while resuming', async () => {
    const failed = { ...base.messages[3], stopReason: 'error', error: 'provider unavailable' }
    const view: WorkSessionView = {
      ...base, messages: [...base.messages.slice(0, 3), failed],
      retry: { userId: 'u', status: 'error', resumable: true, error: failed.error },
    }
    const onRetry = vi.fn()
    await act(async () => root.render(createElement(WorkTranscript, { view, stream: view.stream, onRetry })))
    const resume = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'session.resumeTask')
    expect(resume).toBeDefined()
    await act(async () => resume?.click())
    expect(onRetry).toHaveBeenCalledOnce()
    await act(async () => root.render(createElement(WorkTranscript, { view: { ...view, running: true, retry: null }, stream: view.stream, onRetry })))
    expect(container.querySelector('[data-work-tool="read"]')?.getAttribute('data-state')).toBe('done')
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('groups added instructions with the original task and leaves later requests in separate turns', async () => {
    const added = { ...base.messages[0], id: 'steered', steering: true, blocks: [{ kind: 'text' as const, text: 'Include the file name' }] }
    const view: WorkSessionView = {
      ...base, messages: [...base.messages.slice(0, 3), added, base.messages[3]],
      branches: { [added.id]: { siblings: ['older', added.id], index: 1 } },
      retry: { userId: added.id, status: 'error', resumable: true },
    }
    const onRetry = vi.fn()
    const onSwitchBranch = vi.fn()
    const render = (next: WorkSessionView) => act(async () => root.render(createElement(WorkTranscript, { view: next, stream: next.stream, onRetry, onSwitchBranch })))
    await render(view)
    const [task] = container.querySelectorAll('[data-work-turn]')
    expect(container.querySelectorAll('[data-work-turn]')).toHaveLength(1)
    const instruction = task.querySelector('[data-work-added-instruction]')!
    expect(instruction.textContent).toContain('Include the file name')
    expect(instruction.textContent).toContain('work:session.addedInstruction')
    await act(async () => instruction.querySelector<HTMLButtonElement>('[aria-label="chat:actions.prevBranch"]')?.click())
    expect(onSwitchBranch).toHaveBeenCalledWith('older')
    expect(task.querySelectorAll('[data-work-reply-footer]')).toHaveLength(1)
    const resume = Array.from(task.querySelectorAll('button')).find((button) => button.textContent === 'session.resumeTask')
    await act(async () => resume?.click())
    expect(onRetry).toHaveBeenCalledOnce()

    await render({ ...view, retry: null, messages: [...view.messages, { ...base.messages[0], id: 'next' }] })
    expect(container.querySelectorAll('[data-work-turn]')).toHaveLength(2)
  })

  it('forks from one of the user\'s messages, but not while the agent works', async () => {
    const onFork = vi.fn()
    await act(async () => root.render(createElement(WorkTranscript, { view: base, stream: base.stream, onFork })))
    const fork = container.querySelector<HTMLButtonElement>('[data-work-user-fork]')!
    expect(fork.getAttribute('aria-label')).toBe('work:session.forkHere')
    await act(async () => fork.click())
    expect(onFork).toHaveBeenCalledWith('u')
    await act(async () => root.render(createElement(WorkTranscript, { view: { ...base, running: true }, stream: base.stream, onFork })))
    expect(container.querySelector<HTMLButtonElement>('[data-work-user-fork]')!.disabled).toBe(true)
    await act(async () => root.render(createElement(WorkTranscript, { view: base, stream: base.stream })))
    expect(container.querySelector('[data-work-user-fork]')).toBeNull()
  })

})

describe('work mode gating', () => {
  it('makes the local bridge available only in the desktop build', () => {
    const bridge = { call: vi.fn(), subscribe: vi.fn() }
    ;(window as { aivoryDesktop?: unknown }).aivoryDesktop = { agent: bridge }
    const desktop = process.env.VITE_AIVORY_DESKTOP === 'true'
    expect(__AIVORY_DESKTOP_AGENT__).toBe(desktop)
    expect(workModeAvailable()).toBe(desktop)
    expect(agentBridge()).toBe(desktop ? bridge : null)
  })

  it('loads earlier user images on demand and opens the full image', async () => {
    const onLoadImage = vi.fn(async () => ({ mimeType: 'image/jpeg', data: 'QUJD' }))
    const view: WorkSessionView = { ...base, messages: [
      { id: 'u-img', role: 'user', timestamp: '', blocks: [{ kind: 'text', text: 'see' }, { kind: 'image', text: '', mimeType: 'image/jpeg' }] },
    ] }
    await act(async () => root.render(createElement(WorkTranscript, { view, stream: base.stream, onLoadImage })))
    expect(onLoadImage).toHaveBeenCalledWith('u-img', 0)
    const tile = container.querySelector<HTMLButtonElement>('[data-work-image]')!
    await act(async () => tile.click())
    expect(onLoadImage).toHaveBeenCalledTimes(2)
    const lightbox = container.querySelector('[data-lightbox]')!
    expect(lightbox.getAttribute('data-lightbox')).toBe('data:image/jpeg;base64,QUJD')
    expect(lightbox.getAttribute('data-filename')).toBe('image-1.jpg')
  })

  it('shows a just-sent image from its own data without asking the host', async () => {
    const onLoadImage = vi.fn()
    const view: WorkSessionView = { ...base, messages: [
      { id: 'pending-user', role: 'user', timestamp: '', blocks: [{ kind: 'text', text: 'x' }, { kind: 'image', text: '', mimeType: 'image/png', data: 'AAAA' }] },
    ] }
    await act(async () => root.render(createElement(WorkTranscript, { view, stream: base.stream, onLoadImage })))
    expect(container.querySelector('[data-work-image] img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA')
    expect(onLoadImage).not.toHaveBeenCalled()
  })
})
