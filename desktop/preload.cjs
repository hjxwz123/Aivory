const { contextBridge, ipcRenderer } = require('electron')

const runtime = ipcRenderer.sendSync('desktop:runtime')
function connectAudioSocket(listener, options) {
  const id = crypto.randomUUID()
  let bufferedAmount = 0
  const onEvent = (_event, message) => {
    if (message.id !== id) return
    if (message.type === 'sent') {
      bufferedAmount = Math.max(0, bufferedAmount - message.data)
      return
    }
    if (message.type === 'close') bufferedAmount = 0
    listener({ type: message.type, data: message.data })
    if (message.type === 'close') ipcRenderer.removeListener('desktop:audio-event', onEvent)
  }
  ipcRenderer.on('desktop:audio-event', onEvent)
  ipcRenderer.send('desktop:audio-open', id, { segmented: options?.segmented === true })
  return {
    send: (data) => {
      bufferedAmount += typeof data === 'string' ? new TextEncoder().encode(data).byteLength : data.byteLength
      ipcRenderer.send('desktop:audio-send', id, data)
    },
    getBufferedAmount: () => bufferedAmount,
    close: () => { bufferedAmount = 0; ipcRenderer.removeListener('desktop:audio-event', onEvent); ipcRenderer.send('desktop:audio-close', id) },
  }
}
if (runtime) contextBridge.exposeInMainWorld('aivoryDesktop', Object.freeze({
  serverBaseUrl: runtime.serverBaseUrl,
  local: runtime.local === true,
  ...(runtime.serverSettings ? { openServerSettings: () => ipcRenderer.invoke('desktop:server-settings') } : {}),
  getInfo: () => ipcRenderer.invoke('desktop:info'),
  loginInBrowser: () => ipcRenderer.invoke('desktop:browser-login'),
  cancelBrowserLogin: () => ipcRenderer.invoke('desktop:cancel-browser-login'),
  checkUpdates: () => ipcRenderer.invoke('desktop:check-updates'),
  takeWorkFolder: () => ipcRenderer.invoke('desktop:take-work-folder'),
  onWorkFolderOpened: (listener) => {
    const handler = () => listener()
    ipcRenderer.on('desktop:work-folder-opened', handler)
    return () => ipcRenderer.removeListener('desktop:work-folder-opened', handler)
  },
  replyNotificationsSupported: () => ipcRenderer.invoke('desktop:reply-notifications-supported'),
  showReplyNotification: (payload) => ipcRenderer.invoke('desktop:reply-notification', payload),
  clearReplyNotifications: () => ipcRenderer.invoke('desktop:clear-reply-notifications'),
  showWorkNotification: (payload) => ipcRenderer.invoke('desktop:work-notification', payload),
  openPayment: (action) => ipcRenderer.invoke('desktop:payment', action),
  connectAudioSocket,
  startApiRequest: (id) => ipcRenderer.send('desktop:api-start', id),
  abortApiRequest: (id) => ipcRenderer.send('desktop:api-abort', id),
  // Work mode's web preview: native pages laid over the workbench panel.
  preview: Object.freeze({
    open: (id, url) => ipcRenderer.invoke('desktop:preview-open', id, url),
    command: (id, action) => ipcRenderer.invoke('desktop:preview-command', id, action),
    layout: (id, bounds) => ipcRenderer.send('desktop:preview-layout', id, bounds),
    close: (id) => ipcRenderer.send('desktop:preview-close', id),
    subscribe: (listener) => {
      const onState = (_event, id, state) => listener({ type: 'state', id, state })
      const onPopup = (_event, id, url) => listener({ type: 'popup', id, url })
      ipcRenderer.on('desktop:preview-state', onState)
      ipcRenderer.on('desktop:preview-popup', onPopup)
      return () => {
        ipcRenderer.removeListener('desktop:preview-state', onState)
        ipcRenderer.removeListener('desktop:preview-popup', onPopup)
      }
    },
  }),
  // Work mode (local Pi agent). Replies are { ok, result } or { ok: false, error: { code, message } }.
  agent: Object.freeze({
    call: (method, params) => ipcRenderer.invoke('desktop:agent-call', method, params),
    subscribe: (listener) => {
      const handler = (_event, message) => listener(message)
      ipcRenderer.on('desktop:agent-event', handler)
      return () => ipcRenderer.removeListener('desktop:agent-event', handler)
    },
  }),
}))

ipcRenderer.on('desktop:connection-restored', () => {
  window.dispatchEvent(new Event('online'))
  window.dispatchEvent(new Event('aivory:desktop-reconnected'))
})
ipcRenderer.on('desktop:resumed', () => {
  window.dispatchEvent(new Event('aivory:desktop-resumed'))
})
ipcRenderer.on('desktop:authorized', () => {
  window.dispatchEvent(new Event('aivory:desktop-authorized'))
})
ipcRenderer.on('desktop:payment-return', (_event, path) => {
  window.dispatchEvent(new CustomEvent('aivory:desktop-payment-return', { detail: path }))
})
ipcRenderer.on('desktop:reply-notification', (_event, target) => {
  window.dispatchEvent(new CustomEvent('aivory:desktop-reply-notification', { detail: target }))
})
ipcRenderer.on('desktop:work-notification', (_event, target) => {
  window.dispatchEvent(new CustomEvent('aivory:desktop-work-notification', { detail: target }))
})

function reportStatus() {
  ipcRenderer.send('desktop:network', {
    online: navigator.onLine,
    theme: document.documentElement.dataset.theme,
    accent: document.documentElement.dataset.accent,
    locale: document.documentElement.lang,
  })
}

window.addEventListener('online', reportStatus)
window.addEventListener('offline', reportStatus)
window.addEventListener('DOMContentLoaded', () => {
  reportStatus()
  new MutationObserver(reportStatus).observe(document.documentElement, {
    attributes: true, attributeFilter: ['data-theme', 'data-accent', 'lang'],
  })
})
