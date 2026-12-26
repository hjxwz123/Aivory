const { app, BrowserWindow, Menu, dialog, shell, session, nativeTheme, screen, Tray, nativeImage, ipcMain, net, Notification, utilityProcess, safeStorage, WebContentsView, clipboard, powerMonitor } = require('electron')
const { existsSync, mkdirSync } = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { fileURLToPath, pathToFileURL } = require('node:url')
const { normalizeBaseUrl, isTrustedUrl, isWebUrl, popupAction, permissionAllowed } = require('./policy.cjs')
const { getMessages } = require('./locales.cjs')
const { ConnectionStatus } = require('./connection.cjs')
const { UpdateChecker } = require('./updates.cjs')
const { BrowserAuth } = require('./browser-auth.cjs')
const { resolveServerConfig, saveServerConfig, readLocalChoice, saveLocalChoice, desktopUserAgent } = require('./server-config.cjs')
const embeddedServerUrl = require('./server-origin.cjs')
const { aivoryBuildId } = require('./package.json')
const { windowChromeOptions, attachWindowChrome } = require('./window-chrome.cjs')
const { attachCloseToMinimize } = require('./window-lifecycle.cjs')
const { APP_URL, localAppUrl, createLocalHandler } = require('./local-web.cjs')
const { registerAudioSocketBridge } = require('./audio-socket.cjs')
const { ApiRequests } = require('./api-requests.cjs')
const { ReplyNotifications } = require('./reply-notifications.cjs')
const { AgentBridge, registerAgentBridge } = require('./agent-bridge.cjs')
const { installBundledSkills, migrateUserData } = require('./user-data.cjs')
const { loadDeviceIdentity } = require('./device-identity.cjs')
const { WebPreview, previewSession } = require('./web-preview.cjs')

app.setName('Aivory')
const oldUserData = app.getPath('userData')
const userData = app.commandLine.hasSwitch('user-data-dir')
  ? app.commandLine.getSwitchValue('user-data-dir')
  : path.join(app.getPath('home'), '.aivory')
mkdirSync(userData, { recursive: true, mode: 0o700 })
app.setPath('userData', userData)
let mainWindow
let serverWindow
let baseUrl
// Local use: no server, work mode only (generic builds without an embedded server).
let localMode = false
let desktopSession
let messages
let connection
let isQuitting = false
let tray
let browserAuth
let updateChecker
let updateTimer
let updateStartupTimer
let replyNotifications
let agentBridge
let webPreview
const windowLifecycles = new WeakMap()
const configuredSessions = new WeakSet()
const paymentContents = new WeakSet()
const apiRequests = new ApiRequests()
const openedFolders = new Set()

function restoreWindow() {
  if (!desktopSession) { openServerSettings(); return }
  if (!mainWindow) createWindow()
  windowLifecycles.get(mainWindow)?.restore()
}

function openFolder(folder) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) return
  const dir = path.resolve(folder)
  openedFolders.delete(dir)
  openedFolders.add(dir)
  // Finder can send open-file before Electron is ready or before setup ends.
  if (!messages || isQuitting) return
  restoreWindow()
  mainWindow?.webContents.send('desktop:work-folder-opened')
}

function commandLineFolders(argv) {
  const args = argv.slice(app.isPackaged ? 1 : 2)
  return args.flatMap((argument, index) => {
    if (args[index - 1] === '--user-data-dir') return []
    let folder = argument
    if (argument.startsWith('file://')) {
      try { folder = fileURLToPath(argument) } catch { return [] }
    }
    return path.isAbsolute(folder) ? [folder] : []
  })
}

function nativeMessages() { return getMessages(connection?.appearance.locale || app.getLocale()) }

function serverSettingsItems() {
  return embeddedServerUrl ? [] : [{ label: messages.serverSettings, click: openServerSettings }]
}

