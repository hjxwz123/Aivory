import { create } from 'zustand'
import { devicesApi, type ApiDevice, type ApiDeviceSession } from '@/api/devices'
import { onDeviceEvent } from '@/lib/device-events'
import type { MirrorLive, MirrorView } from '@/lib/device-mirror'
import { useAuth } from '@/store/auth'

/**
 * Devices and their mirrored work sessions, as the web sees them. Read-only
 * apart from `send`, which hands text to an online device; nothing here runs
 * an agent.
 */
export interface RemoteSessionDetail {
  session: ApiDeviceSession
  view: MirrorView | null
  live: MirrorLive | null
  /** Not mirrored yet; the online device was asked to upload it. */
  pending: boolean
}

interface RemoteWorkState {
  devices: ApiDevice[]
  devicesLoaded: boolean
  devicesFailed: boolean
  sessions: Record<string, ApiDeviceSession[]>
  details: Record<string, RemoteSessionDetail>
  /** The session the page shows; only it follows live updates. */
  active: { deviceId: string; sessionId: string | null } | null
  /** Sessions whose run finished while another page was on screen (detailKey ids). */
  unread: Record<string, true>
  loadDevices: () => Promise<void>
  removeDevice: (id: string) => Promise<void>
  loadSessions: (deviceId: string) => Promise<void>
  loadSession: (deviceId: string, sessionId: string) => Promise<void>
  loadLive: (deviceId: string, sessionId: string) => Promise<void>
  setActive: (active: RemoteWorkState['active']) => void
  /** Relays text to an online device; resolves the session it went to. */
  send: (deviceId: string, text: string, sessionId?: string) => Promise<string>
}

export const detailKey = (deviceId: string, sessionId: string) => `${deviceId}\u0000${sessionId}`

const initial = {
  devices: [] as ApiDevice[],
  devicesLoaded: false,
  devicesFailed: false,
  sessions: {} as Record<string, ApiDeviceSession[]>,
  details: {} as Record<string, RemoteSessionDetail>,
  active: null,
  unread: {} as Record<string, true>,
}

const UNREAD_KEY = 'aivory.remoteWork.unread'
const unreadStorageKey = () => {
  const userId = useAuth.getState().user?.id
  return userId ? `${UNREAD_KEY}:${userId}` : null
}

function readUnread(): Record<string, true> {
  const key = unreadStorageKey()
  if (!key) return {}
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(ids) ? Object.fromEntries(ids.filter((id): id is string => typeof id === 'string').map((id) => [id, true as const])) : {}
  } catch {
    return {}
  }
}

function saveUnread(unread: Record<string, true>) {
  const key = unreadStorageKey()
  if (!key) return
  try { localStorage.setItem(key, JSON.stringify(Object.keys(unread).slice(-200))) } catch { /* session only */ }
}

/** Sessions that were running before and are not now, other than the one on screen. */
function finishedSessions(
  deviceId: string,
  previous: ApiDeviceSession[] | undefined,
  next: ApiDeviceSession[],
  active: RemoteWorkState['active'],
): string[] {
  if (!previous) return []
  const wasRunning = new Set(previous.filter((session) => session.running).map((session) => session.id))
  return next
    .filter((session) => !session.running && wasRunning.has(session.id) && !(active?.deviceId === deviceId && active.sessionId === session.id))
    .map((session) => detailKey(deviceId, session.id))
}

/** Guards responses against a sign-out or account switch while in flight. */
let epoch = 0

