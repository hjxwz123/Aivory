/**
 * Device link (desktop only). While the app runs and the user is signed in,
 * this install shows up under 设置 → 设备 on the web, mirrors its work-mode
 * sessions for display, and accepts text the web sends: a message for an
 * existing session or a new task in an empty folder. Everything still runs in
 * the local agent; the server only stores the display copy and relays text.
 *
 * Imported lazily behind `__AIVORY_DESKTOP_AGENT__`, so the web build has none of it.
 */
import { create } from 'zustand'
import { ApiError, streamSSEGet } from '@/api/client'
import { devicesApi } from '@/api/devices'
import { useAuth } from '@/store/auth'
import { useWorkspaces } from '@/store/workspaces'
import { rememberedModel } from '@/store/work'
import type { WorkApproval, WorkEvent, WorkQueue, WorkSessionRow, WorkSessionView, WorkStream } from '@/lib/desktop-agent'
import { mirrorLive, mirrorView, rowMeta, viewMeta } from '@/lib/device-mirror'

const ENABLED_KEY = 'aivory.device.sync'
const REMOTE_PERMISSION_KEY = 'aivory.device.remotePermission'
const syncedKey = (userId: string) => `aivory.device.synced.${userId}`
const dirtyKey = (userId: string) => `aivory.device.dirty.${userId}`
const emptyKey = (userId: string) => `aivory.device.empty.${userId}`

const INITIAL_VIEWS = 30
const VIEW_DEBOUNCE_MS = 1_500
const VIEW_MAX_WAIT_MS = 6_000
const LIVE_THROTTLE_MS = 1_000
const INDEX_DEBOUNCE_MS = 1_000
const RECONNECT_MAX_MS = 60_000

export type RemotePermission = 'ask' | 'full'
export type DeviceSyncStatus = 'off' | 'connecting' | 'online' | 'offline' | 'unavailable'

interface DeviceSyncState {
  status: DeviceSyncStatus
  deviceId: string | null
  enabled: boolean
  /** The device was removed from the web; sync stays off until turned on here. */
  revoked: boolean
  remotePermission: RemotePermission
  setEnabled: (enabled: boolean) => void
  setRemotePermission: (permission: RemotePermission) => void
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value == null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* Best effort: the setting then lasts for this run only. */
  }
}

export const useDeviceSync = create<DeviceSyncState>((set) => ({
  status: 'off',
  deviceId: null,
  enabled: readStorage(ENABLED_KEY) !== 'off',
  revoked: false,
  remotePermission: readStorage(REMOTE_PERMISSION_KEY) === 'full' ? 'full' : 'ask',
  setEnabled: (enabled) => {
    writeStorage(ENABLED_KEY, enabled ? null : 'off')
    set({ enabled, revoked: false })
    reconcile()
  },
  setRemotePermission: (remotePermission) => {
    writeStorage(REMOTE_PERMISSION_KEY, remotePermission === 'full' ? 'full' : null)
    set({ remotePermission })
  },
}))

// ---- Agent access -------------------------------------------------------------

class SyncError extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}

function desktop() {
  return (typeof window !== 'undefined' ? window.aivoryDesktop : undefined) ?? null
}

/**
 * Calls the host directly: work mode's own gate hides it inside team
 * workspaces, but the device link serves the personal space from any page.
 */
async function call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const agent = desktop()?.agent
  if (!agent) throw new SyncError('unavailable')
  const reply = await agent.call(method, params)
  if (!reply.ok) throw new SyncError(reply.error.code)
  return reply.result as T
}

// ---- Link lifecycle -------------------------------------------------------------

interface Link {
  userId: string
  deviceId: string
  controller: AbortController
  connected: boolean
  rows: Map<string, WorkSessionRow>
  synced: Record<string, number>
  viewTimers: Map<string, ReturnType<typeof setTimeout>>
  viewFirst: Map<string, number>
  queue: string[]
  working: boolean
  indexTimer: ReturnType<typeof setTimeout> | null
  live: Map<string, { running: boolean; stream: WorkStream | null; approvals: WorkApproval[]; queue: WorkQueue }>
  liveTimers: Map<string, ReturnType<typeof setTimeout>>
  liveSentAt: Map<string, number>
  finishing: Set<string>
  /** The server holds no mirror for this device (new or re-added): sync everything. */
  forceFull: boolean
}