function installIconMenu() {
  const menu = Menu.buildFromTemplate([
    { label: messages.showApp, click: restoreWindow },
    ...serverSettingsItems(),
    { label: messages.checkUpdates, enabled: Boolean(baseUrl), click: () => void updateChecker?.check(true) },
    { type: 'separator' },
    { label: messages.quit, click: () => app.quit() },
  ])
  if (process.platform === 'darwin') {
    app.dock.setMenu(menu)
  }
  if (!tray) {
    const icon = process.platform === 'darwin'
      ? nativeImage.createFromPath(path.join(app.getAppPath(), 'assets', 'trayTemplate.png'))
      : nativeImage.createFromPath(path.join(app.getAppPath(), 'assets', 'icon.png')).resize({ width: 32, height: 32 })
    if (process.platform === 'darwin') icon.setTemplateImage(true)
    tray = new Tray(icon)
    tray.setToolTip('Aivory')
    if (process.platform !== 'darwin') tray.on('click', restoreWindow)
    tray.on('double-click', restoreWindow)
    if (process.platform === 'win32' && app.isPackaged) {
      app.setJumpList([{ type: 'tasks', items: [{
        type: 'task', title: messages.quit, description: messages.quit,
        program: process.execPath, args: '--quit', iconPath: process.execPath, iconIndex: 0,
      }] }])
    }
  }
  tray.setContextMenu(menu)
}

function openServerSettings() {
  if (embeddedServerUrl) return
  if (serverWindow && !serverWindow.isDestroyed()) {
    windowLifecycles.get(serverWindow)?.restore()
    return
  }
  serverWindow = new BrowserWindow({
    title: '', ...windowSize(560, 580),
    ...windowChromeOptions(),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111113' : '#ffffff',
    icon: path.join(app.getAppPath(), 'assets', 'icon.png'), autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
      preload: path.join(app.getAppPath(), 'server-preload.cjs'),
    },
  })
  serverWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  serverWindow.webContents.on('will-navigate', (event) => event.preventDefault())
  serverWindow.on('query-session-end', () => { isQuitting = true })
  serverWindow.on('session-end', () => { isQuitting = true })
  windowLifecycles.set(serverWindow, attachCloseToMinimize(serverWindow, { shouldMinimize: () => !desktopSession && !isQuitting }))
  serverWindow.on('closed', () => { serverWindow = undefined })
  void serverWindow.loadFile(path.join(app.getAppPath(), 'server.html'))
}

