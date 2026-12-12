// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import { OpenWorkFolder } from '@/components/work/open-work-folder'

const { loadWorkspaces } = vi.hoisted(() => ({ loadWorkspaces: vi.fn(async () => {}) }))
vi.mock('@/store/work', () => ({ useWork: { getState: () => ({ loadWorkspaces }) } }))
vi.mock('@/store/auth', () => ({ useAuth: (select: (state: { status: string }) => unknown) => select({ status: 'unauthenticated' }) }))
vi.mock('@/store/workspaces', () => ({ useWorkspaces: { getState: () => ({ activeId: null, lockedWorkspaceId: null }) } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

function CurrentLocation() {
  const location = useLocation()
  return <output>{location.pathname} {location.state?.cwd}</output>
}

it('opens the new task page with the folder received at launch or while running', async () => {
  const pending = ['/projects/First folder']
  const listeners = new Set<() => void>()
  const takeWorkFolder = vi.fn(async () => pending.shift() ?? null)
  const onWorkFolderOpened = (listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  const original = Object.getOwnPropertyDescriptor(window, 'aivoryDesktop')
  Object.defineProperty(window, 'aivoryDesktop', { configurable: true, value: { takeWorkFolder, onWorkFolderOpened } })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/work/existing-task']}><OpenWorkFolder local /><CurrentLocation /></MemoryRouter>))
    expect(container.textContent).toBe('/work /projects/First folder')
    await act(async () => {
      pending.push('/projects/Next folder')
      for (const listener of listeners) listener()
    })
    expect(container.textContent).toBe('/work /projects/Next folder')
    expect(loadWorkspaces).toHaveBeenCalledTimes(2)
  } finally {
    act(() => root.unmount())
    if (original) Object.defineProperty(window, 'aivoryDesktop', original)
    else Reflect.deleteProperty(window, 'aivoryDesktop')
    vi.unstubAllGlobals()
  }
  expect(listeners.size).toBe(0)
})