let started = false
let link: Link | null = null
let unsubscribeAgent: (() => void) | null = null

/** Starts following sign-in state; safe to call more than once. */
export function startDeviceSync(): void {
  if (started) return
  started = true
  useAuth.subscribe(reconcile)
  useWorkspaces.subscribe((state, previous) => {
    if (state.lockedWorkspaceId !== previous.lockedWorkspaceId) reconcile()
  })
  reconcile()
}

function reconcile(): void {
  if (!started) return
  const user = useAuth.getState().user
  const { enabled } = useDeviceSync.getState()
  const available = Boolean(desktop()?.agent) && !useWorkspaces.getState().lockedWorkspaceId
  const wanted = user && enabled && available ? user.id : null
  if (link && link.userId === wanted) return
  stop()
  if (!available) {
    useDeviceSync.setState({ status: 'unavailable' })
    return
  }
  if (!wanted) {
    useDeviceSync.setState({ status: 'off' })
    return
  }
  void run(wanted)
}

function stop(): void {
  if (!link) return
  link.controller.abort()
  for (const timer of link.viewTimers.values()) clearTimeout(timer)
  for (const timer of link.liveTimers.values()) clearTimeout(timer)
  if (link.indexTimer) clearTimeout(link.indexTimer)
  link = null
  unsubscribeAgent?.()
  unsubscribeAgent = null
}

function loadSynced(userId: string): Record<string, number> {
  try {
    const value = JSON.parse(readStorage(syncedKey(userId)) || '{}')
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

function saveSynced(current: Link): void {
  // Keep the map small: only sessions the device still lists.
  const synced = Object.fromEntries(Object.entries(current.synced).filter(([id]) => current.rows.size === 0 || current.rows.has(id)))
  writeStorage(syncedKey(current.userId), JSON.stringify(synced))
}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
})

async function run(userId: string): Promise<void> {
  const controller = new AbortController()
  const placeholder: Link = {
    userId, deviceId: '', controller, connected: false, rows: new Map(), synced: loadSynced(userId),
    viewTimers: new Map(), viewFirst: new Map(), queue: [], working: false, indexTimer: null,
    live: new Map(), liveTimers: new Map(), liveSentAt: new Map(), finishing: new Set(), forceFull: false,
  }
  link = placeholder
  useDeviceSync.setState({ status: 'connecting' })
  // Changes made while offline are mirrored on the next connection.
  unsubscribeAgent = desktop()?.agent?.subscribe((message) => onAgentEvent(placeholder, message as WorkEvent)) ?? null

  let attempt = 0
  while (link === placeholder && !controller.signal.aborted) {
    try {
      if (!placeholder.deviceId) {
        const info = await desktop()!.getInfo()
        if (!info.deviceId) throw new SyncError('unavailable')
        const device = await devicesApi.register({ id: info.deviceId, name: info.deviceName || 'Desktop', platform: info.platform, app_version: info.version })
        placeholder.deviceId = info.deviceId
        // An empty mirror is refilled, unless this install simply has no sessions.
        placeholder.forceFull = device.session_count === 0 && readStorage(emptyKey(userId)) !== '1'
        useDeviceSync.setState({ deviceId: info.deviceId })
      }
      for await (const frame of streamSSEGet(devicesApi.connectPath(placeholder.deviceId), controller.signal, undefined, { silentReconnect: true })) {
        if (link !== placeholder || controller.signal.aborted) return
        const event = frame.data as { type?: string } | null
        if (!event || typeof event !== 'object') continue
        if (event.type === 'hello') {
          attempt = 0
          placeholder.connected = true
          useDeviceSync.setState({ status: 'online' })
          void syncOnConnect(placeholder)
          continue
        }
        void onServerEvent(placeholder, event as ServerEvent)
      }
    } catch (error) {
      if (error instanceof SyncError && error.code === 'unavailable') {
        if (link === placeholder) useDeviceSync.setState({ status: 'unavailable' })
        return
      }
      // A device removed from the web while the stream was down.
      if (error instanceof ApiError && error.status === 404) placeholder.deviceId = ''
    }
    if (link !== placeholder || controller.signal.aborted) return
    placeholder.connected = false
    useDeviceSync.setState({ status: 'offline' })
    attempt++
    await sleep(Math.min(RECONNECT_MAX_MS, 1_000 * 2 ** Math.min(attempt, 6)) + Math.floor(Math.random() * 1_000), controller.signal)
  }
}