function registerServerBridge() {
  const handle = (channel, callback) => ipcMain.handle(channel, (event, ...args) => {
    if (!serverWindow || event.sender !== serverWindow.webContents
      || event.senderFrame !== serverWindow.webContents.mainFrame
      || event.senderFrame.url !== pathToFileURL(path.join(app.getAppPath(), 'server.html')).href) {
      throw new Error('Untrusted server configuration request')
    }
    return callback(...args)
  })
  handle('desktop:server-info', () => ({
    baseUrl: baseUrl || '', local: localMode, messages: nativeMessages(), locale: connection?.appearance.locale || app.getLocale(),
    theme: connection?.appearance.theme || (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
    accent: connection?.appearance.accent || 'violet',
  }))
  handle('desktop:server-save', (address) => {
    let normalized
    try { normalized = normalizeBaseUrl(address) } catch { return { error: 'serverInvalid' } }
    try { saveServerConfig(app.getPath('userData'), normalized) } catch { return { error: 'serverSaveFailed' } }
    // Keep drafts intact when settings are opened or the same server is saved.
    if (normalized !== baseUrl) configureServer(normalized)
    setImmediate(() => { serverWindow?.close(); restoreWindow() })
    return { ok: true }
  })
  handle('desktop:server-local', () => {
    try { saveLocalChoice(app.getPath('userData')) } catch { return { error: 'serverSaveFailed' } }
    if (!localMode) configureLocal()
    setImmediate(() => { serverWindow?.close(); restoreWindow() })
    return { ok: true }
  })
}

/** Work mode's web preview pages, for the current main window. */
function webPreviewFor() {
  if (!mainWindow || mainWindow.isDestroyed()) return null
  if (webPreview?.window !== mainWindow) {
    webPreview?.dispose()
    webPreview = new WebPreview({ window: mainWindow, session: previewSession(session), WebContentsView, clipboard, openExternal: openBrowser })
  }
  return webPreview
}

// fd and rg ship in the installer's resources (bin/), or come from the last
// development build of them (desktop/generated/tools/<platform>-<arch>).
function searchToolsDir() {
  const dir = app.isPackaged
    ? path.join(process.resourcesPath, 'bin')
    : path.join(__dirname, 'generated', 'tools', `${process.platform}-${process.arch}`)
  return existsSync(dir) ? dir : null
}

function registerDesktopBridge() {
  const localFrontend = (url) => localAppUrl(url) && !/^\/api(?:\/|$)/.test(new URL(url).pathname)
  const trusted = (event) => Boolean(mainWindow && event.sender === mainWindow.webContents
    && event.senderFrame === mainWindow.webContents.mainFrame && localFrontend(event.senderFrame.url))
  const localTransport = (event) => event.sender.session === desktopSession
    && event.senderFrame === event.sender.mainFrame && localFrontend(event.senderFrame?.url)
  registerAudioSocketBridge(ipcMain, trusted, () => ({ baseUrl, session: desktopSession }))
  // Work mode: the Pi agent host starts on first use, in a utility process.
  const getAgentBridge = () => {
    agentBridge ??= new AgentBridge({
      fork: (modulePath, args, options) => utilityProcess.fork(modulePath, args, options),
      hostPath: path.join(app.getAppPath(), 'agent', 'host.mjs'),
      agentDir: path.join(app.getPath('userData'), 'agent'),
      toolsDir: searchToolsDir(),
      legacySafeStorage: safeStorage,
      pickDirectory: async () => {
        const options = { properties: ['openDirectory', 'createDirectory'] }
        const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options)
        return result.canceled ? null : result.filePaths[0] ?? null
      },
      pickFiles: async () => {
        const options = { properties: ['openFile', 'multiSelections'] }
        const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options)
        return result.canceled ? [] : result.filePaths
      },
      openPath: (dir) => shell.openPath(dir),
      revealPath: (file) => shell.showItemInFolder(file),
      openExternal: (url) => shell.openExternal(url),
      serverBaseUrl: () => baseUrl || '',
      fetchWorkKey: (url, options) => net.fetch(url.href, options),
      send: (event, data) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:agent-event', { event, data })
      },
    })
    return agentBridge
  }
  registerAgentBridge(ipcMain, trusted, getAgentBridge)
  ipcMain.on('desktop:api-start', (event, id) => { if (localTransport(event)) apiRequests.start(id, event.sender) })
  ipcMain.on('desktop:api-abort', (event, id) => { if (localTransport(event)) apiRequests.abort(id, event.sender) })
  ipcMain.on('desktop:runtime', (event) => {
    event.returnValue = localTransport(event)
      ? { serverBaseUrl: baseUrl || '', local: localMode, serverSettings: !embeddedServerUrl }
      : null
  })
  const handle = (channel, callback) => ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('Untrusted desktop request')
    return callback(...args)
  })
  let deviceIdentity
  handle('desktop:info', () => {
    deviceIdentity ??= loadDeviceIdentity(app.getPath('userData'))
    return { version: app.getVersion(), buildId: aivoryBuildId, platform: process.platform, deviceId: deviceIdentity.id, deviceName: deviceIdentity.name }
  })
  handle('desktop:browser-login', () => {
    if (!browserAuth) throw new Error('No server is configured')
    return browserAuth.start()
  })
  handle('desktop:cancel-browser-login', async () => { await browserAuth?.cancel(); return { status: 'cancelled' } })
  handle('desktop:check-updates', () => updateChecker ? updateChecker.check(true) : { status: 'failed' })
  handle('desktop:take-work-folder', async () => {
    const folders = [...openedFolders]
    openedFolders.clear()
    let cwd = null
    for (const folder of folders) {
      const workspace = await getAgentBridge().openWorkspace(folder)
      if (workspace) cwd = workspace.path
    }
    return cwd
  })
  handle('desktop:server-settings', () => { openServerSettings() })
  handle('desktop:reply-notifications-supported', () => Notification.isSupported())
  handle('desktop:reply-notification', (payload) => replyNotifications?.show(payload) ?? false)
  handle('desktop:clear-reply-notifications', () => { replyNotifications?.clear() })
  handle('desktop:work-notification', (payload) => replyNotifications?.showWork(payload) ?? false)
  handle('desktop:preview-open', (id, url) => {
    const preview = webPreviewFor()
    if (!preview) throw new Error('Web preview is not available')
    return preview.open(id, url)
  })
  handle('desktop:preview-command', (id, action) => webPreviewFor()?.command(id, action) ?? null)
  ipcMain.on('desktop:preview-layout', (event, id, bounds) => { if (trusted(event)) webPreviewFor()?.layout(id, bounds) })
  ipcMain.on('desktop:preview-close', (event, id) => { if (trusted(event)) webPreview?.close(id) })
  handle('desktop:payment', async (action) => {
    if (!action || !['redirect', 'form_post'].includes(action.type) || !isWebUrl(action.url)) throw new Error('Invalid checkout')
    const fields = action.fields ?? {}
    if (typeof fields !== 'object' || Array.isArray(fields)
      || Object.values(fields).some((value) => typeof value !== 'string')) throw new Error('Invalid checkout fields')
    const payment = new BrowserWindow({
      title: '', ...windowSize(1000, 760), ...windowChromeOptions(), autoHideMenuBar: true,
      webPreferences: { session: desktopSession, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true },
    })
    paymentContents.add(payment.webContents)
    if (action.type === 'form_post') {
      await payment.loadURL(action.url, {
        postData: [{ type: 'rawData', bytes: Buffer.from(new URLSearchParams(fields).toString()) }],
        extraHeaders: 'Content-Type: application/x-www-form-urlencoded',
      })
    } else await payment.loadURL(action.url)
  })
}