export const useRemoteWork = create<RemoteWorkState>((set, get) => ({
  ...initial,
  unread: readUnread(),

  loadDevices: async () => {
    const current = epoch
    try {
      const { devices } = await devicesApi.list()
      if (current === epoch) set({ devices, devicesLoaded: true, devicesFailed: false })
    } catch (error) {
      if (current === epoch) set({ devicesLoaded: true, devicesFailed: get().devices.length === 0 })
      throw error
    }
  },

  removeDevice: async (id) => {
    await devicesApi.remove(id)
    set((s) => {
      const sessions = { ...s.sessions }
      delete sessions[id]
      return { devices: s.devices.filter((device) => device.id !== id), sessions }
    })
  },

  loadSessions: async (deviceId) => {
    const current = epoch
    const { device, sessions } = await devicesApi.sessions(deviceId)
    if (current !== epoch) return
    set((s) => {
      const finished = finishedSessions(deviceId, s.sessions[deviceId], sessions, s.active)
      let unread = s.unread
      if (finished.length) {
        unread = { ...unread }
        for (const key of finished) unread[key] = true
        saveUnread(unread)
      }
      return {
      unread,
      sessions: { ...s.sessions, [deviceId]: sessions },
      devices: s.devices.some((item) => item.id === device.id)
        ? s.devices.map((item) => (item.id === device.id ? device : item))
        : [...s.devices, device],
      }
    })
  },

  loadSession: async (deviceId, sessionId) => {
    const current = epoch
    const detail = await devicesApi.session<MirrorView, MirrorLive>(deviceId, sessionId)
    if (current !== epoch) return
    set((s) => ({
      details: {
        ...s.details,
        [detailKey(deviceId, sessionId)]: {
          session: detail.session,
          view: detail.view ?? null,
          live: detail.live ?? null,
          pending: Boolean(detail.pending),
        },
      },
      devices: s.devices.map((device) => (device.id === deviceId ? { ...device, online: detail.online } : device)),
    }))
  },

  loadLive: async (deviceId, sessionId) => {
    const current = epoch
    const { live } = await devicesApi.live<MirrorLive>(deviceId, sessionId)
    if (current !== epoch) return
    set((s) => {
      const key = detailKey(deviceId, sessionId)
      const detail = s.details[key]
      return detail ? { details: { ...s.details, [key]: { ...detail, live } } } : {}
    })
  },

  setActive: (active) => set((s) => {
    const key = active?.sessionId ? detailKey(active.deviceId, active.sessionId) : null
    if (!key || !s.unread[key]) return { active }
    const unread = { ...s.unread }
    delete unread[key]
    saveUnread(unread)
    return { active, unread }
  }),

  send: async (deviceId, text, sessionId) => {
    const reply = await devicesApi.send(deviceId, text, sessionId)
    return reply.session_id || sessionId || ''
  },
}))

// ---- Live updates -------------------------------------------------------------

const timers = new Map<string, ReturnType<typeof setTimeout>>()

/** Coalesces bursts of events into one refetch per key. */
function throttled(key: string, wait: number, run: () => Promise<unknown>): void {
  if (timers.has(key)) return
  timers.set(key, setTimeout(() => {
    timers.delete(key)
    void run().catch(() => {})
  }, wait))
}

let listening = false

/** Subscribes the store to device events once; harmless to call again. */
export function listenForDeviceUpdates(): void {
  if (listening) return
  listening = true
  onDeviceEvent((event) => {
    const state = useRemoteWork.getState()
    if (event.type === 'device.updated') {
      throttled('devices', 400, state.loadDevices)
      return
    }
    const deviceId = event.device_id
    if (!deviceId) return
    if (state.sessions[deviceId] && event.kind !== 'live') {
      throttled(`sessions:${deviceId}`, event.kind === 'index' ? 300 : 1_200, () => useRemoteWork.getState().loadSessions(deviceId))
    }
    const active = state.active
    if (!active || active.deviceId !== deviceId || !event.session_id || active.sessionId !== event.session_id) return
    const sessionId = event.session_id
    if (event.kind === 'view') throttled(`view:${deviceId}:${sessionId}`, 500, () => useRemoteWork.getState().loadSession(deviceId, sessionId))
    else if (event.kind === 'live') throttled(`live:${deviceId}:${sessionId}`, 500, () => useRemoteWork.getState().loadLive(deviceId, sessionId))
  })
  useAuth.subscribe((state, previous) => {
    if (state.user?.id === previous.user?.id) return
    epoch++
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    useRemoteWork.setState({ ...initial, unread: readUnread() })
  })
}
