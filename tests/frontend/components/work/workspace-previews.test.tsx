// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorkPreviewEvent, WorkPreviewState } from '@/lib/work-preview'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  documents: [] as { name: string; bytes: number }[],
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))
const translate = (key: string, values?: Record<string, unknown>) => values ? `${key} ${Object.values(values).join(' ')}` : key
vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: translate, i18n: { language: 'en' } }),
}))
vi.mock('@/components/work/workspace/workspace-api', () => ({ workspaceCall: mocks.call }))
vi.mock('@/hooks/use-toast', () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }))
vi.mock('@/components/files/document-preview', () => ({
  DocumentPreview: ({ name, data }: { name: string; data: ArrayBuffer }) => {
    mocks.documents.push({ name, bytes: data.byteLength })
    return <div data-testid="document">{name}</div>
  },
}))
vi.mock('@/components/chat/markdown', () => ({
  Markdown: ({ content }: { content: string }) => (
    <div data-testid="markdown">
      <a href="docs/guide.md#setup">guide</a>
      <a href="../../outside.md">outside</a>
      <a href="http://localhost:5173/">dev server</a>
      <a href="https://example.com/" target="_blank" rel="noreferrer">site</a>
      <pre data-testid="markdown-source">{content}</pre>
    </div>
  ),
}))
vi.mock('@/components/html/sandboxed-html-frame', () => ({
  SandboxedHtmlFrame: ({ doc, title }: { doc: string; title: string }) => <iframe data-testid="html" title={title} srcDoc={doc} />,
}))

const [{ default: FilesPanel }, { resolveWorkspaceLink }, { default: WebPreviewPanel }, preview] = await Promise.all([
  import('@/components/work/workspace/files-panel'),
  import('@/components/work/workspace/workspace-links'),
  import('@/components/work/workspace/web-preview-panel'),
  import('@/lib/work-preview'),
])

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.clearAllMocks()
  mocks.documents.length = 0
  preview.resetWorkPreviewForTests()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  delete (window as { aivoryDesktop?: unknown }).aivoryDesktop
})

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
async function click(text: string) {
  const button = Array.from(container.querySelectorAll<HTMLElement>('button, [role="menuitem"], [role="radio"], [role="tab"]'))
    .find((item) => item.textContent?.trim() === text || item.getAttribute('aria-label') === text)
  expect(button, text).toBeDefined()
  await act(async () => button?.click())
}
async function openMenu(label: string) {
  const trigger = container.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(trigger, label).not.toBeNull()
  await act(async () => { trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); trigger?.click() })
}
async function chooseMenuItem(text: string) {
  const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((node) => node.textContent?.trim() === text)
  expect(item, text).toBeDefined()
  await act(async () => item?.click())
}

function files(entries: string[], reads: Record<string, unknown>) {
  mocks.call.mockImplementation(async (_session: string, method: string, params: { path?: string }) => {
    if (method === 'files.list') return { entries: entries.map((path) => ({ path, name: path, kind: 'file' })), truncated: false }
    if (method === 'files.status') return { entries: [] }
    if (method === 'files.read' || method === 'files.document') {
      const value = reads[`${method}:${params.path}`]
      if (value instanceof Error) throw value
      if (value) return value
      throw new Error(`unexpected ${method} ${params.path}`)
    }
    if (method === 'files.open' || method === 'files.reveal') return { ok: true }
    throw new Error(`unexpected ${method}`)
  })
}

