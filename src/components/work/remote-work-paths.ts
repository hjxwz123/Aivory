import type { ApiDevice } from '@/api/devices'

const DEVICE_KEY = 'aivory.remoteWork.device'

/** /work/:deviceId and /work/:deviceId/:sessionId on the web. */
export function remoteWorkPath(deviceId: string, sessionId?: string): string {
  return `/work/${encodeURIComponent(deviceId)}${sessionId ? `/${encodeURIComponent(sessionId)}` : ''}`
}

export function parseRemoteWorkPath(pathname: string): { deviceId: string | null; sessionId: string | null } {
  const [, root, deviceId, sessionId] = pathname.split('/')
  if (root !== 'work') return { deviceId: null, sessionId: null }
  const decode = (value: string | undefined) => {
    if (!value) return null
    try { return decodeURIComponent(value) } catch { return null }
  }
  return { deviceId: decode(deviceId), sessionId: decode(sessionId) }
}

export function rememberDevice(id: string): void {
  try { localStorage.setItem(DEVICE_KEY, id) } catch { /* Optional. */ }
}

/** The last device used here, else the first online one, else the most recent. */
export function rememberedDevice(devices: ApiDevice[]): ApiDevice | null {
  let id: string | null = null
  try { id = localStorage.getItem(DEVICE_KEY) } catch { /* Optional. */ }
  return devices.find((device) => device.id === id)
    ?? devices.find((device) => device.online)
    ?? [...devices].sort((a, b) => b.last_seen_at - a.last_seen_at)[0]
    ?? null
}
