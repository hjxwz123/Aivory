// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiDevice, ApiDeviceSession } from '@/api/devices'

const { calls, gates } = vi.hoisted(() => ({
  calls: [] as string[],
  gates: [] as Array<() => void>,
}))

const device = (overrides: Partial<ApiDevice> = {}): ApiDevice => ({
  id: 'dev-a', name: 'Studio', platform: 'darwin', app_version: '1.0.0', created_at: 1, last_seen_at: 2, session_count: 1, online: true, ...overrides,
})
const session = (overrides: Partial<ApiDeviceSession> = {}): ApiDeviceSession => ({
  id: 's1', title: 'Task', workspace: 'site', scratch: false, running: false, message_count: 2, modified_at: 3, has_view: true, view_rev: 1, synced_at: 4, ...overrides,
})

vi.mock('@/api/devices', () => ({
  devicesApi: {
    list: vi.fn(async () => { calls.push('list'); return { devices: [device()] } }),
    sessions: vi.fn(async (id: string) => { calls.push(`sessions:${id}`); return { device: device({ id }), sessions: [session()] } }),
    session: vi.fn(async (id: string, sid: string) => {
      calls.push(`session:${id}:${sid}`)
      if (sid === 'slow') await new Promise<void>((resolve) => gates.push(resolve))
      return { session: session({ id: sid }), online: false, view: { messages: [] }, pending: false }
    }),
    live: vi.fn(async (id: string, sid: string) => { calls.push(`live:${id}:${sid}`); return { live: { running: true } } }),
    send: vi.fn(async (_id: string, _text: string, sid?: string) => ({ ok: true, session_id: sid ?? 'new-session' })),
    remove: vi.fn(async () => ({ ok: true })),
  },
}))

const { useRemoteWork, detailKey, listenForDeviceUpdates } = await import('@/store/remote-work')
const { emitDeviceEvent } = await import('@/lib/device-events')
const { useAuth } = await import('@/store/auth')

beforeEach(() => {
  calls.length = 0
  useAuth.setState({ user: { id: 'u1', email: 'a@example.test' } as never })
  listenForDeviceUpdates()
  localStorage.clear()
  useRemoteWork.setState({ devices: [device()], devicesLoaded: true, devicesFailed: false, sessions: {}, details: {}, active: null, unread: {} })
  vi.useFakeTimers()
})
afterEach(() => { vi.useRealTimers() })

describe('remote work store', () => {
  it('marks a session unread when its run finishes off screen and clears it on open', async () => {
    useRemoteWork.setState({ sessions: { 'dev-a': [session({ running: true })] } })
    await useRemoteWork.getState().loadSessions('dev-a')
    const key = detailKey('dev-a', 's1')
    expect(useRemoteWork.getState().unread[key]).toBe(true)
    expect(JSON.parse(localStorage.getItem('aivory.remoteWork.unread:u1') ?? '[]')).toEqual([key])
    useRemoteWork.getState().setActive({ deviceId: 'dev-a', sessionId: 's1' })
    expect(useRemoteWork.getState().unread[key]).toBeUndefined()
    expect(localStorage.getItem('aivory.remoteWork.unread:u1')).toBe('[]')
  })

  it('does not mark the open session or a first listing as unread', async () => {
    await useRemoteWork.getState().loadSessions('dev-a')
    expect(useRemoteWork.getState().unread).toEqual({})
    useRemoteWork.setState({ active: { deviceId: 'dev-a', sessionId: 's1' }, sessions: { 'dev-a': [session({ running: true })] } })
    await useRemoteWork.getState().loadSessions('dev-a')
    expect(useRemoteWork.getState().unread).toEqual({})
  })

  it('stores a mirrored session and takes the online flag from it', async () => {
    await useRemoteWork.getState().loadSession('dev-a', 's1')
    const state = useRemoteWork.getState()
    expect(state.details[detailKey('dev-a', 's1')]).toMatchObject({ view: { messages: [] }, live: null, pending: false })
    expect(state.devices[0].online).toBe(false)
  })

  it('a new task resolves the session the device created', async () => {
    expect(await useRemoteWork.getState().send('dev-a', 'hello')).toBe('new-session')
    expect(await useRemoteWork.getState().send('dev-a', 'more', 's1')).toBe('s1')
  })

  it('follows view and live updates for the open session only, coalescing bursts', async () => {
    useRemoteWork.setState({ active: { deviceId: 'dev-a', sessionId: 's1' }, sessions: { 'dev-a': [session()] } })
    emitDeviceEvent({ type: 'device.session.updated', device_id: 'dev-a', session_id: 's1', kind: 'view', rev: '2' })
    emitDeviceEvent({ type: 'device.session.updated', device_id: 'dev-a', session_id: 's1', kind: 'view', rev: '3' })
    emitDeviceEvent({ type: 'device.session.updated', device_id: 'dev-a', session_id: 'other', kind: 'view', rev: '1' })
    emitDeviceEvent({ type: 'device.session.updated', device_id: 'dev-a', session_id: 's1', kind: 'live' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(calls.filter((call) => call.startsWith('session:'))).toEqual(['session:dev-a:s1'])
    expect(calls.filter((call) => call.startsWith('live:'))).toEqual(['live:dev-a:s1'])
    // The session list refreshes once for the view changes; live progress never touches it.
    expect(calls.filter((call) => call.startsWith('sessions:'))).toEqual(['sessions:dev-a'])
  })

  it('does not fetch lists the page never opened', async () => {
    emitDeviceEvent({ type: 'device.session.updated', device_id: 'dev-b', kind: 'index' })
    emitDeviceEvent({ type: 'device.updated', device_id: 'dev-b' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls).toEqual(['list'])
  })

  it('drops a reply that lands after switching accounts', async () => {
    const loading = useRemoteWork.getState().loadSession('dev-a', 'slow')
    await vi.advanceTimersByTimeAsync(0)
    useAuth.setState({ user: { id: 'u2', email: 'b@example.test' } as never })
    expect(useRemoteWork.getState().devices).toEqual([])
    gates.shift()?.()
    await loading
    expect(useRemoteWork.getState().details).toEqual({})
  })
})
