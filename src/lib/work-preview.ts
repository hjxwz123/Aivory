/**
 * Work mode's web preview (desktop only). The main process shows each page in a
 * native, isolated view laid over the workbench panel; this module types that
 * bridge, routes "open this address" requests to the panel, and remembers each
 * task's pages while the panel is closed.
 */

export type WorkPreviewStatus = 'idle' | 'loading' | 'ready' | 'failed'
export type WorkPreviewAction = 'back' | 'forward' | 'reload' | 'stop' | 'copy' | 'external' | 'devtools'

export interface WorkPreviewState {
  status: WorkPreviewStatus
  url: string
  title: string
  canGoBack: boolean
  canGoForward: boolean
  /** address: not an http(s) address; blocked: the page tried to leave the web; load: it failed to load. */
  error?: 'address' | 'blocked' | 'load'
}

export interface WorkPreviewBounds { x: number; y: number; width: number; height: number }

export type WorkPreviewEvent =
  | { type: 'state'; id: string; state: WorkPreviewState }
  | { type: 'popup'; id: string; url: string }

export interface WorkPreviewBridge {
  open: (id: string, url: string) => Promise<WorkPreviewState>
  command: (id: string, action: WorkPreviewAction) => Promise<WorkPreviewState | null>
  layout: (id: string, bounds: WorkPreviewBounds | null) => void
  close: (id: string) => void
  subscribe: (listener: (event: WorkPreviewEvent) => void) => () => void
}

export const IDLE_PREVIEW: WorkPreviewState = Object.freeze({ status: 'idle', url: '', title: '', canGoBack: false, canGoForward: false }) as WorkPreviewState
export const MAX_PREVIEW_PAGES = 6

export function workPreviewBridge(): WorkPreviewBridge | null {
  const bridge = typeof window === 'undefined' ? undefined : window.aivoryDesktop?.preview
  return bridge && typeof bridge.open === 'function' && typeof bridge.command === 'function' && typeof bridge.layout === 'function'
    && typeof bridge.close === 'function' && typeof bridge.subscribe === 'function' ? bridge : null
}

/** Whether a link points at this computer or the local network, which the preview opens. */
export function isLocalPreviewAddress(href: string): boolean {
  let url: URL
  try { url = new URL(href) } catch { return false }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return false
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '0.0.0.0' || host === '::1') return true
  const ip = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)?.slice(1).map(Number)
  if (!ip || ip.some((part) => part > 255)) return false
  const [a, b] = ip
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

/** A short label for a page: its title, else host and path. */
export function previewLabel(state: Pick<WorkPreviewState, 'title' | 'url'>, fallback: string): string {
  if (state.title) return state.title
  try {
    const url = new URL(state.url)
    const path = url.pathname === '/' ? '' : url.pathname
    return `${url.host}${path}` || fallback
  } catch {
    return fallback
  }
}

// ---- Requests to open an address (transcript links) ----------------------------------

const pending: string[] = []
const requestListeners = new Set<() => void>()

/** Asks the workbench to open an address in a new preview page. */
export function requestWorkPreview(url: string) {
  pending.push(url)
  if (pending.length > MAX_PREVIEW_PAGES) pending.splice(0, pending.length - MAX_PREVIEW_PAGES)
  for (const listener of requestListeners) listener()
}

export function takeWorkPreviewRequests(): string[] {
  return pending.splice(0, pending.length)
}

export function subscribeWorkPreviewRequests(listener: () => void): () => void {
  requestListeners.add(listener)
  return () => { requestListeners.delete(listener) }
}

// ---- Each task's pages while its panel is closed --------------------------------------

export interface RememberedPreview { pages: string[]; active: number }
const remembered = new Map<string, RememberedPreview>()
const MAX_REMEMBERED = 30

export function rememberPreviewPages(sessionId: string, value: RememberedPreview) {
  remembered.delete(sessionId)
  if (!value.pages.some(Boolean)) return
  remembered.set(sessionId, { pages: value.pages.slice(0, MAX_PREVIEW_PAGES), active: value.active })
  for (const key of remembered.keys()) {
    if (remembered.size <= MAX_REMEMBERED) break
    remembered.delete(key)
  }
}

export function rememberedPreviewPages(sessionId: string): RememberedPreview | undefined {
  return remembered.get(sessionId)
}

export function resetWorkPreviewForTests() {
  pending.length = 0
  requestListeners.clear()
  remembered.clear()
}
