// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/store/auth', () => {
  const state = { user: null, status: 'unauthenticated' }
  const useAuth = Object.assign((select: (value: typeof state) => unknown) => select(state), { getState: () => state, subscribe: () => () => {} })
  return { useAuth }
})
vi.mock('@/lib/lazy-preload', () => {
  const Page = () => null
  return { lazyWithPreload: () => Object.assign(Page, { preload: async () => ({ default: Page }) }) }
})

const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo')

function setDesktop(local: boolean) {
  vi.stubGlobal('aivoryDesktop', { serverBaseUrl: local ? '' : 'https://chat.example/', local, getInfo: async () => ({ version: '1', platform: 'linux' }) })
  Object.defineProperty(window, 'aivoryDesktop', { configurable: true, value: (globalThis as unknown as { aivoryDesktop: unknown }).aivoryDesktop })
}

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() })
})

afterEach(() => {
  if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollTo', originalScroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
  Reflect.deleteProperty(window, 'aivoryDesktop')
  vi.unstubAllGlobals()
})

async function render(node: React.ReactNode) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => root.render(node))
  return { container, unmount: () => { act(() => root.unmount()); container.remove() } }
}

// Local use: a desktop build with no server. Work mode is the whole app.
describe.skipIf(!__AIVORY_DESKTOP_AGENT__)('desktop local use', () => {
  it('is only detected when the desktop bridge says so', async () => {
    setDesktop(false)
    expect((await import('@/lib/desktop')).isLocalDesktop()).toBe(false)
    setDesktop(true)
    expect((await import('@/lib/desktop')).isLocalDesktop()).toBe(true)
  })

  it('keeps settings to this computer: no account, personalization, devices or privacy tabs', async () => {
    setDesktop(true)
    const { normalizeSettingsTab, useSettingsModal } = await import('@/store/settings-modal')
    expect(useSettingsModal.getState().tab).toBe('appearance')
    expect(normalizeSettingsTab('account')).toBe('appearance')
    expect(normalizeSettingsTab('privacy')).toBe('appearance')
    expect(normalizeSettingsTab('models')).toBe('models')
    const { default: SettingsDialog } = await import('@/pages/settings/SettingsLayout')
    useSettingsModal.getState().openSettings('account')
    const view = await render(<SettingsDialog />)
    try {
      const tabs = [...document.querySelectorAll('[data-settings-tab]')].map((tab) => tab.getAttribute('data-settings-tab'))
      expect(tabs).toEqual(['appearance', 'notifications', 'models', 'memory', 'extensions', 'shortcuts', 'about'])
      expect(document.querySelector('[data-settings-tab="appearance"]')?.getAttribute('aria-current')).toBe('page')
    } finally {
      act(() => useSettingsModal.getState().close())
      view.unmount()
    }
  })

  it('shows no chat/work mode switcher', async () => {
    setDesktop(true)
    const { ModeSwitch } = await import('@/components/work/mode-switch')
    const view = await render(<MemoryRouter><ModeSwitch mode="work" /></MemoryRouter>)
    try {
      expect(view.container.innerHTML).toBe('')
    } finally { view.unmount() }
  })

  it('still shows the switcher and account tabs when connected to a server', async () => {
    setDesktop(false)
    const { ModeSwitch } = await import('@/components/work/mode-switch')
    const view = await render(<MemoryRouter><ModeSwitch mode="work" /></MemoryRouter>)
    try {
      expect(view.container.querySelectorAll('button').length).toBeGreaterThan(0)
    } finally { view.unmount() }
    const { normalizeSettingsTab } = await import('@/store/settings-modal')
    expect(normalizeSettingsTab('account')).toBe('account')
  })
})
