import { api } from './client'

/** A desktop install signed in to this account (see server devices_handlers.go). */
export interface ApiDevice {
  id: string
  name: string
  platform: '' | 'darwin' | 'win32' | 'linux'
  app_version: string
  created_at: number
  last_seen_at: number
  session_count: number
  online: boolean
}

/** Sidebar row of a work session mirrored from a device. */
export interface ApiDeviceSession {
  id: string
  title: string
  workspace: string
  scratch: boolean
  running: boolean
  message_count: number
  modified_at: number
  has_view: boolean
  view_rev: number
  synced_at: number
}

export interface ApiDeviceSessionInput {
  id: string
  title: string
  workspace: string
  scratch: boolean
  running: boolean
  message_count: number
  modified_at: number
}

export interface ApiDeviceSessionDetail<View = unknown, Live = unknown> {
  session: ApiDeviceSession
  online: boolean
  view?: View
  live?: Live
  /** The transcript was never mirrored; the online device was asked for it. */
  pending?: boolean
}

const base = (id: string) => `/devices/${encodeURIComponent(id)}`
const sessionPath = (id: string, sessionId: string) => `${base(id)}/sessions/${encodeURIComponent(sessionId)}`

export const devicesApi = {
  list: () => api<{ devices: ApiDevice[] }>('/devices'),
  remove: (id: string) => api<{ ok: true }>(base(id), { method: 'DELETE' }),
  sessions: (id: string) => api<{ device: ApiDevice; sessions: ApiDeviceSession[] }>(`${base(id)}/sessions`),
  session: <View, Live>(id: string, sessionId: string) => api<ApiDeviceSessionDetail<View, Live>>(sessionPath(id, sessionId)),
  live: <Live>(id: string, sessionId: string) => api<{ live: Live | null }>(`${sessionPath(id, sessionId)}/live`, { activity: 'background' }),
  /** Relays text to an online device; without sessionId it starts a new task in an empty folder. */
  send: (id: string, text: string, sessionId?: string) =>
    api<{ ok: true; session_id: string }>(`${base(id)}/messages`, { method: 'POST', body: { text, ...(sessionId ? { session_id: sessionId } : {}) } }),

  // Device side (desktop app only).
  register: (input: { id: string; name: string; platform: string; app_version: string }) =>
    api<ApiDevice>('/devices/register', { method: 'POST', body: input, activity: 'background' }),
  putIndex: (id: string, sessions: ApiDeviceSessionInput[]) =>
    api<{ ok: true }>(`${base(id)}/sessions`, { method: 'PUT', body: { sessions }, activity: 'background' }),
  putSession: (id: string, session: ApiDeviceSessionInput, view: unknown) =>
    api<{ ok: true; rev: number }>(sessionPath(id, session.id), { method: 'PUT', body: { session, view }, activity: 'background' }),
  putLive: (id: string, sessionId: string, live: unknown) =>
    api<{ ok: true }>(`${sessionPath(id, sessionId)}/live`, { method: 'PUT', body: { live }, activity: 'background' }),
  ack: (id: string, commandId: string, reply: { ok: boolean; error?: string; session_id?: string }) =>
    api<{ ok: true }>(`${base(id)}/commands/${encodeURIComponent(commandId)}/ack`, { method: 'POST', body: reply, activity: 'background' }),
  connectPath: (id: string) => `${base(id)}/connect`,
}
