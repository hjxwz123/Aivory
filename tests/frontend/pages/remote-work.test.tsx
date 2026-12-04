// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiDevice, ApiDeviceSession } from '@/api/devices'

const { api, state } = vi.hoisted(() => ({
  api: { send: vi.fn() },
  state: { devices: [] as unknown[], online: true, live: null as unknown },
}))

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (values?.name ? `${key}:${values.name}` : key),
    i18n: { language: 'en' },
  }),
}))
vi.mock('@/i18n/work-resources', () => ({}))
vi.mock('@/hooks/use-clipboard', () => ({ useCopy: () => ({ copied: false, copy: vi.fn(async () => true) }) }))
vi.mock('@/components/work/mode-switch', () => ({ ModeSwitch: () => null }))
vi.mock('@/components/chat/markdown', () => ({
  Markdown: ({ content }: { content: string }) => createElement('div', { 'data-markdown': '' }, content),
}))
vi.mock('@/hooks/use-toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/hooks/use-open-settings', () => ({ useOpenSettings: () => vi.fn() }))
vi.mock('@/api/desktop-update', () => ({ desktopDownloadConfig: async () => ({ enabled: true, url: 'https://example.test/download' }) }))
vi.mock('@/store/workspaces', () => {
  const value = { activeId: null, lockedWorkspaceId: null }
  return { useWorkspaces: Object.assign((select: (s: typeof value) => unknown) => select(value), { getState: () => value }) }
})

const device = (overrides: Partial<ApiDevice> = {}): ApiDevice => ({
  id: 'dev-a', name: 'Studio', platform: 'darwin', app_version: '1.0.0', created_at: 1, last_seen_at: 2, session_count: 1, online: true, ...overrides,
})
const row = (overrides: Partial<ApiDeviceSession> = {}): ApiDeviceSession => ({
  id: 's1', title: 'Fix the build', workspace: 'site', scratch: false, running: false, message_count: 2, modified_at: 3, has_view: true, view_rev: 1, synced_at: 4, ...overrides,
})

vi.mock('@/api/devices', () => ({
  devicesApi: {
    list: vi.fn(async () => ({ devices: state.devices })),
    sessions: vi.fn(async (id: string) => ({ device: (state.devices as ApiDevice[]).find((d) => d.id === id), sessions: [row()] })),
    session: vi.fn(async () => ({
      session: row(), online: state.online,
      view: {
        sessionId: 's1', name: 'Fix the build', cwd: '/Users/me/site', scratch: false, running: false, readOnly: false, model: { provider: 'p', id: 'm', name: 'Model M' },
        thinkingLevel: null, permission: 'ask', contextUsage: null,
        messages: [
          { id: 'u', role: 'user', timestamp: '', blocks: [{ kind: 'text', text: 'why does the build fail?' }] },
          { id: 'a', role: 'assistant', timestamp: '', blocks: [{ kind: 'text', text: 'A missing import.' }] },
        ],
      },
      ...(state.live ? { live: state.live } : {}),
    })),
    live: vi.fn(async () => ({ live: state.live })),
    send: (...args: unknown[]) => api.send(...args),
  },
}))

const { default: RemoteWorkRoute } = await import('@/pages/work/RemoteWorkRoute')
const { useRemoteWork } = await import('@/store/remote-work')
const { TooltipProvider } = await import('@/components/ui/tooltip')

let container: HTMLDivElement
let root: Root
let location = ''

function Where() {
  location = useLocation().pathname
  return null
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  api.send.mockReset()
  state.live = null
  useRemoteWork.setState({ devices: [], devicesLoaded: false, devicesFailed: false, sessions: {}, details: {}, active: null })
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function open(path: string) {
  await act(async () => root.render(createElement(TooltipProvider, null,
    createElement(MemoryRouter, { initialEntries: [path] },
      createElement(Where),
      createElement(Routes, null,
        createElement(Route, { path: '/work', element: createElement(RemoteWorkRoute) }),
        createElement(Route, { path: '/work/:deviceId', element: createElement(RemoteWorkRoute) }),
        createElement(Route, { path: '/work/:deviceId/:sessionId', element: createElement(RemoteWorkRoute) }),
      )))))
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}
const textarea = () => container.querySelector('textarea')!
async function typeAndSend(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(textarea(), value)
    textarea().dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
}

describe('remote work on the web', () => {
  it('shows a synced task read-only while its computer is offline', async () => {
    state.devices = [device({ online: false })]
    state.online = false
    await open('/work/dev-a/s1')
    expect(container.textContent).toContain('why does the build fail?')
    expect(container.textContent).toContain('A missing import.')
    expect(container.textContent).toContain('remote.session.offline:Studio')
    expect(textarea().disabled).toBe(true)
  })

  it('relays a message to an online computer and shows it until the mirror catches up', async () => {
    state.devices = [device()]
    state.online = true
    api.send.mockResolvedValue({ ok: true, session_id: 's1' })
    await open('/work/dev-a/s1')
    expect(textarea().disabled).toBe(false)
    await typeAndSend('also run the tests')
    expect(api.send).toHaveBeenCalledWith('dev-a', 'also run the tests', 's1')
    expect(container.textContent).toContain('also run the tests')
  })

  it('follows a running task: streamed step, approvals waiting on the computer and queued messages', async () => {
    state.devices = [device()]
    state.online = true
    state.live = {
      running: true,
      stream: {
        message: { id: 'stream', role: 'assistant', timestamp: '', blocks: [{ kind: 'text', text: 'Adding the styles next' }, { kind: 'toolCall', text: '{}', toolCallId: 't2', toolName: 'bash', summary: 'npx serve .' }] },
        tools: [{ toolCallId: 't2', toolName: 'bash', status: 'running', output: '', summary: 'npx serve .' }],
      },
      approvals: [{ id: 'p1', toolName: 'bash' }],
      queue: { steering: ['add oat latte'], followUp: [] },
    }
    await open('/work/dev-a/s1')
    expect(container.textContent).toContain('Adding the styles next')
    expect(container.textContent).toContain('remote.session.approvals:Studio')
    expect(container.textContent).toContain('add oat latte')
    expect(container.textContent).toContain('remote.session.running')
    expect(textarea().disabled).toBe(false)
  })

  it('starts a new task in an empty folder on the chosen computer', async () => {
    state.devices = [device()]
    api.send.mockResolvedValue({ ok: true, session_id: 'new-task' })
    await open('/work')
    expect(container.querySelector('[data-remote-device-chip]')?.textContent).toContain('Studio')
    expect(container.textContent).toContain('remote.home.emptyFolder')
    await typeAndSend('make a landing page')
    expect(api.send).toHaveBeenCalledWith('dev-a', 'make a landing page', undefined)
    expect(location).toBe('/work/dev-a/new-task')
  })

  it('will not send to an offline computer and explains how to get one', async () => {
    state.devices = [device({ online: false })]
    await open('/work/dev-a')
    expect(textarea().disabled).toBe(true)
    expect(container.textContent).toContain('remote.home.offline:Studio')
  })

  it('points to the desktop app when no computer is signed in', async () => {
    state.devices = []
    await open('/work')
    expect(container.querySelector('[data-remote-empty]')).not.toBeNull()
    expect(container.querySelector('a[href="https://example.test/download"]')).not.toBeNull()
  })
})
