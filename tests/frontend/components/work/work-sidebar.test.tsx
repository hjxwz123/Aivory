// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ApiDevice, ApiDeviceSession } from '@/api/devices'
import type { WorkSessionRow } from '@/lib/desktop-agent'
import { TooltipProvider } from '@/components/ui/tooltip'
import WorkSidebar from '@/components/work/work-sidebar'
import RemoteWorkSidebar from '@/components/work/remote-work-sidebar'

const { local, remote } = vi.hoisted(() => ({
  local: { sessions: [] as WorkSessionRow[], sessionsLoaded: true, unread: {} as Record<string, true>, views: {} as Record<string, { runStartedAt?: number }>, init: vi.fn(), loadSessions: vi.fn(async () => {}) },
  remote: { devices: [] as ApiDevice[], devicesLoaded: true, devicesFailed: false, sessions: {} as Record<string, ApiDeviceSession[]>,
    unread: {} as Record<string, true>, loadDevices: vi.fn(async () => {}), loadSessions: vi.fn(async () => {}) },
}))
vi.mock('@/store/work', () => ({ useWork: Object.assign((select: (s: typeof local) => unknown) => select(local), { getState: () => local }) }))
vi.mock('@/store/remote-work', () => ({
  useRemoteWork: Object.assign((select: (s: typeof remote) => unknown) => select(remote), { getState: () => remote }),
  detailKey: (deviceId: string, sessionId: string) => `${deviceId}\u0000${sessionId}`,
  listenForDeviceUpdates: vi.fn(),
}))
vi.mock('@/components/sidebar/sidebar', () => ({
  SidebarNavItem: ({ label, to, active }: { label: string; to?: string; active?: boolean }) =>
    to ? <a href={to} aria-current={active ? 'page' : undefined}>{label}</a> : null,
}))
vi.mock('@/components/work/mode-switch', () => ({ ModeSwitch: () => null }))
vi.mock('@/hooks/use-open-settings', () => ({ useOpenSettings: () => vi.fn() }))
vi.mock('@/i18n/work-resources', () => ({}))
vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}))

function session(id: string, modified: number, scratch: boolean): WorkSessionRow {
  return {
    id, title: id, path: '', cwd: scratch ? '/private/scratch' : '/projects/site', scratch,
    created: new Date(0).toISOString(), modified: new Date(modified).toISOString(), messageCount: 1, open: false, running: false,
  }
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function render(sidebar: ReactNode, path: string) {
  await act(async () => root.render(<TooltipProvider><MemoryRouter key={path} initialEntries={[path]}>{sidebar}</MemoryRouter></TooltipProvider>))
}

it('lists local standalone tasks after folders, even with a saved collapsed folderless group', async () => {
  localStorage.setItem('aivory.work.sidebar.collapsed', '[""]')
  local.sessions = [session('older', 10, true), session('nested', 20, false), session('recent', 30, true)]
  await render(<WorkSidebar collapsed={false} />, '/work/recent')

  const folder = container.querySelector('section[aria-label="site"]')!
  const recent = container.querySelector('a[href="/work/recent"]')!
  const older = container.querySelector('a[href="/work/older"]')!
  expect(recent.parentElement?.parentElement).toBe(folder.parentElement)
  expect(older.parentElement?.parentElement).toBe(folder.parentElement)
  expect(recent.getAttribute('aria-current')).toBe('page')
  expect(container.textContent).not.toContain('home.noWorkspace')
  expect([...container.querySelectorAll('.overflow-y-auto a')].map((row) => row.getAttribute('href'))).toEqual(['/work/nested', '/work/recent', '/work/older'])

  const trigger = folder.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  const tasks = document.getElementById(trigger.getAttribute('aria-controls')!)!
  const nested = tasks.querySelector('a[href="/work/nested"]')!
  expect(nested).not.toBeNull()

  await act(async () => trigger.click())
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(tasks.getAttribute('aria-hidden')).toBe('true')
  expect(tasks.hasAttribute('inert')).toBe(true)
  expect(tasks.contains(nested)).toBe(true)
  expect(localStorage.getItem('aivory.work.sidebar.collapsed')).toBe('["","/projects/site"]')

  await act(async () => tasks.dispatchEvent(new Event('transitionend', { bubbles: true })))
  expect(folder.querySelector('a')).toBeNull()
  expect(container.contains(recent)).toBe(true)

  await act(async () => trigger.click())
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  expect(tasks.hasAttribute('inert')).toBe(false)
  expect(tasks.querySelector('a[href="/work/nested"]')).not.toBeNull()
})

it('lists mirrored standalone tasks after their device folders', async () => {
  remote.devices = [{ id: 'studio', name: 'Studio', platform: 'darwin', app_version: '1.0.0', created_at: 1, last_seen_at: 2, session_count: 3, online: true }]
  remote.sessions = { studio: [session('recent', 30, true), session('nested', 20, false), session('older', 10, true)].map((row) => ({
    id: row.id, title: row.title, workspace: row.scratch ? '' : 'site', scratch: Boolean(row.scratch), running: false,
    message_count: row.messageCount, modified_at: Date.parse(row.modified), has_view: true, view_rev: 1, synced_at: 1,
  })) }
  function SidebarWithSearch() {
    const [query, setQuery] = useState('')
    return <RemoteWorkSidebar collapsed={false} search={{ value: query, onChange: setQuery }} />
  }
  await render(<SidebarWithSearch />, '/work/studio/recent')

  const device = container.querySelector('[data-remote-device="studio"]')!
  const recent = device.querySelector('a[href="/work/studio/recent"]')!
  const folderTrigger = device.querySelector<HTMLButtonElement>('button[title="site"]')!
  const folder = document.getElementById(folderTrigger.getAttribute('aria-controls')!)!
  expect(folder.contains(recent)).toBe(false)
  expect(folder.querySelector('a[href="/work/studio/nested"]')).not.toBeNull()
  expect(folderTrigger.textContent).toContain('site')
  expect(recent.getAttribute('aria-current')).toBe('page')
  expect(device.textContent).not.toContain('home.noWorkspace')
  expect([...device.querySelectorAll('a')].map((row) => row.getAttribute('href'))).toEqual([
    '/work/studio/nested', '/work/studio/recent', '/work/studio/older',
  ])

  await act(async () => folderTrigger.click())
  expect(folderTrigger.getAttribute('aria-expanded')).toBe('false')
  expect(folder.hasAttribute('inert')).toBe(true)
  expect(recent.closest('[inert]')).toBeNull()

  const deviceTrigger = device.querySelector<HTMLButtonElement>('button[aria-label="remote.collapse"]')!
  const tasks = document.getElementById(deviceTrigger.getAttribute('aria-controls')!)!
  await act(async () => deviceTrigger.click())
  expect(deviceTrigger.getAttribute('aria-expanded')).toBe('false')
  expect(tasks.hasAttribute('inert')).toBe(true)

  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setValue.call(search, 'nested')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(tasks.hasAttribute('inert')).toBe(false)
  expect(tasks.querySelector('a[href="/work/studio/nested"]')?.closest('[inert]')).toBeNull()
  await act(async () => deviceTrigger.click())
  expect(tasks.hasAttribute('inert')).toBe(true)
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="sidebar.clearSearch"]')!.click())
  expect(tasks.hasAttribute('inert')).toBe(true)

  await render(<RemoteWorkSidebar collapsed={false} />, '/work/studio/nested')
  const reopenedDevice = container.querySelector<HTMLButtonElement>('[data-remote-device="studio"] button[aria-expanded]')!
  expect(reopenedDevice.getAttribute('aria-expanded')).toBe('false')
  await act(async () => reopenedDevice.click())
  const reopenedFolder = container.querySelector<HTMLButtonElement>('button[title="site"]')!
  expect(reopenedFolder.getAttribute('aria-expanded')).toBe('false')
  await act(async () => reopenedFolder.click())
  expect(container.querySelector('[aria-current="page"][href="/work/studio/nested"]')?.closest('[inert]')).toBeNull()
})