function windowSize(width, height) {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workAreaSize
  return {
    width: Math.min(width, area.width), height: Math.min(height, area.height),
    minWidth: Math.min(360, area.width), minHeight: Math.min(280, area.height),
  }
}

const rendererOptions = () => ({
  session: desktopSession,
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
  webSecurity: true,
  webviewTag: false,
  preload: path.join(app.getAppPath(), 'preload.cjs'),
})

function openBrowser(url) {
  if (isWebUrl(url)) void shell.openExternal(url).catch((error) => console.error(error.message))
}

function protectContents(contents) {
  // Preview pages have their own, stricter guards (web-preview.cjs).
  if (contents.session === previewSession(session)) return
  contents.on('page-title-updated', (event) => event.preventDefault())
  contents.setWindowOpenHandler(({ url }) => {
    const action = popupAction(url, APP_URL)
    if (action === 'external') openBrowser(url)
    return action === 'allow'
      ? { action: 'allow', overrideBrowserWindowOptions: {
        title: '', autoHideMenuBar: true, ...windowSize(1100, 800),
        ...windowChromeOptions(),
        webPreferences: rendererOptions(),
      } }
      : { action: 'deny' }
  })
  // Application routes stay local; websites open in the system browser.
  const guardNavigation = (event, url) => {
    if (paymentContents.has(contents) && isWebUrl(url)) {
      const target = new URL(url)
      if (target.origin === new URL(baseUrl).origin && target.pathname === '/subscription') {
        event.preventDefault()
        restoreWindow()
        mainWindow.webContents.send('desktop:payment-return', target.pathname + target.search)
        setImmediate(() => BrowserWindow.fromWebContents(contents)?.close())
      }
      return
    }
    if (!isTrustedUrl(url, APP_URL)) {
      event.preventDefault()
      if (isWebUrl(url)) openBrowser(url)
    }
  }
  contents.on('will-navigate', guardNavigation)
  contents.on('will-redirect', guardNavigation)
  contents.on('will-attach-webview', (event) => event.preventDefault())
}

