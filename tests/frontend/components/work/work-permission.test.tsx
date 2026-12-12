// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SceneAppearanceContext } from '@/contexts/scene-appearance'
import type { WorkSessionView } from '@/lib/desktop-agent'
import type { HomeScene } from '@/types/settings'

const mocks = vi.hoisted(() => ({
  init: vi.fn(),
  activeId: null as string | null,
  loadWorkspaces: vi.fn(async () => {}),
  loadModels: vi.fn(async () => {}),
  get view(): WorkSessionView {
    return {
      sessionId: 'task', name: 'Test task', path: '', cwd: '/app/task-private', scratch: true,
      model: null, thinkingLevel: null, thinkingLevels: [], running: true, contextUsage: null,
      messages: [], stream: { message: null, tools: [] }, readOnly: false, notice: null,
      permission: 'ask', approvals: [{ id: 'request', toolName: 'bash', details: 'pwd', truncated: false }],
    }
  },
  respondPermission: vi.fn(async () => {}),
  workspaceCall: vi.fn(async () => {}),
  models: [{ provider: 'test', id: 'model', name: 'Test', reasoning: false, contextWindow: 1000 }],
}))

vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/i18n/work-resources', () => ({}))
vi.mock('@/components/work/mode-switch', () => ({ ModeSwitch: () => null }))
vi.mock('@/hooks/use-open-settings', () => ({ useOpenSettings: () => () => {} }))
vi.mock('@/store/workspaces', () => ({
  useWorkspaces: Object.assign(
    (select: (state: { activeId: string | null; lockedWorkspaceId: string | null }) => unknown) =>
      select({ activeId: mocks.activeId, lockedWorkspaceId: null }),
    { getState: () => ({ activeId: mocks.activeId, lockedWorkspaceId: null }) },
  ),
}))
vi.mock('@/components/work/work-transcript', async () => {
  const { inlineMarkdownToHtml } = await import('@/lib/markdown')
  const markdown = [
    '[relative](docs/Report%20draft.md#L20)',
    '[absolute](/app/task-private/src/app.ts:12:3)',
    '[file URL](file:///app/task-private/README.md)',
    '[angle link](<file:///app/task-private/Release notes.md>)',
    '[file and line](README.md:20)',
    '[web](https://example.test/docs)',
    '[anchor](#overview)',
  ].join(' ')
  return { WorkTranscript: () => <div className="prose-aivory" dangerouslySetInnerHTML={{ __html: inlineMarkdownToHtml(markdown) }} /> }
})
vi.mock('@/components/work/workspace/workspace-api', () => ({ workspaceCall: mocks.workspaceCall }))
vi.mock('@/components/chat/markdown', () => ({ Markdown: ({ content }: { content: string }) => content }))
vi.mock('@/lib/desktop-agent', async (load) => ({
  ...await load<typeof import('@/lib/desktop-agent')>(),
  workModeAvailable: () => true,
  rememberMode: () => {},
}))
vi.mock('@/store/ui', () => ({ useUI: {} }))
vi.mock('@/store/work', () => {
  const state = {
    init: mocks.init, loadWorkspaces: mocks.loadWorkspaces, loadModels: mocks.loadModels,
    loadProviders: vi.fn(async () => {}),
    presets: [], presetsLoaded: true, loadPresets: vi.fn(async () => {}),
    models: mocks.models, modelsLoaded: true, providers: [], customProviders: [], workspaces: [], sessions: [],
    views: { task: mocks.view }, streams: {}, notices: {}, errors: {},
    respondPermission: mocks.respondPermission,
    unread: {}, viewing: null as string | null,
    setViewing(id: string | null) { state.viewing = id },
  }
  return {
    PENDING_ID: 'pending-user',
    rememberedModel: () => null,
    rememberModel: () => {},
    useWork: Object.assign((select: (value: typeof state) => unknown) => select(state), { getState: () => state }),
  }
})
const { default: WorkRoute } = await import('@/pages/work/WorkRoute')

