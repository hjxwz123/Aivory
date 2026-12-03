const path = require('node:path')
const fsp = require('node:fs/promises')
const { getShellEnv } = require('./shell-env.cjs')

// Work mode bridge (main process). The renderer reaches the Pi agent host only
// through this allowlist. The host is a utility process started on first use;
// credentials are kept here, encrypted with the OS keychain (safeStorage), and
// replayed into the host after every start.

const FORWARDED = new Set([
  'host.status', 'providers.list', 'models.list',
  'providers.login', 'providers.loginActive', 'providers.loginRespond', 'providers.loginCancel', 'providers.logout',
  'git.status', 'git.control', 'git.diff', 'git.history', 'git.commit', 'git.commitDiff', 'git.write',
  'files.list', 'files.status', 'files.read', 'files.write', 'files.search',
  'terminal.create', 'terminal.attach', 'terminal.input', 'terminal.resize', 'terminal.close', 'terminal.list',
  'sessions.list', 'sessions.open', 'sessions.close', 'sessions.delete', 'sessions.rename',
  'session.get', 'session.prompt', 'session.abort', 'session.setModel', 'session.setThinkingLevel',
  'session.setPermission', 'session.respondPermission',
])
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const CUSTOM_APIS = new Set(['openai-completions', 'openai-responses', 'anthropic-messages'])
const MAX_WORKSPACES = 30
const REQUEST_TIMEOUT_MS = 120_000

class BridgeError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function cleanKey(value) {
  if (typeof value !== 'string') throw new BridgeError('invalid_input', 'API key must be text')
  const key = value.trim()
  if (!key || key.length > 4096 || /[\r\n]/.test(key)) throw new BridgeError('invalid_input', 'API key is empty or invalid')
  return key
}

function cleanId(value, field = 'id') {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) throw new BridgeError('invalid_input', `${field} is invalid`)
  return value
}

class AgentBridge {
  constructor({ fork, hostPath, agentDir, safeStorage, pickDirectory, send, fs = fsp, log = console, shellEnv = getShellEnv, requestTimeoutMs = REQUEST_TIMEOUT_MS }) {
    this.fork = fork
    this.hostPath = hostPath
    this.agentDir = agentDir
    this.safeStorage = safeStorage
    this.pickDirectory = pickDirectory
    this.send = send
    this.fs = fs
    this.shellEnv = shellEnv
    this.log = log
    this.requestTimeoutMs = requestTimeoutMs
    this.child = null
    this.hostReady = null
    this.pending = new Map()
    this.nextId = 0
    this.memoryKeys = new Map()
    this.credentials = null
    this.credentialWrites = Promise.resolve()
    this.memoryCredentials = new Map()
    this.workspaces = null
  }

  // ---- Renderer entry point ---------------------------------------------------

  async request(method, rawParams) {
    const params = plainObject(rawParams)
    switch (method) {
      case 'workspaces.list': return this.listWorkspaces()
      case 'workspaces.pick': return this.pickWorkspace()
      case 'workspaces.forget': return this.forgetWorkspace(params.path)
      case 'credentials.status': return { persistent: this.encryptionAvailable() }
      case 'providers.customList': return this.listCustomProviders()
      case 'providers.saveKey': return this.saveKey(cleanId(params.providerId, 'providerId'), cleanKey(params.apiKey))
      case 'providers.deleteKey': return this.deleteKey(cleanId(params.providerId, 'providerId'))
      case 'providers.saveCustom': return this.saveCustom(params)
      case 'providers.deleteCustom': return this.deleteCustom(cleanId(params.id))
      case 'sessions.create': {
        const cwd = params.cwd == null ? undefined : await this.allowedWorkspace(params.cwd)
        return this.hostCall('sessions.create', { ...params, cwd })
      }
      default:
        if (!FORWARDED.has(method)) throw new BridgeError('unknown_method', 'Unknown work mode request')
        return this.hostCall(method, params)
    }
  }

  // ---- Host process -------------------------------------------------------------

  ensureHost() {
    if (this.hostReady) return this.hostReady
    const ready = Promise.resolve().then(() => this.shellEnv()).then((env) => new Promise((resolve, reject) => {
      if (this.hostReady !== ready) return reject(new BridgeError('host_exited', 'The agent stopped'))
      const child = this.fork(this.hostPath, [], {
        serviceName: 'Aivory Agent',
        env: { ...env, AIVORY_AGENT_HOST: '1', AIVORY_AGENT_DIR: this.agentDir },
      })
      this.child = child
      child.on('message', (message) => this.onHostMessage(child, message, () => resolve(child)))
      child.on('exit', (code) => this.onHostExit(child, code, reject))
    })).then(async (child) => {
      await this.replayCredentials(child)
      return child
    })
    this.hostReady = ready
    ready.catch(() => {
      if (this.hostReady === ready) {
        this.hostReady = null
        this.child?.kill()
      }
    })
    return ready
  }

