/** Device changes pushed over the realtime stream (ids only; receivers re-fetch). */
export interface DeviceRealtimeEvent {
  type: 'device.updated' | 'device.session.updated'
  device_id?: string
  session_id?: string
  kind?: 'index' | 'view' | 'live'
  rev?: string
}

const listeners = new Set<(event: DeviceRealtimeEvent) => void>()

export function onDeviceEvent(listener: (event: DeviceRealtimeEvent) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function emitDeviceEvent(event: DeviceRealtimeEvent): void {
  for (const listener of listeners) listener(event)
}
