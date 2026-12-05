import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { WebPreview, previewSession, normalizePreviewInput, previewAddress, allowPreviewRequest, previewBounds } = require('../web-preview.cjs')

test('the address bar opens http(s) pages: local names over http, the rest over https', () => {
  assert.equal(normalizePreviewInput('localhost:5173'), 'http://localhost:5173/')
  assert.equal(normalizePreviewInput('  127.0.0.1:8080/app?x=1 '), 'http://127.0.0.1:8080/app?x=1')
  assert.equal(normalizePreviewInput('[::1]:3000'), 'http://[::1]:3000/')
  assert.equal(normalizePreviewInput('192.168.1.20'), 'http://192.168.1.20/')
  assert.equal(normalizePreviewInput('devbox'), 'http://devbox/')
  assert.equal(normalizePreviewInput('my-app.local/docs'), 'http://my-app.local/docs')
  assert.equal(normalizePreviewInput('example.com:8443'), 'http://example.com:8443/')
  assert.equal(normalizePreviewInput('example.com/path'), 'https://example.com/path')
  assert.equal(normalizePreviewInput('https://Example.com'), 'https://example.com/')
  for (const input of ['', '   ', 'react hooks', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'chrome://gpu',
    'about:blank', 'mailto:a@b.c', 'user:pass@example.com', 'http://user:pass@example.com', '/relative', '?query', 'a\\b',
    'https://app.aivory.invalid/', 'app.aivory.invalid', 'ftp://example.com', 'x'.repeat(3000)]) {
    assert.equal(normalizePreviewInput(input), null, input)
  }
})

test('pages may load web subresources but never other schemes or the app itself', () => {
  assert.equal(previewAddress('http://localhost:3000/'), 'http://localhost:3000/')
  assert.equal(previewAddress('ws://localhost:3000/'), null)
  assert.ok(allowPreviewRequest('http://localhost:3000/main.js', 'script'))
  assert.ok(allowPreviewRequest('ws://localhost:3000/hmr', 'webSocket'))
  assert.ok(allowPreviewRequest('data:image/png;base64,AA', 'image'))
  assert.ok(allowPreviewRequest('blob:http://localhost:3000/abc', 'media'))
  assert.equal(allowPreviewRequest('data:text/html,hi', 'mainFrame'), false)
  assert.equal(allowPreviewRequest('ws://localhost:3000/', 'mainFrame'), false)
  assert.equal(allowPreviewRequest('file:///etc/passwd', 'subFrame'), false)
  assert.equal(allowPreviewRequest('https://app.aivory.invalid/api/me', 'xhr'), false)
  assert.equal(allowPreviewRequest('https://app.aivory.invalid/', 'mainFrame'), false)
})

test('bounds are scaled by the zoom factor and clipped to the window', () => {
  assert.deepEqual(previewBounds({ x: 10.2, y: 20, width: 300, height: 200 }, { width: 1000, height: 800 }, 1), { x: 11, y: 20, width: 299, height: 200 })
  assert.deepEqual(previewBounds({ x: 10, y: 10, width: 100, height: 100 }, { width: 1000, height: 800 }, 1.5), { x: 15, y: 15, width: 150, height: 150 })
  assert.deepEqual(previewBounds({ x: 900, y: 700, width: 300, height: 300 }, { width: 1000, height: 800 }, 1), { x: 900, y: 700, width: 100, height: 100 })
  for (const bounds of [null, { x: 0, y: 0, width: 0, height: 10 }, { x: NaN, y: 0, width: 10, height: 10 }, 'x']) {
    assert.equal(previewBounds(bounds, { width: 1000, height: 800 }, 1), null)
  }
  assert.equal(previewBounds({ x: 0, y: 0, width: 10, height: 10 }, { width: 1000, height: 800 }, 0), null)
})