// ---- Mirroring ---------------------------------------------------------------------

function markDirty(current: Link): void {
  writeStorage(dirtyKey(current.userId), '1')
}

async function syncOnConnect(current: Link): Promise<void> {
  // Without local changes since the last full sync the host stays asleep.
  if (!current.forceFull && readStorage(dirtyKey(current.userId)) === 'clean') return
  try {
    const rows = await syncIndex(current)
    for (const row of rows.slice(0, INITIAL_VIEWS)) {
      if (current.synced[row.id] !== (Date.parse(row.modified) || 0)) enqueueView(current, row.id)
    }
    if (link === current && current.connected) {
      current.forceFull = false
      writeStorage(emptyKey(current.userId), rows.length === 0 ? '1' : null)
      writeStorage(dirtyKey(current.userId), 'clean')
    }
  } catch {
    /* Retried on the next connection. */
  }
}

async function syncIndex(current: Link): Promise<WorkSessionRow[]> {
  const rows = await call<WorkSessionRow[]>('sessions.list')
  if (link !== current || !current.connected) return []
  current.rows = new Map(rows.map((row) => [row.id, row]))
  await devicesApi.putIndex(current.deviceId, rows.slice(0, 500).map(rowMeta))
  return rows
}

function scheduleIndex(current: Link): void {
  if (!current.connected) return markDirty(current)
  if (current.indexTimer) clearTimeout(current.indexTimer)
  current.indexTimer = setTimeout(() => {
    current.indexTimer = null
    void syncIndex(current).catch(() => markDirty(current))
  }, INDEX_DEBOUNCE_MS)
}

function scheduleView(current: Link, sessionId: string): void {
  if (!current.connected) return markDirty(current)
  const now = Date.now()
  const first = current.viewFirst.get(sessionId) ?? now
  current.viewFirst.set(sessionId, first)
  const pending = current.viewTimers.get(sessionId)
  if (pending) clearTimeout(pending)
  const wait = Math.max(0, Math.min(VIEW_DEBOUNCE_MS, first + VIEW_MAX_WAIT_MS - now))
  current.viewTimers.set(sessionId, setTimeout(() => {
    current.viewTimers.delete(sessionId)
    current.viewFirst.delete(sessionId)
    enqueueView(current, sessionId)
  }, wait))
}

function enqueueView(current: Link, sessionId: string): void {
  if (!current.queue.includes(sessionId)) current.queue.push(sessionId)
  void drain(current)
}

async function drain(current: Link): Promise<void> {
  if (current.working) return
  current.working = true
  try {
    while (current.queue.length && link === current && current.connected) {
      const sessionId = current.queue.shift()!
      try {
        await uploadView(current, sessionId)
      } catch (error) {
        if (!(error instanceof SyncError)) markDirty(current)
      }
      // Leave the CPU to the agent and the UI between uploads.
      await sleep(150, current.controller.signal)
    }
  } finally {
    current.working = false
  }
}

async function uploadView(current: Link, sessionId: string): Promise<void> {
  const view = await call<WorkSessionView>('sessions.snapshot', { sessionId })
  if (link !== current) return
  const row = current.rows.get(sessionId)
  const modifiedAt = view.running || !row ? Date.now() : Date.parse(row.modified) || Date.now()
  await devicesApi.putSession(current.deviceId, viewMeta(view, modifiedAt), mirrorView(view))
  current.synced[sessionId] = row ? Date.parse(row.modified) || 0 : modifiedAt
  saveSynced(current)
  if (current.finishing.delete(sessionId) && !view.running) {
    current.live.delete(sessionId)
    await devicesApi.putLive(current.deviceId, sessionId, null).catch(() => {})
  }
}

function scheduleLive(current: Link, sessionId: string): void {
  if (!current.connected || current.liveTimers.has(sessionId)) return
  const since = Date.now() - (current.liveSentAt.get(sessionId) ?? 0)
  current.liveTimers.set(sessionId, setTimeout(() => {
    current.liveTimers.delete(sessionId)
    const state = current.live.get(sessionId)
    if (!state || link !== current) return
    current.liveSentAt.set(sessionId, Date.now())
    void devicesApi.putLive(current.deviceId, sessionId, mirrorLive(state)).catch(() => {})
  }, Math.max(0, LIVE_THROTTLE_MS - since)))
}