async function loadServer() {
  if (!baseUrl && !localMode) { openServerSettings(); return }
  const window = mainWindow
  if (!window || window.isDestroyed()) return
  try {
    await window.loadURL(APP_URL)
  } catch (error) {
    if (error.code !== 'ERR_ABORTED' && !window.isDestroyed()) connection.failed()
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: '', ...windowSize(1320, 900),
    ...windowChromeOptions(),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111113' : '#ffffff',
    icon: path.join(app.getAppPath(), 'assets', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: rendererOptions(),
  })
  connection = new ConnectionStatus(mainWindow, baseUrl, openBrowser, desktopSession)
  replyNotifications = new ReplyNotifications({ Notification, window: mainWindow, activate: restoreWindow,
    icon: path.join(app.getAppPath(), 'assets', 'icon.png') })
  mainWindow.on('query-session-end', () => { isQuitting = true })
  mainWindow.on('session-end', () => { isQuitting = true })
  windowLifecycles.set(mainWindow, attachCloseToMinimize(mainWindow, { shouldMinimize: () => !isQuitting }))
  mainWindow.on('closed', () => { mainWindow = undefined; connection = undefined })
  void loadServer()
}

/** Tears down the windows and timers of the previous server (or local use). */
function resetConnection(nextBaseUrl) {
  browserAuth?.cancel()
  // The account's models belong to the server that issued them.
  if (baseUrl && baseUrl !== nextBaseUrl) void agentBridge?.clearAccount().catch(() => {})
  clearTimeout(updateStartupTimer)
  clearInterval(updateTimer)
  for (const window of BrowserWindow.getAllWindows()) {
    if (window !== serverWindow) window.destroy()
  }
}

/** Shared session setup: the bundled frontend, its permissions and downloads. */
function configureSession(partition, serverAddress) {
  desktopSession = session.fromPartition(partition)
  desktopSession.setUserAgent(desktopUserAgent(desktopSession.getUserAgent(), app.getVersion()))
  if (!configuredSessions.has(desktopSession)) {
    const serverSession = desktopSession
    desktopSession.protocol.handle('https', createLocalHandler({
      webDir: path.join(app.getAppPath(), 'web'), baseUrl: serverAddress,
      requests: apiRequests, session: serverSession,
      fetch: (url, options) => serverSession.fetch(url, options),
      fileFetch: (url) => net.fetch(url),
      onFailure: () => { if (serverAddress && baseUrl === serverAddress) connection?.show('unreachable') },
    }))
    desktopSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(isTrustedUrl(contents.getURL(), APP_URL)
        && permissionAllowed(details.requestingUrl, APP_URL, permission, details.mediaTypes))
    })
    desktopSession.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
      const mediaTypes = [details.mediaType || 'audio']
      return Boolean(contents && isTrustedUrl(contents.getURL(), APP_URL)
        && permissionAllowed(requestingOrigin, APP_URL, permission, mediaTypes))
    })
    desktopSession.on('will-download', (_event, item) => {
      item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('downloads'), path.basename(item.getFilename())) })
    })
    configuredSessions.add(desktopSession)
  }
}

/** Local use: work mode only, with no server, account, sign-in or update feed. */
function configureLocal() {
  resetConnection('')
  baseUrl = ''
  localMode = true
  configureSession('persist:aivory-local', '')
  browserAuth = undefined
  updateChecker = undefined
  installMenus()
  createWindow()
}

function configureServer(address) {
  resetConnection(address)
  baseUrl = address
  localMode = false
  const serverId = createHash('sha256').update(baseUrl).digest('hex').slice(0, 16)
  configureSession(`persist:aivory-${serverId}`, baseUrl)
  const origin = baseUrl
  const serverSession = desktopSession
  browserAuth = new BrowserAuth({
    baseUrl, fetch: (url, options) => serverSession.fetch(url, options),
    openBrowser: (url) => shell.openExternal(url),
    onAuthorized: () => {
      if (origin !== baseUrl || isQuitting) return
      restoreWindow()
      mainWindow.webContents.send('desktop:authorized')
    },
  })
  updateChecker = new UpdateChecker({
    fetch: (url, options) => net.fetch(url, options),
    version: app.getVersion(), platform: process.platform, arch: process.arch,
    baseUrl,
    showResult: async (result, manual) => {
      if (origin !== baseUrl || isQuitting) return
      const m = nativeMessages()
      if (result.status === 'available') {
        const answer = await dialog.showMessageBox(mainWindow, {
          type: 'info', title: m.updateTitle,
          message: m.updateAvailable.replace('{version}', result.update.version),
          buttons: [m.updateNow, m.later], cancelId: 1,
        })
        if (answer.response === 0) await shell.openExternal(result.update.url)
      } else if (manual) {
        await dialog.showMessageBox(mainWindow, {
          type: result.status === 'failed' ? 'warning' : 'info', title: m.updateTitle,
          message: result.status === 'failed' ? m.updateFailed : m.upToDate, buttons: [m.ok],
        })
      }
    },
  })
  installMenus()
  createWindow()
  updateStartupTimer = setTimeout(() => void updateChecker.check(), 15000)
  updateTimer = setInterval(() => void updateChecker.check(), 4 * 60 * 60 * 1000)
  updateStartupTimer.unref()
  updateTimer.unref()
}

