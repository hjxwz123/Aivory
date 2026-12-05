const { isIP } = require('node:net')

// Web preview for work mode (after pi-webapp's desktop Web Preview, MIT).
//
// Each preview page is a native WebContentsView that the main process lays
// over the workbench panel at the bounds the renderer reports. Pages run in an
// in-memory session of their own, without the app's preload, cookies or
// permissions. Only http(s) pages load (ws/wss, data and blob as subresources);
// downloads, dialogs, permission prompts and new windows are refused, and the
// app's own origin never loads.

const PARTITION = 'aivory-web-preview'
const MAX_URL = 2048
const MAX_PAGES = 16
const PAGE = new Set(['http:', 'https:'])
const NETWORK = new Set(['http:', 'https:', 'ws:', 'wss:'])
const ACTIONS = new Set(['back', 'forward', 'reload', 'stop', 'copy', 'external', 'devtools'])
const IDLE = Object.freeze({ status: 'idle', url: '', title: '', canGoBack: false, canGoForward: false })
const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id)

function webUrl(value, protocols) {
  if (typeof value !== 'string' || value.length > MAX_URL || /[\u0000-\u001f\u007f\\]/.test(value)) return null
  try {
    const url = new URL(value)
    if (!protocols.has(url.protocol) || url.username || url.password) return null
    // app.aivory.invalid is the app itself; ".invalid" never names a real site.
    if (/(^|\.)invalid$/i.test(url.hostname.replace(/\.$/, ''))) return null
    return url
  } catch {
    return null
  }
}

/** A page address the preview may show, normalized, or null. */
function previewAddress(value) {
  return webUrl(value, PAGE)?.href ?? null
}

/**
 * What the user typed in the address bar, as a page address: "localhost:5173"
 * and LAN names become http, other bare hosts https. Other schemes, credentials
 * and searches (anything with spaces) are refused.
 */