test('the preview session refuses permissions and downloads and filters every request', () => {
  const handlers = {}
  const preview = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: (fn) => { handlers.request = fn },
    setPermissionCheckHandler: (fn) => { handlers.check = fn },
    setDevicePermissionHandler: (fn) => { handlers.device = fn },
    setDisplayMediaRequestHandler: (fn) => { handlers.display = fn },
    webRequest: { onBeforeRequest: (fn) => { handlers.before = fn } },
  })
  const partitions = []
  const session = { fromPartition: (name) => { partitions.push(name); return preview } }
  assert.equal(previewSession(session), preview)
  assert.equal(previewSession(session), preview)
  assert.deepEqual(partitions, ['aivory-web-preview', 'aivory-web-preview'])
  let granted
  handlers.request(null, 'media', (value) => { granted = value })
  assert.equal(granted, false)
  assert.equal(handlers.check(), false)
  const replies = []
  handlers.before({ url: 'http://localhost:5173/', resourceType: 'mainFrame' }, (reply) => replies.push(reply))
  handlers.before({ url: 'file:///etc/hosts', resourceType: 'mainFrame' }, (reply) => replies.push(reply))
  assert.deepEqual(replies, [{ cancel: false }, { cancel: true }])
  let prevented = false
  preview.emit('will-download', { preventDefault: () => { prevented = true } })
  assert.ok(prevented)
  assert.equal(preview.listenerCount('will-download'), 1, 'configured once per session')
})

// ---- Page lifecycle with fake Electron objects ---------------------------------------

function fakeElectron() {
  const sent = []
  const children = []
  const host = Object.assign(new EventEmitter(), {
    destroyed: false, focused: 0, zoom: 1,
    isDestroyed() { return this.destroyed },
    getZoomFactor() { return this.zoom },
    send: (channel, ...args) => sent.push([channel, ...args]),
    focus() { this.focused++ },
  })
  const window = Object.assign(new EventEmitter(), {
    webContents: host,
    isDestroyed: () => false,
    getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    contentView: {
      addChildView: (view) => children.push(view),
      removeChildView: (view) => children.splice(children.indexOf(view), 1),
    },
  })
  const views = []
  class WebContentsView {
    constructor(options) {
      this.options = options
      this.bounds = null
      const history = []
      let active = -1
      const contents = Object.assign(new EventEmitter(), {
        session: options.webPreferences.session, url: '', title: '', closed: false, devtools: 0, stopped: 0, focusedNow: false, openHandler: null,
        navigationHistory: {
          getActiveIndex: () => active,
          length: () => history.length,
          getEntryAtIndex: (index) => ({ url: history[index] }),
          goToIndex: (index) => { active = index; contents.url = history[index] },
        },
        isDestroyed: () => contents.closed,
        isFocused: () => contents.focusedNow,
        getURL: () => contents.url,
        getTitle: () => contents.title,
        setWindowOpenHandler: (fn) => { contents.openHandler = fn },
        loadURL: async (url) => { history.splice(active + 1); history.push(url); active = history.length - 1; contents.url = url },
        reloadIgnoringCache: () => { contents.reloaded = true },
        stop: () => { contents.stopped++ },
        openDevTools: () => { contents.devtools++ },
        close: () => { contents.closed = true },
      })
      this.webContents = contents
      views.push(this)
    }
    setBounds(bounds) { this.bounds = bounds }
    setBorderRadius(radius) { this.radius = radius }
  }
  const copied = []
  const opened = []
  const session = { id: 'preview' }
  const preview = new WebPreview({ window, session, WebContentsView, clipboard: { writeText: (text) => copied.push(text) }, openExternal: (url) => opened.push(url) })
  return { preview, host, window, views, children, sent, copied, opened, session }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))
const states = (sent, id) => sent.filter(([channel, page]) => channel === 'desktop:preview-state' && page === id).map(([, , state]) => state)