describe('work mode permissions and folder selection', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    mocks.activeId = null
    vi.clearAllMocks()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function render(url: string, scene: HomeScene = 'plain') {
    await act(async () => root.render(<SceneAppearanceContext.Provider value={{ scene, dark: false }}><TooltipProvider>
      <MemoryRouter initialEntries={[url]}>
        <Routes><Route path="/work/:sessionId?" element={<WorkRoute />} /><Route path="/" element={<div data-personal-redirect />} /></Routes>
      </MemoryRouter>
    </TooltipProvider></SceneAppearanceContext.Provider>))
  }

  it('updates the work home background and composer with the selected illustration', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    await render('/work', 'pottery')
    expect(container.querySelector('[data-work-home][data-home-scene="pottery"] > canvas[data-scene-art="pottery"]')).not.toBeNull()
    expect(container.querySelector('[data-work-composer] > [data-scene-band="composer"] canvas')).not.toBeNull()
    await render('/work', 'darkroom')
    expect(container.querySelector('[data-work-home] > canvas[data-scene-art="darkroom"]')).not.toBeNull()
    await render('/work')
    expect(container.querySelector('[data-work-home][data-home-scene="plain"]')).not.toBeNull()
    expect(container.querySelector('[data-work-home] canvas')).toBeNull()
  })

  it('keeps the folder and permission chips in the composer toolbar', async () => {
    await render('/work')
    const composer = container.querySelector('[data-work-composer]')!
    const folder = container.querySelector('[aria-label="home.chooseWorkspace"]')!
    const permission = container.querySelector('[aria-label^="permissions.title"]')!
    expect(folder.textContent).toContain('home.noWorkspace')
    expect(composer.contains(folder)).toBe(true)
    expect(composer.contains(permission)).toBe(true)
    expect(folder.compareDocumentPosition(permission) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(container.textContent).not.toContain('home.permissionNotice')
  })

  it('docks a waiting tool above the composer and sends the Allow once decision', async () => {
    await render('/work/task')
    const composer = container.querySelector('[data-work-composer]')!
    const request = container.querySelector('[aria-label="permissions.request"]')!
    expect(request.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(request.textContent).toContain('pwd')
    expect(container.textContent).not.toContain('task-private')
    const action = (name: string) => request.querySelector<HTMLButtonElement>(`[data-work-approval-action="${name}"]`)!
    await act(async () => action('allow').click())
    expect(mocks.respondPermission).toHaveBeenLastCalledWith('task', 'request', { allow: true, scope: 'once' })
    expect(action('session').textContent).toBe('permissions.allowSession.exact')
    await act(async () => action('session').click())
    expect(mocks.respondPermission).toHaveBeenLastCalledWith('task', 'request', { allow: true, scope: 'session' })

    // Denying with instructions: the note goes to the agent; Escape backs out.
    await act(async () => action('explain').click())
    const note = request.querySelector('textarea')!
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(note, 'Use the existing script instead')
      note.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => note.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(mocks.respondPermission).toHaveBeenLastCalledWith('task', 'request', { allow: false, reason: 'Use the existing script instead' })
  })
  it('redirects a direct work URL when an organization workspace is selected', async () => {
    mocks.activeId = 'team'
    await render('/work/task')
    expect(container.querySelector('[data-personal-redirect]')).not.toBeNull()
    expect(container.querySelector('[data-work-session]')).toBeNull()
    expect(mocks.init).not.toHaveBeenCalled()
  })

  it('reveals local reply links through the task bridge without navigating', async () => {
    await render('/work/task')
    const click = async (label: string) => {
      const link = [...container.querySelectorAll('a')].find((anchor) => anchor.textContent === label)!
      expect(link).toBeDefined()
      let intercepted = false
      container.addEventListener('click', (event) => {
        intercepted = event.defaultPrevented
        event.preventDefault()
      }, { once: true })
      await act(async () => { link.click() })
      return intercepted
    }
    for (const label of ['relative', 'absolute', 'file URL', 'angle link', 'file and line']) {
      expect(await click(label), label).toBe(true)
    }
    expect(await click('web')).toBe(false)
    expect(await click('anchor')).toBe(false)
    expect(mocks.workspaceCall.mock.calls).toEqual([
      ['task', 'files.reveal', { path: 'docs/Report%20draft.md#L20', markdownLink: true }],
      ['task', 'files.reveal', { path: '/app/task-private/src/app.ts:12:3', markdownLink: true }],
      ['task', 'files.reveal', { path: 'file:///app/task-private/README.md', markdownLink: true }],
      ['task', 'files.reveal', { path: 'file:///app/task-private/Release%20notes.md', markdownLink: true }],
      ['task', 'files.reveal', { path: 'README.md:20', markdownLink: true }],
    ])
  })

})
