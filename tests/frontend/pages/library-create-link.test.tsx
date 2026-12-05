// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { TooltipProvider } from '@/components/ui/tooltip'

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), catalog: { skills: [] as unknown[], prompts: [] as unknown[], mcps: [] as unknown[] } }))
vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}))
vi.mock('@/lib/work-tools-refresh', () => ({ refreshWorkTools: mocks.refresh }))
vi.mock('@/api', async (load) => {
  const actual = await load<typeof import('@/api')>()
  return {
    ...actual,
    libraryApi: {
      ...actual.libraryApi,
      skills: vi.fn(async () => []), prompts: vi.fn(async () => []), mcps: vi.fn(async () => []),
      catalog: vi.fn(async () => mocks.catalog),
    },
  }
})

let root: Root
let host: HTMLDivElement
let location = ''
function Where() { location = useLocation().pathname + useLocation().search; return null }

// Newer Node builds leave jsdom's localStorage undefined without a backing file.
if (typeof localStorage === 'undefined' || typeof localStorage?.getItem !== 'function') {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value) },
    removeItem: (key: string) => { store.delete(key) }, clear: () => store.clear(), key: () => null, length: 0,
  })
}

// jsdom has no Web Animations; dialogs animate their content height.
if (typeof Element.prototype.animate !== 'function') {
  Element.prototype.animate = function animate() {
    return { cancel() {}, finish() {}, play() {}, pause() {}, onfinish: null, oncancel: null, finished: Promise.resolve(), addEventListener() {}, removeEventListener() {} } as unknown as Animation
  }
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as typeof window.matchMedia
  const { useAuth } = await import('@/store/auth')
  useAuth.setState({ user: { id: 'u1', email: 'u1@example.test', name: 'U', role: 'user', status: 'active', permissions: { allow_skills: true, allow_prompts: true, skills: { mode: 'all', ids: [] }, prompts: { mode: 'all', ids: [] } } } as never })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  mocks.refresh.mockClear()
  mocks.catalog = { skills: [], prompts: [], mcps: [] }
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

async function renderAt(path: string) {
  const { default: SkillsPrompts } = await import('@/pages/library/SkillsPrompts')
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <TooltipProvider><Routes><Route path="/skills" element={<><SkillsPrompts /><Where /></>} /></Routes></TooltipProvider>
      </MemoryRouter>,
    )
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

describe('library links from work mode', () => {
  it('opens the new MCP service editor once, then tells work mode to re-sync', async () => {
    await renderAt('/skills?create=mcp')
    expect(document.body.textContent).toContain('library:mcpEditor.newTitle')
    expect(location).toBe('/skills')
    expect(mocks.refresh).toHaveBeenCalled()
  }, 20_000)

  it('opens the new skill editor', async () => {
    await renderAt('/skills?create=skill')
    expect(document.body.textContent).toContain('library:editor.newSkill')
    expect(location).toBe('/skills')
  }, 20_000)
})

describe('library tab order', () => {
  const tabs = () => [...document.querySelectorAll('[role="tab"]')].map((tab) => [tab.textContent, tab.getAttribute('aria-selected')])

  it('shows the public catalog first and opens on it', async () => {
    mocks.catalog = { skills: [{ id: 's1', name: 'Release notes', description: 'Public skill', added: false }], prompts: [], mcps: [] }
    await renderAt('/skills')
    expect(tabs()).toEqual([['library:tabs.catalog', 'true'], ['library:tabs.mine', 'false']])
    expect(document.body.textContent).toContain('Release notes')
  }, 20_000)

  it('opens on the member\'s own items when there is nothing public', async () => {
    await renderAt('/skills')
    expect(tabs()).toEqual([['library:tabs.catalog', 'false'], ['library:tabs.mine', 'true']])
  }, 20_000)
})