  onHostMessage(child, message, resolveReady) {
    if (child !== this.child || !message || typeof message !== 'object') return
    if (message.type === 'ready') {
      resolveReady(message)
    } else if (message.type === 'response') {
      const request = this.pending.get(message.id)
      if (!request) return
      this.pending.delete(message.id)
      clearTimeout(request.timer)
      if (message.ok) request.resolve(message.result)
      else request.reject(new BridgeError(message.error?.code ?? 'host_error', message.error?.message ?? 'Agent request failed'))
    } else if (message.type === 'credential') {
      void this.storeHostCredential(message.providerId, message.credential)
    } else if (message.type === 'event' && typeof message.event === 'string') {
      this.send(message.event, message.data)
    }
  }

  onHostExit(child, code, rejectReady) {
    if (child !== this.child) return
    this.child = null
    this.hostReady = null
    rejectReady(new BridgeError('host_exited', 'The agent stopped before it was ready'))
    for (const request of this.pending.values()) {
      clearTimeout(request.timer)
      request.reject(new BridgeError('host_exited', 'The agent stopped'))
    }
    this.pending.clear()
    this.send('host.exit', { code: typeof code === 'number' ? code : null })
  }

  send_(child, method, params) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new BridgeError('host_timeout', 'The agent did not respond in time'))
      }, this.requestTimeoutMs)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer })
      try {
        child.postMessage({ type: 'request', id, method, params })
      } catch {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new BridgeError('host_exited', 'The agent stopped'))
      }
    })
  }

  async hostCall(method, params) {
    const child = await this.ensureHost()
    return this.send_(child, method, params)
  }

  async replayCredentials(child) {
    await this.credentialWrites
    const store = await this.loadCredentials()
    for (const [providerId, key] of this.decryptedKeys(store)) {
      await this.send_(child, 'providers.setKey', { providerId, apiKey: key }).catch((error) => this.log.warn?.(`agent: provider ${providerId} key not applied: ${error.message}`))
    }
    for (const provider of store.custom) {
      await this.send_(child, 'providers.registerCustom', this.customForHost(provider)).catch((error) => this.log.warn?.(`agent: provider ${provider.id} not registered: ${error.message}`))
    }
    const restored = new Map(this.memoryCredentials)
    if (this.encryptionAvailable()) {
      for (const [providerId, encrypted] of Object.entries(store.oauth)) {
        if (restored.has(providerId)) continue
        try {
          const credential = JSON.parse(this.decrypt(encrypted))
          if (credential) restored.set(providerId, credential)
        } catch { /* Keychain is no longer accessible. */ }
      }
    }
    const entries = Array.from(restored, ([providerId, credential]) => ({ providerId, credential }))
      .filter(({ credential }) => credential !== null)
    if (entries.length) await this.send_(child, 'providers.restoreCredentials', { entries })
  }

  async stop() {
    const child = this.child
    this.hostReady = null
    if (child) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill() } catch { /* Already exited. */ }
          done()
        }, 4500)
        const done = () => {
          clearTimeout(timer)
          child.removeListener('exit', done)
          resolve()
        }
        child.once('exit', done)
        try { child.postMessage({ type: 'shutdown' }) } catch { done() }
      })
    }
    await this.credentialWrites
  }

  // ---- Credentials ----------------------------------------------------------------

  encryptionAvailable() {
    try {
      if (!this.safeStorage?.isEncryptionAvailable()) return false
      // Linux without a keyring falls back to an obfuscated plaintext store.
      if (typeof this.safeStorage.getSelectedStorageBackend === 'function' && this.safeStorage.getSelectedStorageBackend() === 'basic_text') return false
      return true
    } catch {
      return false
    }
  }

  credentialsPath() { return path.join(this.agentDir, 'credentials.json') }

  loadCredentials() {
    this.credentials ??= (async () => {
      let stored = {}
      try { stored = plainObject(JSON.parse(await this.fs.readFile(this.credentialsPath(), 'utf8'))) } catch { /* First run. */ }
      return {
        keys: Object.assign(Object.create(null), plainObject(stored.keys)),
        oauth: Object.assign(Object.create(null), plainObject(stored.oauth)),
        custom: Array.isArray(stored.custom) ? stored.custom.filter((item) => item && ID_PATTERN.test(item.id)) : [],
      }
    })()
    return this.credentials
  }

  queueCredentialWrite(operation) {
    const write = this.credentialWrites.then(operation)
    this.credentialWrites = write.catch(() => this.log.warn?.('agent: could not save encrypted credentials'))
    return write
  }

  async writeCredentials() {
    await this.fs.mkdir(this.agentDir, { recursive: true })
    const file = this.credentialsPath()
    const store = await this.loadCredentials()
    await this.fs.writeFile(`${file}.tmp`, JSON.stringify({ version: 1, ...store }, null, 2), { mode: 0o600 })
    await this.fs.rename(`${file}.tmp`, file)
  }

  saveCredentials() {
    return this.queueCredentialWrite(() => this.writeCredentials())
  }

  storeHostCredential(providerId, credential) {
    if (typeof providerId !== 'string' || !ID_PATTERN.test(providerId) ||
        (credential !== null && !['oauth', 'api_key'].includes(credential?.type))) return
    this.memoryCredentials.set(providerId, credential)
    return this.queueCredentialWrite(async () => {
      const store = await this.loadCredentials()
      if (credential === null) {
        if (!Object.hasOwn(store.oauth, providerId)) return
        delete store.oauth[providerId]
      } else {
        if (!this.encryptionAvailable()) return
        store.oauth[providerId] = this.encrypt(JSON.stringify(credential))
      }
      await this.writeCredentials()
    }).catch(() => {})
  }

  encrypt(key) {
    return this.safeStorage.encryptString(key).toString('base64')
  }

  decrypt(value) {
    try { return this.safeStorage.decryptString(Buffer.from(value, 'base64')) } catch { return null }
  }

  *decryptedKeys(store) {
    for (const [providerId, value] of Object.entries(store.keys)) {
      const key = typeof value === 'string' && this.encryptionAvailable() ? this.decrypt(value) : null
      if (key) yield [providerId, key]
    }
    for (const [providerId, key] of this.memoryKeys) {
      if (!(providerId in store.keys)) yield [providerId, key]
    }
  }

  customKey(provider) {
    if (this.memoryKeys.has(`custom:${provider.id}`)) return this.memoryKeys.get(`custom:${provider.id}`)
    return typeof provider.key === 'string' && this.encryptionAvailable() ? this.decrypt(provider.key) : null
  }

  customForHost(provider) {
    const key = this.customKey(provider)
    return { id: provider.id, name: provider.name, baseUrl: provider.baseUrl, api: provider.api, models: provider.models, ...(key ? { apiKey: key } : {}) }
  }

  async saveKey(providerId, key) {
    const store = await this.loadCredentials()
    if (this.encryptionAvailable()) {
      store.keys[providerId] = this.encrypt(key)
      this.memoryKeys.delete(providerId)
      await this.saveCredentials()
    } else {
      this.memoryKeys.set(providerId, key)
    }
    if (this.child) await this.hostCall('providers.setKey', { providerId, apiKey: key })
    return { ok: true, persistent: this.encryptionAvailable() }
  }

  async deleteKey(providerId) {
    const store = await this.loadCredentials()
    delete store.keys[providerId]
    this.memoryKeys.delete(providerId)
    await this.saveCredentials()
    if (this.child) await this.hostCall('providers.removeKey', { providerId })
    return { ok: true }
  }

  async listCustomProviders() {
    const store = await this.loadCredentials()
    return store.custom.map((provider) => ({
      id: provider.id, name: provider.name, baseUrl: provider.baseUrl, api: provider.api,
      models: provider.models, hasKey: Boolean(this.customKey(provider)),
    }))
  }

  async saveCustom(params) {
    const id = cleanId(params.id)
    if (!CUSTOM_APIS.has(params.api)) throw new BridgeError('invalid_input', 'Unsupported provider API')
    const models = (Array.isArray(params.models) ? params.models : [])
      .slice(0, 20)
      .map((model) => ({
        id: typeof model?.id === 'string' ? model.id.trim().slice(0, 200) : '',
        ...(Number.isInteger(model?.contextWindow) && model.contextWindow > 0 ? { contextWindow: model.contextWindow } : {}),
        ...(model?.reasoning ? { reasoning: true } : {}),
      }))
      .filter((model) => model.id)
    if (models.length === 0) throw new BridgeError('invalid_input', 'Add at least one model id')
    const store = await this.loadCredentials()
    const previous = store.custom.find((provider) => provider.id === id)
    const key = typeof params.apiKey === 'string' && params.apiKey.trim() ? cleanKey(params.apiKey) : (previous ? this.customKey(previous) : null)
    const next = {
      id,
      name: typeof params.name === 'string' && params.name.trim() ? params.name.trim().slice(0, 100) : id,
      baseUrl: typeof params.baseUrl === 'string' ? params.baseUrl.trim().slice(0, 2048) : '',
      api: params.api,
      models,
      key: null,
    }
    // The host validates the definition (URL, id clashes) before it is stored.
    await this.hostCall('providers.registerCustom', { ...next, ...(key ? { apiKey: key } : {}) })
    if (key && this.encryptionAvailable()) next.key = this.encrypt(key)
    else if (key) this.memoryKeys.set(`custom:${id}`, key)
    store.custom = [next, ...store.custom.filter((provider) => provider.id !== id)]
    await this.saveCredentials()
    return { ok: true, persistent: this.encryptionAvailable() || !key }
  }

  async deleteCustom(id) {
    const store = await this.loadCredentials()
    store.custom = store.custom.filter((provider) => provider.id !== id)
    this.memoryKeys.delete(`custom:${id}`)
    await this.saveCredentials()
    if (this.child) await this.hostCall('providers.unregisterCustom', { id })
    return { ok: true }
  }

  // ---- Workspaces ---------------------------------------------------------------------

  workspacesPath() { return path.join(this.agentDir, 'workspaces.json') }

  async loadWorkspaces() {
    if (this.workspaces) return this.workspaces
    let stored = {}
    try { stored = JSON.parse(await this.fs.readFile(this.workspacesPath(), 'utf8')) } catch { /* first run */ }
    this.workspaces = Array.isArray(stored.paths) ? stored.paths.filter((item) => typeof item === 'string' && path.isAbsolute(item)).slice(0, MAX_WORKSPACES) : []
    return this.workspaces
  }

  async saveWorkspaces() {
    await this.fs.mkdir(this.agentDir, { recursive: true })
    await this.fs.writeFile(this.workspacesPath(), JSON.stringify({ paths: this.workspaces }, null, 2))
  }

  async remember(dir) {
    const list = await this.loadWorkspaces()
    this.workspaces = [dir, ...list.filter((item) => item !== dir)].slice(0, MAX_WORKSPACES)
    await this.saveWorkspaces()
  }

  async listWorkspaces() {
    const list = await this.loadWorkspaces()
    return Promise.all(list.map(async (dir) => {
      let exists = false
      try { exists = (await this.fs.stat(dir)).isDirectory() } catch { /* moved or deleted */ }
      return { path: dir, name: path.basename(dir) || dir, exists }
    }))
  }

  async pickWorkspace() {
    const picked = await this.pickDirectory()
    if (!picked) return null
    const dir = path.resolve(picked)
    await this.remember(dir)
    return { path: dir, name: path.basename(dir) || dir, exists: true }
  }

  async forgetWorkspace(dir) {
    if (typeof dir !== 'string') throw new BridgeError('invalid_input', 'path is required')
    const list = await this.loadWorkspaces()
    this.workspaces = list.filter((item) => item !== dir)
    await this.saveWorkspaces()
    return { ok: true }
  }

  async allowedWorkspace(dir) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new BridgeError('invalid_input', 'Choose a workspace folder')
    const resolved = path.resolve(dir)
    const list = await this.loadWorkspaces()
    // Only folders the user chose in the native dialog can host a new session.
    if (!list.includes(resolved)) throw new BridgeError('workspace_not_allowed', 'Choose this folder again to use it')
    await this.remember(resolved)
    return resolved
  }
}

function registerAgentBridge(ipcMain, trusted, getBridge) {
  ipcMain.handle('desktop:agent-call', async (event, method, params) => {
    if (!trusted(event)) return { ok: false, error: { code: 'untrusted', message: 'Untrusted desktop request' } }
    try {
      return { ok: true, result: await getBridge().request(String(method), params) }
    } catch (error) {
      return { ok: false, error: { code: error?.code ?? 'bridge_error', message: String(error?.message ?? error) } }
    }
  })
}

module.exports = { AgentBridge, BridgeError, registerAgentBridge, FORWARDED }
