// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SettingsDialog from '@/pages/settings/SettingsLayout'
import { useSettingsModal } from '@/store/settings-modal'

vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/store/auth', () => ({
  useAuth: (select: (state: { user: { id: string } }) => unknown) => select({ user: { id: 'member' } }),
}))
vi.mock('@/lib/lazy-preload', () => {
  const Page = () => null
  return { lazyWithPreload: () => Object.assign(Page, { preload: async () => ({ default: Page }) }) }
})

const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo')

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() })
})

afterEach(() => {
  useSettingsModal.getState().close()
  if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollTo', originalScroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
  vi.unstubAllGlobals()
})

it('shows account connectors in conversation settings and hides the tab in desktop work settings', async () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    useSettingsModal.getState().openSettings('connectors')
    await act(async () => root.render(<SettingsDialog />))
    expect(document.querySelector('[data-settings-tab="connectors"]')?.getAttribute('aria-current')).toBe('page')

    await act(async () => root.render(<SettingsDialog inDesktopWork />))
    expect(document.querySelector('[data-settings-tab="connectors"]')).toBeNull()
    expect(document.querySelector('[data-settings-tab="account"]')?.getAttribute('aria-current')).toBe('page')
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