test('a page loads in an isolated view, shows at the reported bounds and keeps showing while it navigates', async () => {
  const { preview, views, children, sent, copied, opened, session } = fakeElectron()
  assert.equal(preview.open('p1', 'localhost:5173').status, 'loading')
  await tick()
  assert.equal(views.length, 1)
  const [view] = views
  assert.equal(view.options.webPreferences.session, session)
  assert.equal(view.options.webPreferences.sandbox, true)
  assert.equal(view.options.webPreferences.nodeIntegration, false)
  assert.equal(view.options.webPreferences.preload, undefined)
  assert.ok(preview.owns(view.webContents))

  // Not shown before the first load, even with bounds.
  preview.layout('p1', { x: 400, y: 100, width: 500, height: 600 })
  assert.equal(children.length, 0)
  view.webContents.title = 'Vite App'
  view.webContents.emit('did-finish-load')
  assert.deepEqual(states(sent, 'p1').at(-1), { status: 'ready', url: 'http://localhost:5173/', title: 'Vite App', canGoBack: false, canGoForward: false })
  assert.deepEqual(children, [view])
  assert.deepEqual(view.bounds, { x: 400, y: 100, width: 500, height: 600 })

  // A link click inside the page keeps the view on screen while it loads.
  await view.webContents.loadURL('http://localhost:5173/about')
  view.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'http://localhost:5173/about' })
  assert.equal(states(sent, 'p1').at(-1).status, 'loading')
  assert.deepEqual(children, [view])
  view.webContents.emit('did-finish-load')
  assert.equal(states(sent, 'p1').at(-1).canGoBack, true)
  preview.command('p1', 'back')
  assert.equal(view.webContents.url, 'http://localhost:5173/')

  preview.command('p1', 'copy')
  preview.command('p1', 'external')
  preview.command('p1', 'devtools')
  preview.command('p1', 'format-disk')
  assert.deepEqual(copied, ['http://localhost:5173/about'])
  assert.deepEqual(opened, ['http://localhost:5173/about'])
  assert.equal(view.webContents.devtools, 1)

  // A mistyped address leaves the page where it is.
  const typo = preview.open('p1', 'not a url')
  assert.equal(typo.error, 'address')
  assert.equal(typo.status, 'ready')
  assert.deepEqual(children, [view])

  // Hidden (another tab, a dialog on top) and closed.
  preview.layout('p1', null)
  assert.equal(children.length, 0)
  preview.layout('p1', { x: 400, y: 100, width: 500, height: 600 })
  assert.deepEqual(children, [view])
  preview.close('p1')
  assert.equal(children.length, 0)
  assert.equal(view.webContents.closed, true)
})

test('navigation away from the web, popups, crashes and app reloads are contained', async () => {
  const { preview, host, views, children, sent } = fakeElectron()
  preview.open('p1', 'http://localhost:3000')
  await tick()
  const [view] = views
  const contents = view.webContents
  contents.emit('did-finish-load')
  preview.layout('p1', { x: 0, y: 0, width: 300, height: 300 })

  let prevented = false
  contents.emit('will-frame-navigate', { isMainFrame: true, url: 'file:///etc/passwd', preventDefault: () => { prevented = true } })
  assert.ok(prevented)
  assert.equal(states(sent, 'p1').at(-1).error, 'blocked')
  assert.equal(children.length, 0, 'a refused page is not shown')

  // window.open becomes a new preview page in the renderer; nothing else opens.
  assert.deepEqual(contents.openHandler({ url: 'http://localhost:3000/docs' }), { action: 'deny' })
  assert.deepEqual(contents.openHandler({ url: 'javascript:alert(1)' }), { action: 'deny' })
  assert.deepEqual(sent.filter(([channel]) => channel === 'desktop:preview-popup'), [['desktop:preview-popup', 'p1', 'http://localhost:3000/docs']])

  preview.open('p2', 'http://localhost:4000')
  await tick()
  views[1].webContents.emit('render-process-gone')
  assert.equal(states(sent, 'p2').at(-1).status, 'failed')
  assert.equal(views[1].webContents.closed, true)

  assert.throws(() => preview.open('../bad', 'localhost:1'), /Invalid preview page/)
  host.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
  assert.equal(preview.entries.size, 2)
  host.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  assert.equal(preview.entries.size, 0)
  assert.equal(contents.closed, true)
})

test('pages are capped and a failed first load reports why', async () => {
  const { preview, views, sent } = fakeElectron()
  assert.deepEqual(preview.open('fresh', 'file:///x'), { status: 'failed', url: '', title: '', canGoBack: false, canGoForward: false, error: 'address' })
  preview.open('p0', 'localhost:1')
  await tick()
  views[0].webContents.emit('did-fail-load', {}, -102, 'CONNECTION_REFUSED', 'http://localhost:1/', true)
  assert.equal(states(sent, 'p0').at(-1).error, 'load')
  for (let index = 1; index < 15; index++) preview.open(`p${index}`, 'localhost:2')
  assert.throws(() => preview.open('p15', 'localhost:2'), /Too many preview pages/)
})
