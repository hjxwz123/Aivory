// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorkSessionView } from '@/lib/desktop-agent'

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
vi.mock('@/components/work/work-transcript', () => ({ WorkTranscript: () => null }))
vi.mock('@/lib/desktop-agent', async (load) => ({
  ...await load<typeof import('@/lib/desktop-agent')>(),
  workModeAvailable: () => true,
  rememberMode: () => {},
}))
vi.mock('@/store/ui', () => ({ useUI: {} }))
vi.mock('@/store/work', () => {
  const state = {
    init: mocks.init, loadWorkspaces: mocks.loadWorkspaces, loadModels: mocks.loadModels,
    models: mocks.models, modelsLoaded: true, workspaces: [],
    views: { task: mocks.view }, streams: {}, notices: {}, errors: {},
    respondPermission: mocks.respondPermission,
  }
  return {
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
  })

  async function render(url: string) {
    await act(async () => root.render(<TooltipProvider>
      <MemoryRouter initialEntries={[url]}>
        <Routes><Route path="/work/:sessionId?" element={<WorkRoute />} /><Route path="/" element={<div data-personal-redirect />} /></Routes>
      </MemoryRouter>
    </TooltipProvider>))
  }

  it('places the folder picker above the input and the permissions picker below it', async () => {
    await render('/work')
    const composer = container.querySelector('[data-work-composer]')!
    const folder = container.querySelector('[aria-label="home.chooseWorkspace"]')!
    const permission = container.querySelector('[aria-label="permissions.title"]')!
    expect(folder.textContent).toContain('home.noWorkspace')
    expect(folder.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(composer.compareDocumentPosition(permission) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(composer.contains(permission)).toBe(false)
    expect(container.textContent).not.toContain('home.permissionNotice')
  })

  it('shows a waiting tool below the composer and sends the Allow once decision', async () => {
    await render('/work/task')
    const composer = container.querySelector('[data-work-composer]')!
    const request = container.querySelector('[aria-label="permissions.request"]')!
    expect(composer.compareDocumentPosition(request) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(request.textContent).toContain('pwd')
    expect(container.textContent).not.toContain('task-private')
    const allow = [...request.querySelectorAll('button')].find((button) => button.textContent === 'permissions.allow')
    await act(async () => allow?.click())
    expect(mocks.respondPermission).toHaveBeenCalledWith('task', 'request', true)
  })
  it('redirects a direct work URL when an organization workspace is selected', async () => {
    mocks.activeId = 'team'
    await render('/work/task')
    expect(container.querySelector('[data-personal-redirect]')).not.toBeNull()
    expect(container.querySelector('[data-work-session]')).toBeNull()
    expect(mocks.init).not.toHaveBeenCalled()
  })

})