it('shows an active local library link only in the desktop work sidebar', async () => {
  await render(<WorkSidebar collapsed />, '/work/tools')
  expect(container.querySelector('a[href="/work/tools"]')?.getAttribute('aria-current')).toBe('page')
  await render(<RemoteWorkSidebar collapsed />, '/work')
  expect(container.textContent).not.toContain('library.title')
})

it('shows a spinner for running tasks and a bold title with a dot for unread ones', async () => {
  local.sessions = [{ ...session('busy', 30, true), running: true }, session('done', 20, true), session('seen', 10, true)]
  local.unread = { done: true }
  await render(<WorkSidebar collapsed={false} />, '/work/seen')
  const busy = container.querySelector('a[href="/work/busy"]')!
  const done = container.querySelector('a[href="/work/done"]')!
  expect(busy.querySelector('[role="status"] .animate-spin')).not.toBeNull()
  expect(done.querySelector('[data-work-unread]')).not.toBeNull()
  expect(done.querySelector('.font-semibold')?.textContent).toBe('done')
  expect(container.querySelector('a[href="/work/seen"] [data-work-unread]')).toBeNull()
  local.unread = {}

  remote.devices = [{ id: 'studio', name: 'Studio', platform: 'darwin', app_version: '1.0.0', created_at: 1, last_seen_at: 2, session_count: 2, online: true }]
  const row = (id: string, running: boolean): ApiDeviceSession => ({
    id, title: id, workspace: '', scratch: true, running, message_count: 1, modified_at: 1, has_view: true, view_rev: 1, synced_at: 1,
  })
  remote.sessions = { studio: [row('busy', true), row('done', false)] }
  remote.unread = { 'studio\u0000done': true }
  await render(<RemoteWorkSidebar collapsed={false} />, '/work/studio')
  expect(container.querySelector('a[href="/work/studio/busy"] [role="status"] .animate-spin')).not.toBeNull()
  const remoteDone = container.querySelector('a[href="/work/studio/done"]')!
  expect(remoteDone.querySelector('[data-work-unread]')).not.toBeNull()
  expect(remoteDone.querySelector('.font-semibold')?.textContent).toBe('done')
  remote.unread = {}
})
