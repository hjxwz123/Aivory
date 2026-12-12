export type DesktopLoginStatus = 'authorized' | 'denied' | 'expired' | 'failed' | 'cancelled' | 'busy'

declare global {
  interface Window {
    aivoryDesktop?: {
      serverBaseUrl?: string
      /** Local use: no server or account, work mode only. */
      local?: boolean
      /** Opens the desktop's server settings (builds without a fixed server). */
      openServerSettings?: () => Promise<void>
      /** deviceId/deviceName identify this install on the web's device list. */
      getInfo: () => Promise<{ version: string; buildId?: string; platform: string; deviceId?: string; deviceName?: string }>
      loginInBrowser: () => Promise<{ status: DesktopLoginStatus }>
      cancelBrowserLogin: () => Promise<{ status: 'cancelled' }>
      checkUpdates: () => Promise<{ status: 'available' | 'current' | 'failed'; version?: string }>
      takeWorkFolder?: () => Promise<string | null>
      onWorkFolderOpened?: (listener: () => void) => () => void
      openPayment?: (action: { type: 'redirect' | 'form_post'; url: string; fields?: Record<string, string> }) => Promise<void>
      connectAudioSocket?: (listener: (event: { type: 'open' | 'message' | 'error' | 'close'; data?: string }) => void, options?: { segmented?: boolean }) => {
        send: (data: string | ArrayBuffer) => void
        getBufferedAmount?: () => number
        close: () => void
      }
      startApiRequest?: (id: string) => void
      abortApiRequest?: (id: string) => void
      replyNotificationsSupported?: () => Promise<boolean>
      showReplyNotification?: (payload: import('./reply-notifications').ReplyNotificationTarget & { messageId: string; title: string; body: string }) => Promise<boolean>
      clearReplyNotifications?: () => Promise<void>
      /** Work mode's web preview pages (desktop build only). */
      preview?: import('./work-preview').WorkPreviewBridge
      /** Work mode bridge to the local Pi agent (desktop build only). */
      agent?: {
        call: (method: string, params?: unknown) => Promise<
          | { ok: true; result: unknown }
          | { ok: false; error: { code: string; message: string } }
        >
        subscribe: (listener: (message: { event: string; data: unknown }) => void) => () => void
      }
    }
  }
}

/**
 * Local use (desktop builds without a fixed server): no server, account or
 * chat. Only work mode runs, with the models the user configures.
 */
export function isLocalDesktop(): boolean {
  return __AIVORY_DESKTOP_AGENT__ && typeof window !== 'undefined' && window.aivoryDesktop?.local === true
}

/** Owner key for this computer's own preferences (reply notifications) in local use. */
export const LOCAL_OWNER_ID = 'local'

const pendingKey = 'aivory.desktop.authorization'
const requestPattern = /^[A-Za-z0-9_-]{43}$/

export function rememberDesktopAuthorization(path: string, search: string) {
  if (window.aivoryDesktop) return
  if (path !== '/desktop/authorize') return
  const id = new URLSearchParams(search).get('request_id')
  if (!id || !requestPattern.test(id)) return
  try {
    const current = JSON.parse(sessionStorage.getItem(pendingKey) || 'null')
    if (current?.id === id && current.expiresAt > Date.now()) return
    sessionStorage.setItem(pendingKey, JSON.stringify({ id, expiresAt: Date.now() + 5 * 60 * 1000 }))
  } catch { /* Authorization still works through the login route's from state. */ }
}

export function pendingDesktopAuthorization(): string | null {
  if (window.aivoryDesktop) return null
  try {
    const value = JSON.parse(sessionStorage.getItem(pendingKey) || 'null')
    if (value && requestPattern.test(value.id) && value.expiresAt > Date.now()) {
      return `/desktop/authorize?request_id=${encodeURIComponent(value.id)}`
    }
    sessionStorage.removeItem(pendingKey)
  } catch { /* Storage may be unavailable in private browsing. */ }
  return null
}

export function clearDesktopAuthorization() {
  try { sessionStorage.removeItem(pendingKey) } catch { /* Best effort. */ }
}