function normalizePreviewInput(value) {
  if (typeof value !== 'string') return null
  const input = value.trim()
  if (!input || input.length > MAX_URL || /\s/.test(input)) return null
  if (/^https?:\/\//i.test(input)) return previewAddress(input)
  // "javascript:", "file:" and friends; "localhost:3000" has a port after its colon.
  if (/^[a-z][\w+.-]*:(?!\d)/i.test(input)) return null
  const authority = input.split(/[/?#]/, 1)[0]
  if (!authority || authority.includes('@')) return null
  const http = webUrl(`http://${input}`, PAGE)
  if (!http) return null
  const host = http.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  const local = isIP(host) !== 0 || !host.includes('.') || /\.(?:localhost|local|test|lan|internal|home\.arpa)$/i.test(host) || /:\d+$/.test(authority)
  return local ? http.href : previewAddress(`https://${input}`)
}

/** Whether a page in the preview may make this request. */
function allowPreviewRequest(url, resourceType) {
  if (resourceType !== 'mainFrame' && /^(?:data:|blob:|about:blank$)/i.test(url)) return true
  return webUrl(url, resourceType === 'mainFrame' ? PAGE : NETWORK) !== null
}

/** Renderer CSS-pixel bounds as window content bounds, clipped to the window. */
function previewBounds(bounds, viewport, zoom) {
  if (!bounds || typeof bounds !== 'object' || !Number.isFinite(zoom) || zoom <= 0) return null
  const { x, y, width, height } = bounds
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null
  const left = Math.max(0, Math.ceil(x * zoom))
  const top = Math.max(0, Math.ceil(y * zoom))
  const right = Math.min(viewport.width, Math.floor((x + width) * zoom))
  const bottom = Math.min(viewport.height, Math.floor((y + height) * zoom))
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null
}

const configured = new WeakSet()

/** The preview's own in-memory session, locked down once. */
function previewSession(session) {
  const preview = session.fromPartition(PARTITION)
  if (configured.has(preview)) return preview
  configured.add(preview)
  preview.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
  preview.setPermissionCheckHandler(() => false)
  preview.setDevicePermissionHandler?.(() => false)
  preview.setDisplayMediaRequestHandler?.((_request, reply) => reply({}))
  preview.on('will-download', (event) => event.preventDefault())
  preview.webRequest.onBeforeRequest(({ url, resourceType }, reply) => reply({ cancel: !allowPreviewRequest(url, resourceType) }))
  return preview
}

class WebPreview {
  constructor({ window, session, WebContentsView, clipboard, openExternal }) {
    this.window = window
    this.host = window.webContents
    this.session = session
    this.WebContentsView = WebContentsView
    this.clipboard = clipboard
    this.openExternal = openExternal
    this.entries = new Map()
    this.attached = new Set()
    // A reload or route change of the app itself drops every page.
    this.host.on('did-start-navigation', (event) => {
      if (event?.isMainFrame && !event.isSameDocument) this.clear()
    })
    this.host.on('render-process-gone', () => this.clear())
    this.host.once('destroyed', () => this.clear())
    this.onResize = () => { for (const entry of this.attached) this.sync(entry) }
    window.on('resize', this.onResize)
  }

  owns(contents) {
    return contents?.session === this.session
  }

  open(id, value) {
    if (!validId(id)) throw new Error('Invalid preview page')
    let entry = this.entries.get(id)
    if (!entry) {
      if (this.entries.size >= MAX_PAGES) throw new Error('Too many preview pages')
      entry = { id, state: IDLE, view: null, bounds: null, requested: '', revision: 0, loaded: false }
      this.entries.set(id, entry)
    }
    const url = normalizePreviewInput(value)
    if (url) {
      this.load(entry, url)
      return entry.state
    }
    // A mistyped address leaves a loaded page where it is.
    if (entry.loaded) return { ...entry.state, error: 'address' }
    entry.revision++
    this.update(entry, 'failed', '', 'address')
    return entry.state
  }

  command(id, action) {
    const entry = this.entries.get(id)
    if (!entry || !ACTIONS.has(action)) return entry?.state ?? IDLE
    const url = previewAddress(entry.state.url)
    const contents = entry.view?.webContents
    if (action === 'copy' && url) this.clipboard.writeText(url)
    else if (action === 'external' && url) this.openExternal(url)
    else if (action === 'reload' && url) this.load(entry, url, true)
    else if (action === 'stop' && contents) contents.stop()
    else if (action === 'devtools' && contents && entry.loaded) contents.openDevTools({ mode: 'detach' })
    else if (action === 'back' || action === 'forward') {
      const index = this.historyIndex(entry, action === 'back' ? -1 : 1)
      if (index !== null) contents.navigationHistory.goToIndex(index)
    }
    return entry.state
  }

  layout(id, bounds) {
    const entry = this.entries.get(id)
    if (!entry) return
    entry.bounds = bounds ?? null
    this.sync(entry)
  }

  close(id) {
    const entry = this.entries.get(id)
    if (!entry) return
    this.entries.delete(id)
    this.destroyView(entry)
  }

  clear() {
    for (const id of [...this.entries.keys()]) this.close(id)
  }

  dispose() {
    this.clear()
    this.window.removeListener?.('resize', this.onResize)
  }

  // ---- Internals ------------------------------------------------------------------

  historyIndex(entry, step) {
    const history = entry.view?.webContents.navigationHistory
    if (!history) return null
    const index = history.getActiveIndex() + step
    return index >= 0 && index < history.length() && previewAddress(history.getEntryAtIndex(index)?.url) ? index : null
  }

  /** Shown once a page has loaded, and kept on screen while it navigates. */
  sync(entry) {
    if (this.window.isDestroyed() || this.host.isDestroyed()) return
    const visible = entry.view && entry.loaded && entry.state.status !== 'failed'
    const bounds = visible && previewBounds(entry.bounds, this.window.getContentBounds(), this.host.getZoomFactor())
    if (!bounds) { this.detach(entry); return }
    entry.view.setBounds(bounds)
    if (!this.attached.has(entry)) {
      this.window.contentView.addChildView(entry.view)
      this.attached.add(entry)
    }
  }

  detach(entry) {
    if (!this.attached.delete(entry) || this.window.isDestroyed()) return
    const contents = entry.view.webContents
    const focused = !contents.isDestroyed() && contents.isFocused()
    this.window.contentView.removeChildView(entry.view)
    if (focused && !this.host.isDestroyed()) this.host.focus()
  }

  update(entry, status, url, error) {
    if (this.entries.get(entry.id) !== entry) return
    const contents = entry.view?.webContents
    const title = contents && !contents.isDestroyed() && status !== 'failed' ? String(contents.getTitle() ?? '').slice(0, 200) : ''
    entry.state = {
      status, url, title: title && title !== url ? title : '',
      canGoBack: this.historyIndex(entry, -1) !== null,
      canGoForward: this.historyIndex(entry, 1) !== null,
      ...(error ? { error } : {}),
    }
    this.sync(entry)
    if (!this.host.isDestroyed()) this.host.send('desktop:preview-state', entry.id, entry.state)
  }

  load(entry, url, reload = false) {
    entry.requested = url
    const revision = ++entry.revision
    this.update(entry, 'loading', url)
    void Promise.resolve().then(async () => {
      if (this.entries.get(entry.id) !== entry || entry.revision !== revision) return
      const contents = (entry.view ?? this.createView(entry)).webContents
      if (reload && contents.getURL() === url) contents.reloadIgnoringCache()
      else await contents.loadURL(url)
    }).catch(() => {
      if (entry.revision === revision && entry.state.status === 'loading') this.update(entry, 'failed', entry.requested, 'load')
    })
  }

  createView(entry) {
    const view = new this.WebContentsView({
      webPreferences: {
        session: this.session, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
        allowRunningInsecureContent: false, spellcheck: false, disableDialogs: true, webviewTag: false,
      },
    })
    view.setBorderRadius?.(10)
    entry.view = view
    const contents = view.webContents
    // A link that opens a new window becomes a new preview page in the panel.
    contents.setWindowOpenHandler(({ url }) => {
      const target = previewAddress(url)
      if (target && !this.host.isDestroyed()) this.host.send('desktop:preview-popup', entry.id, target)
      return { action: 'deny' }
    })
    contents.on('will-attach-webview', (event) => event.preventDefault())
    const guard = (event) => {
      const allowed = event.isMainFrame ? previewAddress(event.url) : allowPreviewRequest(event.url, 'subFrame')
      if (allowed) return
      event.preventDefault()
      if (event.isMainFrame) this.update(entry, 'failed', entry.requested, 'blocked')
    }
    contents.on('will-frame-navigate', guard)
    contents.on('will-redirect', guard)
    contents.on('did-start-navigation', (event) => {
      if (!event.isMainFrame || event.isSameDocument) return
      const url = previewAddress(event.url)
      if (!url) return
      entry.requested = url
      this.update(entry, 'loading', url)
    })
    const finished = () => {
      const url = previewAddress(contents.getURL())
      if (!url || entry.state.status === 'failed') return
      entry.requested = url
      entry.loaded = true
      this.update(entry, 'ready', url)
    }
    contents.on('did-finish-load', finished)
    contents.on('did-navigate-in-page', (_event, _url, mainFrame) => { if (mainFrame) finished() })
    contents.on('page-title-updated', () => { if (entry.state.status === 'ready') this.update(entry, 'ready', entry.state.url) })
    contents.on('did-fail-load', (_event, code, _message, url, mainFrame) => {
      // -3 is an aborted load (a newer navigation replaced it).
      if (mainFrame && code !== -3 && entry.state.status === 'loading') this.update(entry, 'failed', previewAddress(url) ?? entry.requested, 'load')
    })
    contents.on('render-process-gone', () => {
      this.destroyView(entry)
      this.update(entry, 'failed', entry.requested, 'load')
    })
    return view
  }

  destroyView(entry) {
    this.detach(entry)
    const contents = entry.view?.webContents
    entry.view = null
    entry.loaded = false
    if (contents && !contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
  }
}

module.exports = { PARTITION, WebPreview, previewSession, previewAddress, normalizePreviewInput, allowPreviewRequest, previewBounds }