function liveState(current: Link, sessionId: string) {
  let state = current.live.get(sessionId)
  if (!state) {
    state = { running: false, stream: null, approvals: [], queue: { steering: [], followUp: [] } }
    current.live.set(sessionId, state)
  }
  return state
}

function onAgentEvent(current: Link, event: WorkEvent): void {
  if (link !== current) return
  switch (event.event) {
    case 'session.view': {
      const { sessionId } = event.data
      Object.assign(liveState(current, sessionId), {
        running: event.data.running, stream: event.data.stream, approvals: event.data.approvals ?? [], queue: event.data.queue ?? { steering: [], followUp: [] },
      })
      scheduleView(current, sessionId)
      break
    }
    case 'session.append':
      scheduleView(current, event.data.sessionId)
      break
    case 'session.state': {
      const state = liveState(current, event.data.sessionId)
      const wasRunning = state.running
      Object.assign(state, { running: event.data.running, approvals: event.data.approvals ?? state.approvals, queue: event.data.queue ?? state.queue })
      if (state.running) scheduleLive(current, event.data.sessionId)
      if (wasRunning !== state.running) scheduleView(current, event.data.sessionId)
      break
    }
    case 'session.stream': {
      const state = liveState(current, event.data.sessionId)
      state.running = true
      state.stream = { message: event.data.message, tools: event.data.tools }
      scheduleLive(current, event.data.sessionId)
      break
    }
    case 'session.finished':
      current.finishing.add(event.data.sessionId)
      scheduleView(current, event.data.sessionId)
      break
    case 'sessions.changed':
      scheduleIndex(current)
      break
  }
}

// ---- Commands from the web --------------------------------------------------------

type ServerEvent =
  | { type: 'command'; id: string; action: 'send' | 'create'; text: string; session_id?: string }
  | { type: 'sync'; session_id: string }
  | { type: 'revoked' }

async function onServerEvent(current: Link, event: ServerEvent): Promise<void> {
  switch (event.type) {
    case 'sync':
      if (typeof event.session_id === 'string') enqueueView(current, event.session_id)
      return
    case 'revoked':
      writeStorage(ENABLED_KEY, 'off')
      writeStorage(dirtyKey(current.userId), null)
      useDeviceSync.setState({ enabled: false, revoked: true })
      stop()
      useDeviceSync.setState({ status: 'off', deviceId: null })
      return
    case 'command':
      if (typeof event.id !== 'string' || typeof event.text !== 'string' || !event.text.trim()) return
      await runCommand(current, event)
  }
}

async function runCommand(current: Link, command: Extract<ServerEvent, { type: 'command' }>): Promise<void> {
  let reply: { ok: boolean; error?: string; session_id?: string }
  try {
    if (command.action === 'send' && command.session_id) {
      const view = await call<WorkSessionView>('sessions.open', { sessionId: command.session_id })
      if (view.readOnly) throw new SyncError('session_read_only')
      await call('session.steer', { sessionId: command.session_id, text: command.text, images: [] })
      reply = { ok: true, session_id: command.session_id }
    } else if (command.action === 'create') {
      const model = rememberedModel()
      const permission = useDeviceSync.getState().remotePermission
      const view = await call<WorkSessionView>('sessions.create', {
        permission, ...(model ? { provider: model.provider, modelId: model.id } : {}),
      }).catch((error: unknown) => {
        // The last-used model may be gone; fall back to the default one.
        if (model && error instanceof SyncError && error.code === 'model_not_found') return call<WorkSessionView>('sessions.create', { permission })
        throw error
      })
      await call('session.prompt', { sessionId: view.sessionId, text: command.text, images: [] })
      await uploadView(current, view.sessionId).catch(() => enqueueView(current, view.sessionId))
      reply = { ok: true, session_id: view.sessionId }
      scheduleIndex(current)
    } else {
      throw new SyncError('invalid_input')
    }
  } catch (error) {
    reply = { ok: false, error: error instanceof SyncError && /^[a-z_]{1,64}$/.test(error.code) ? error.code : 'device_rejected' }
  }
  if (link !== current) return
  await devicesApi.ack(current.deviceId, command.id, reply).catch(() => {})
}