describe('rendered files in the workbench', () => {
  it('resolves links inside the workspace only', () => {
    expect(resolveWorkspaceLink('docs/readme.md', 'guide.md#setup')).toBe('docs/guide.md')
    expect(resolveWorkspaceLink('docs/readme.md', './img/a%20b.png?raw=1')).toBe('docs/img/a b.png')
    expect(resolveWorkspaceLink('docs/readme.md', '../src/app.ts')).toBe('src/app.ts')
    expect(resolveWorkspaceLink('readme.md', '../outside.md')).toBeNull()
    for (const href of ['https://example.com', 'mailto:a@b.c', '/etc/passwd', '#top', '', 'javascript:alert(1)']) {
      expect(resolveWorkspaceLink('readme.md', href), href).toBeNull()
    }
  })

  it('renders Markdown with workspace images inline, follows links and keeps the source a click away', async () => {
    files(['README.md'], {
      'files.read:README.md': { kind: 'text', path: 'README.md', size: 60, version: 'v1', text: '# App\n\n![shot](docs/shot.png)\n![remote](https://example.com/x.png)\n' },
      'files.read:docs/shot.png': { kind: 'image', path: 'docs/shot.png', size: 4, mimeType: 'image/png', data: 'iVBO' },
      'files.read:docs/guide.md': { kind: 'text', path: 'docs/guide.md', size: 7, version: 'v2', text: '# Guide' },
    })
    window.aivoryDesktop = { preview: fakeBridge().bridge } as never
    await act(async () => root.render(<TooltipProvider><FilesPanel sessionId="s" revision={0} active /></TooltipProvider>))
    await click('README.md')
    await settle()
    expect(container.querySelector('[data-work-file-rendered="markdown"]')).not.toBeNull()
    await vi.waitFor(() => expect(container.querySelector('[data-testid="markdown-source"]')?.textContent).toContain('![shot](data:image/png;base64,iVBO)'))
    expect(container.querySelector('[data-testid="markdown-source"]')?.textContent).toContain('![remote](https://example.com/x.png)')

    await click('workspace.files.view.source')
    expect(container.querySelector('[data-testid="markdown"]')).toBeNull()
    expect(container.textContent).toContain('# App')
    await click('workspace.files.view.rendered')

    // A local server link goes to the web preview; external links keep their default.
    const requests: string[] = []
    preview.subscribeWorkPreviewRequests(() => requests.push(...preview.takeWorkPreviewRequests()))
    await act(async () => container.querySelector<HTMLAnchorElement>('a[href="http://localhost:5173/"]')?.click())
    expect(requests).toEqual(['http://localhost:5173/'])
    const external = new MouseEvent('click', { bubbles: true, cancelable: true })
    await act(async () => { container.querySelector('a[href="https://example.com/"]')?.dispatchEvent(external) })
    expect(external.defaultPrevented).toBe(false)

    // A link outside the workspace does nothing; a workspace link opens that file.
    const outside = new MouseEvent('click', { bubbles: true, cancelable: true })
    await act(async () => { container.querySelector('a[href="../../outside.md"]')?.dispatchEvent(outside) })
    expect(outside.defaultPrevented).toBe(true)
    await act(async () => container.querySelector<HTMLAnchorElement>('a[href="docs/guide.md#setup"]')?.click())
    await settle()
    expect(mocks.call).toHaveBeenCalledWith('s', 'files.read', { path: 'docs/guide.md', editor: true })
    expect(container.textContent).toContain('docs')
  })

  it('renders PDF and Office files from their bytes, HTML in a sandbox and SVG as an image', async () => {
    files(['report.pdf', 'page.html', 'logo.svg', 'big.pptx'], {
      'files.document:report.pdf': { kind: 'document', path: 'report.pdf', size: 3, data: btoa('PDF') },
      'files.document:big.pptx': { kind: 'too-large', path: 'big.pptx', size: 30_000_000, limit: 20_971_520, unit: 'bytes' },
      'files.read:page.html': { kind: 'text', path: 'page.html', size: 20, version: 'v', text: '<h1>Hi</h1><script>1</script>' },
      'files.read:logo.svg': { kind: 'text', path: 'logo.svg', size: 20, version: 'v', text: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
    })
    await act(async () => root.render(<TooltipProvider><FilesPanel sessionId="s" revision={0} active /></TooltipProvider>))
    await click('report.pdf')
    await settle()
    expect(mocks.call).toHaveBeenCalledWith('s', 'files.document', { path: 'report.pdf' })
    await vi.waitFor(() => expect(container.querySelector('[data-testid="document"]')?.textContent).toBe('report.pdf'))
    expect(mocks.documents.at(-1)).toEqual({ name: 'report.pdf', bytes: 3 })
    expect(container.querySelector('[role="radiogroup"]')).toBeNull()
    expect(container.textContent).not.toContain('workspace.files.edit')

    await click('workspace.back')
    await click('page.html')
    await settle()
    await vi.waitFor(() => expect(container.querySelector<HTMLIFrameElement>('[data-testid="html"]')?.getAttribute('srcdoc')).toContain('<h1>Hi</h1>'))
    await click('workspace.files.view.source')
    expect(container.querySelector('[data-testid="html"]')).toBeNull()

    await click('workspace.back')
    await click('logo.svg')
    await settle()
    const image = container.querySelector<HTMLImageElement>('[data-work-file-rendered="svg"] img')
    expect(image?.getAttribute('src')).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"/>')}`)

    // Too large to render: offered to the default app instead.
    await click('workspace.back')
    await click('big.pptx')
    await settle()
    expect(container.textContent).toContain('workspace.files.tooLarge')
    await click('workspace.files.openDefault')
    expect(mocks.call).toHaveBeenCalledWith('s', 'files.open', { path: 'big.pptx' })
  })

  it('opens a file with the default app or in its folder, and explains refusals', async () => {
    const { AgentError } = await import('@/lib/desktop-agent')
    files(['build.sh'], { 'files.read:build.sh': { kind: 'text', path: 'build.sh', size: 9, version: 'v', text: 'echo hi\n' } })
    await act(async () => root.render(<TooltipProvider><FilesPanel sessionId="s" revision={0} active /></TooltipProvider>))
    await click('build.sh')
    await settle()
    await openMenu('workspace.files.more')
    await chooseMenuItem('workspace.files.reveal')
    expect(mocks.call).toHaveBeenCalledWith('s', 'files.reveal', { path: 'build.sh' })
    mocks.call.mockRejectedValueOnce(new AgentError('runnable_file', 'no'))
    await openMenu('workspace.files.more')
    await chooseMenuItem('workspace.files.openDefault')
    await settle()
    expect(mocks.toastError).toHaveBeenCalledWith('workspace.files.runnable')
  })
})

// ---- Web preview ---------------------------------------------------------------------

function fakeBridge() {
  const listeners = new Set<(event: WorkPreviewEvent) => void>()
  const states = new Map<string, WorkPreviewState>()
  const bridge = {
    open: vi.fn(async (id: string, url: string) => {
      const valid = /^(localhost|https?:)/.test(url)
      const current = states.get(id)
      // Like the main process: a mistyped address leaves a loaded page in place.
      if (!valid && current?.status === 'ready') return { ...current, error: 'address' as const }
      const state: WorkPreviewState = valid
        ? { status: 'loading', url: url.startsWith('http') ? url : `http://${url}/`, title: '', canGoBack: false, canGoForward: false }
        : { status: 'failed', url: '', title: '', canGoBack: false, canGoForward: false, error: 'address' }
      states.set(id, state)
      return state
    }),
    command: vi.fn(async (id: string) => states.get(id) ?? null),
    layout: vi.fn(),
    close: vi.fn(),
    subscribe: vi.fn((listener: (event: WorkPreviewEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }),
  }
  const emit = (event: WorkPreviewEvent) => act(async () => {
    if (event.type === 'state') states.set(event.id, event.state)
    for (const listener of listeners) listener(event)
  })
  return { bridge, emit }
}

describe('web preview panel', () => {
  it('opens pages, follows their state, adds tabs for popups and remembers them per task', async () => {
    const { bridge, emit } = fakeBridge()
    window.aivoryDesktop = { preview: bridge } as never
    await act(async () => root.render(<TooltipProvider><WebPreviewPanel sessionId="task" active /></TooltipProvider>))
    expect(container.textContent).toContain('workspace.preview.emptyTitle')

    await click('localhost:5173')
    const [[first]] = bridge.open.mock.calls
    expect(bridge.open).toHaveBeenCalledWith(first, 'localhost:5173')
    expect(container.querySelector('[data-work-preview-viewport]')?.getAttribute('data-state')).toBe('loading')
    await emit({ type: 'state', id: first, state: { status: 'ready', url: 'http://localhost:5173/', title: 'Vite App', canGoBack: false, canGoForward: false } })
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Vite App')
    expect(container.querySelector<HTMLInputElement>('input[aria-label="workspace.preview.address"]')?.value).toBe('http://localhost:5173/')

    // A popup from the page opens as a new tab; events for unknown pages are ignored.
    await emit({ type: 'popup', id: first, url: 'http://localhost:5173/docs' })
    await emit({ type: 'popup', id: 'someone-else', url: 'http://localhost:9/' })
    await settle()
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2)
    const second = bridge.open.mock.calls.at(-1)?.[0]
    expect(bridge.open).toHaveBeenLastCalledWith(second, 'http://localhost:5173/docs')

    // While loading the page can be stopped; once ready, reloaded. Commands go to the shown page.
    await click('workspace.preview.stop')
    expect(bridge.command).toHaveBeenLastCalledWith(second, 'stop')
    await emit({ type: 'state', id: second!, state: { status: 'ready', url: 'http://localhost:5173/docs', title: '', canGoBack: false, canGoForward: false } })
    await click('workspace.preview.reload')
    expect(bridge.command).toHaveBeenLastCalledWith(second, 'reload')

    // A mistyped address is flagged inline.
    const input = container.querySelector<HTMLInputElement>('input[aria-label="workspace.preview.address"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'react hooks')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => input.form?.requestSubmit())
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(container.textContent).toContain('workspace.preview.failed.address')

    // Closing a tab closes its page; unmounting closes the rest and remembers the addresses.
    await click(`workspace.preview.closePage Vite App`)
    expect(bridge.close).toHaveBeenCalledWith(first)
    await act(async () => root.unmount())
    expect(bridge.close).toHaveBeenCalledWith(second)
    expect(preview.rememberedPreviewPages('task')).toEqual({ pages: ['http://localhost:5173/docs'], active: 0 })

    // Reopening the task's panel restores and reloads the page.
    root = createRoot(container)
    await act(async () => root.render(<TooltipProvider><WebPreviewPanel sessionId="task" active /></TooltipProvider>))
    await settle()
    expect(bridge.open).toHaveBeenLastCalledWith(expect.any(String), 'http://localhost:5173/docs')
  })

  it('takes addresses opened from the conversation, before and after it mounts', async () => {
    const { bridge } = fakeBridge()
    window.aivoryDesktop = { preview: bridge } as never
    preview.requestWorkPreview('http://localhost:3000/')
    await act(async () => root.render(<TooltipProvider><WebPreviewPanel sessionId="t2" active /></TooltipProvider>))
    await settle()
    expect(bridge.open).toHaveBeenCalledWith(expect.any(String), 'http://localhost:3000/')
    await act(async () => preview.requestWorkPreview('http://127.0.0.1:8080/'))
    await settle()
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2)
    expect(bridge.open).toHaveBeenLastCalledWith(expect.any(String), 'http://127.0.0.1:8080/')
  })

  it('is absent without the desktop bridge', async () => {
    await act(async () => root.render(<TooltipProvider><WebPreviewPanel sessionId="t3" active /></TooltipProvider>))
    expect(container.innerHTML).toBe('')
  })
})

describe('local addresses', () => {
  it('recognizes this computer and private networks only', () => {
    for (const href of ['http://localhost:5173/', 'http://127.0.0.1:8000', 'https://app.localhost', 'http://[::1]:3000/', 'http://192.168.1.4',
      'http://10.0.0.2:8080', 'http://172.20.1.1', 'http://printer.local', 'http://0.0.0.0:4000']) {
      expect(preview.isLocalPreviewAddress(href), href).toBe(true)
    }
    for (const href of ['https://example.com', 'http://172.32.0.1', 'http://8.8.8.8', 'file:///etc/hosts', 'http://user:pw@localhost', 'not a url', 'http://192.168.1.999']) {
      expect(preview.isLocalPreviewAddress(href), href).toBe(false)
    }
    expect(preview.previewLabel({ title: '', url: 'http://localhost:5173/docs' }, 'x')).toBe('localhost:5173/docs')
    expect(preview.previewLabel({ title: 'Docs', url: 'http://localhost:5173/docs' }, 'x')).toBe('Docs')
    expect(preview.previewLabel({ title: '', url: '' }, 'New')).toBe('New')
  })
})