function installMenus() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' }, { role: 'editMenu' },
    { label: messages.view, submenu: [
      { label: messages.home, click: () => void loadServer() },
      ...serverSettingsItems(),
      { role: 'reload' }, { role: 'forceReload' },
      ...(!app.isPackaged ? [{ role: 'toggleDevTools' }] : []),
      { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      { type: 'separator' }, { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [
      { label: messages.openBrowser, enabled: Boolean(baseUrl), click: () => openBrowser(baseUrl) },
      { label: messages.checkUpdates, enabled: Boolean(baseUrl), click: () => void updateChecker?.check(true) },
    ] },
  ]))
  installIconMenu()
}

const launchFolders = process.platform === 'darwin' ? [] : commandLineFolders(process.argv)
if (!app.requestSingleInstanceLock({ launchFolders })) {
  app.quit()
} else if (process.argv.includes('--quit')) {
  app.quit()
} else {
  app.on('open-file', (event, folder) => {
    event.preventDefault()
    openFolder(folder)
  })
  launchFolders.forEach(openFolder)
  app.on('second-instance', (_event, argv, _cwd, data) => {
    if (argv.includes('--quit')) app.quit()
    else {
      if (Array.isArray(data?.launchFolders)) data.launchFolders.forEach(openFolder)
      if (messages) restoreWindow()
    }
  })
  app.whenReady().then(async () => {
    if (!app.commandLine.hasSwitch('user-data-dir')) {
      await migrateUserData(oldUserData, userData, { migrateServer: !embeddedServerUrl })
        .catch((error) => console.warn('Could not import the previous desktop profile:', error.message))
    }
    await installBundledSkills(userData).catch((error) => console.warn('Could not install the bundled work skills:', error.message))
    messages = getMessages(app.getLocale())
    app.setAppUserModelId('com.aivory.desktop')
    if (process.platform === 'darwin') app.dock.setIcon(path.join(app.getAppPath(), 'assets', 'icon.png'))
    registerDesktopBridge()
    powerMonitor.on('resume', () => {
      if (baseUrl && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:resumed')
    })
    if (!embeddedServerUrl) registerServerBridge()
    app.on('web-contents-created', (_event, contents) => protectContents(contents))
    app.on('browser-window-created', (_event, window) => {
      // web-contents-created fires before the native owner is available.
      // Attach here so every window also receives native fullscreen events.
      attachWindowChrome(window.webContents, window)
      window.setTitle('')
      window.on('page-title-updated', (event) => {
        event.preventDefault()
        window.setTitle('')
      })
    })
    const address = resolveServerConfig(userData, embeddedServerUrl)
    if (address) configureServer(address)
    else if (!embeddedServerUrl && readLocalChoice(userData)) configureLocal()
    else { installMenus(); openServerSettings() }
    app.on('activate', restoreWindow)
  }).catch((error) => { console.error(error); app.quit() })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  let agentShutdown
  let agentStopped = false
  app.on('before-quit', (event) => {
    if (agentBridge && !agentStopped) {
      event.preventDefault()
      agentShutdown ??= agentBridge.stop().finally(() => {
        agentStopped = true
        app.quit()
      })
    }
    isQuitting = true
    browserAuth?.cancel()
    clearTimeout(updateStartupTimer)
    clearInterval(updateTimer)
    for (const window of BrowserWindow.getAllWindows()) windowLifecycles.get(window)?.cancel()
    tray?.destroy()
  })
}
