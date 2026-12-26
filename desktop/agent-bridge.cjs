const path = require('node:path')
const fsp = require('node:fs/promises')
const { generateKeyPairSync, randomUUID } = require('node:crypto')
const { getShellEnv } = require('./shell-env.cjs')
const { CUSTOM_APIS, DEFAULT_URLS, savedModelOptions } = require('./work-providers.cjs')
const memory = require('./agent/work-memory.cjs')
const extensions = require('./agent/work-extensions.cjs')

// Work mode bridge (main process). The renderer reaches the Pi agent host only
// through this allowlist. The host is a utility process started on first use;
// credentials are stored in a private local file and replayed into the host.

const FORWARDED = new Set([
  'host.status', 'providers.list', 'models.list',
  'providers.login', 'providers.loginActive', 'providers.loginRespond', 'providers.loginCancel', 'providers.logout',
  'git.status', 'git.control', 'git.diff', 'git.history', 'git.commit', 'git.commitDiff', 'git.write',
  'files.list', 'files.status', 'files.read', 'files.document', 'files.write', 'files.search',
  'terminal.create', 'terminal.attach', 'terminal.input', 'terminal.resize', 'terminal.close', 'terminal.list',
  'sessions.list', 'sessions.open', 'sessions.snapshot', 'sessions.close', 'sessions.delete', 'sessions.rename',
  'session.get', 'session.prompt', 'session.abort', 'session.setModel', 'session.setThinkingLevel',
  'session.setPermission', 'session.respondPermission', 'session.branch', 'session.editPrompt', 'session.retry',
  'session.steer', 'session.clearQueue', 'session.compact', 'session.image', 'session.answer', 'session.reloadExtensions',
  'session.checkpointPreview', 'session.restoreCheckpoint', 'session.undoRestore', 'github.issues',
  'tools.sync', 'tools.respond',
  'skills.list', 'skills.import', 'skills.setEnabled', 'skills.remove',
  'mcp.list', 'mcp.setServer', 'mcp.add', 'mcp.remove', 'mcp.reload',
  'mcp.importLocal', 'mcp.localConfig', 'mcp.editLocal', 'mcp.signIn', 'mcp.cancelSignIn', 'mcp.signOut',
  'market.list', 'registry.list', 'registry.mcpDraft', 'registry.installMcp', 'market.mcpDraft', 'market.installSkill', 'market.installMcp', 'market.settings', 'market.setToken',
  'packages.list', 'packages.install', 'packages.update', 'packages.remove',
  'sessions.fork', 'sessions.handoff', 'presets.list', 'presets.save', 'presets.remove', 'session.setPreset',
])
const ACCOUNT_APIS = new Set(['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai', 'deepseek'])
const MAX_ACCOUNT_MODELS = 100
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const MAX_WORKSPACES = 30
const MAX_ATTACHMENTS = 20
const REQUEST_TIMEOUT_MS = 120_000
// "Open with the default app" would run these instead of showing them, so
// they are only revealed in the file manager.
const RUNNABLE = new Set([
  'app', 'appimage', 'applescript', 'bat', 'bin', 'cmd', 'com', 'command', 'cpl', 'csh', 'deb', 'desktop', 'dmg', 'exe',
  'fish', 'gadget', 'hta', 'inf', 'ins', 'isp', 'jar', 'js', 'jse', 'ksh', 'lnk', 'mjs', 'cjs', 'msc', 'msi', 'msp', 'mst',
  'pif', 'pkg', 'ps1', 'ps1xml', 'ps2', 'psc1', 'psm1', 'py', 'pyw', 'reg', 'rpm', 'run', 'scf', 'scpt', 'scr', 'sct', 'sh',
  'shb', 'terminal', 'tool', 'url', 'vb', 'vbe', 'vbs', 'webloc', 'workflow', 'ws', 'wsc', 'wsf', 'wsh', 'zsh',
])
const WORK_KEY_HEADERS = ['authorization', 'x-device-id', 'x-client-id', 'x-req-ts', 'x-req-nonce', 'x-req-content-sha256', 'x-req-token']

function workKeyClaims(apiKey) {
  // Read metadata for local renewal. The relay verifies the JWT itself.
  const parts = apiKey.split('.')
  if (parts.length !== 3) return null
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) } catch { return null }
}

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
  constructor({ fork, hostPath, agentDir, homeDir = null, toolsDir = null, legacySafeStorage, pickDirectory, pickFiles = null, openPath = null, revealPath = null, openExternal = null, send, fs = fsp, log = console, shellEnv = getShellEnv, requestTimeoutMs = REQUEST_TIMEOUT_MS, serverBaseUrl = () => '', fetchWorkKey = fetch }) {
    this.fork = fork
    this.hostPath = hostPath
    this.agentDir = agentDir
    // Aivory's folder (~/.aivory by default): global work-mode memory.
    this.homeDir = homeDir ?? path.dirname(agentDir)
    // fd and rg from the installer, for the agent's find and grep tools.
    this.toolsDir = toolsDir
    this.legacySafeStorage = legacySafeStorage
    this.openExternal = openExternal
    this.pickDirectory = pickDirectory
    this.pickFiles = pickFiles
    this.openPath = openPath
    this.revealPath = revealPath
    this.send = send
    this.fs = fs
    this.shellEnv = shellEnv
    this.log = log
    this.requestTimeoutMs = requestTimeoutMs
    this.child = null
    this.hostReady = null
    this.pending = new Map()
    this.nextId = 0
    this.credentials = null
    this.credentialWrites = Promise.resolve()
    this.workspaces = null
    this.workspaceWrites = Promise.resolve()
    this.serverBaseUrl = serverBaseUrl
    this.fetchWorkKey = fetchWorkKey
    this.workBinding = null
    this.accountRevision = 0
    // Relay credentials stay in native memory and are replayed to a new host.
    this.account = null
  }

  // ---- Renderer entry point ---------------------------------------------------

  async request(method, rawParams) {
    const params = plainObject(rawParams)
    switch (method) {
      case 'workspaces.list': return this.listWorkspaces()
      case 'workspaces.pick': return this.pickWorkspace()
      case 'workspaces.forget': return this.forgetWorkspace(params.path)
      case 'workspaces.reveal': return this.revealWorkspace(params.path)
      case 'files.pickAttachments': return this.pickAttachments()
      case 'files.open': return this.openWorkspaceFile(params, false)
      case 'files.reveal': return this.openWorkspaceFile(params, true)
      case 'memory.get': return this.getMemory(params)
      case 'memory.put': return this.putMemory(params)
      case 'memory.projects': return this.memoryProjects()
      case 'memory.reveal': return this.revealMemory()
      // Extension approvals are written here only, never by the agent host.
      case 'extensions.list': return this.listExtensions()
      case 'extensions.setEnabled': return this.setExtensionsEnabled(params)
      case 'extensions.trust': return this.trustExtension(params)
      case 'extensions.revoke': return this.revokeExtension(params)
      case 'extensions.reveal': return this.revealAgentFolder(params.folder)
      case 'credentials.status': return { persistent: true }
      case 'providers.customList': return this.listCustomProviders()
      case 'providers.saveKey': return this.saveKey(cleanId(params.providerId, 'providerId'), cleanKey(params.apiKey))
      case 'providers.deleteKey': return this.deleteKey(cleanId(params.providerId, 'providerId'))
      case 'providers.saveCustom': return this.saveCustom(params)
      case 'providers.deleteCustom': return this.deleteCustom(cleanId(params.id))
      case 'account.binding': return { publicKey: this.accountBinding().publicKey }
      case 'account.sync': return this.syncAccount(params)
      case 'account.clear': return this.clearAccount()
      case 'account.refresh':
        return this.child ? this.send_(this.child, method, {}) : { requested: false }
      case 'account.renewFinished':
        return this.child ? this.send_(this.child, method, params) : { ok: true }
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
        env: { ...env, AIVORY_AGENT_HOST: '1', AIVORY_AGENT_DIR: this.agentDir, AIVORY_HOME: this.homeDir, ...(this.toolsDir ? { AIVORY_TOOLS_DIR: this.toolsDir } : {}) },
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
      // An MCP server's sign-in page opens in the default browser.
      if (message.event === 'mcp.openUrl') this.openSignIn(message.data?.url)
      this.send(message.event, message.data)
    }
  }

  openSignIn(value) {
    let url
    try { url = new URL(String(value ?? '')) } catch { return }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return
    void Promise.resolve(this.openExternal?.(url.href)).catch((error) => this.log.error?.(`agent: could not open ${url.origin}: ${error?.message ?? error}`))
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
    for (const [providerId, key] of Object.entries(store.keys)) {
      await this.send_(child, 'providers.setKey', { providerId, apiKey: key }).catch((error) => this.log.warn?.(`agent: provider ${providerId} key not applied: ${error.message}`))
    }
    for (const provider of store.custom) {
      await this.send_(child, 'providers.registerCustom', this.customForHost(provider)).catch((error) => this.log.warn?.(`agent: provider ${provider.id} not registered: ${error.message}`))
    }
    const entries = Object.entries(store.oauth).map(([providerId, credential]) => ({ providerId, credential }))
    if (entries.length) await this.send_(child, 'providers.restoreCredentials', { entries })
    const account = this.currentAccount()
    if (account) await this.send_(child, 'providers.registerAccount', account).catch((error) => this.log.warn?.(`agent: account models not registered: ${error.message}`))
  }

  // ---- Aivory account models ------------------------------------------------------

  /** Keep the models available after an idle host restarts. It renews an expired key before use. */
  currentAccount() {
    const account = this.account
    if (!account || account.server !== this.serverBaseUrl()) return null
    return account.identity || account.validUntil > Date.now() ? account : null
  }

  accountBinding() {
    const server = this.serverBaseUrl()
    if (!server) throw new BridgeError('unavailable', 'Connect to an Aivory server first')
    if (this.workBinding?.server !== server) {
      const { publicKey, privateKey } = generateKeyPairSync('ed25519')
      this.workBinding = { server, publicKey: publicKey.export({ format: 'jwk' }).x, privateKey }
    }
    return this.workBinding
  }

  // The renderer authorizes this exact issuance payload with the signed-in
  // session. Only the main process receives the bound credential.
  async syncAccount(params) {
    const binding = this.accountBinding()
    const { server, publicKey, privateKey } = binding
    const proof = plainObject(params.headers)
    const headers = { 'content-type': 'application/json' }
    for (const name of WORK_KEY_HEADERS) headers[name] = cleanKey(proof[name])
    const revision = ++this.accountRevision
    const number = (value) => (Number.isFinite(value) && value >= 0 ? value : 0)
    const models = (Array.isArray(params.models) ? params.models : []).slice(0, MAX_ACCOUNT_MODELS).flatMap((model) => {
      if (!model || typeof model.id !== 'string' || !model.id.trim() || !ACCOUNT_APIS.has(model.api)) return []
      const cost = plainObject(model.cost)
      return [{
        id: model.id.trim().slice(0, 128),
        name: typeof model.name === 'string' ? model.name.trim().slice(0, 100) : '',
        api: model.api,
        ...(model.api === 'google-generative-ai' && typeof model.geminiModel === 'string' ? { geminiModel: model.geminiModel.slice(0, 200) } : {}),
        reasoning: model.reasoning === true,
        thinkingLevels: Array.isArray(model.thinkingLevels) ? model.thinkingLevels.filter((level) => typeof level === 'string').slice(0, 8) : [],
        vision: model.vision === true,
        contextWindow: Number.isInteger(model.contextWindow) && model.contextWindow > 0 ? model.contextWindow : 128_000,
        maxTokens: Number.isInteger(model.maxTokens) && model.maxTokens > 0 ? model.maxTokens : 0,
        cost: { input: number(cost.input), output: number(cost.output), cacheRead: number(cost.cacheRead), cacheWrite: number(cost.cacheWrite) },
      }]
    })
    if (!models.length) return this.clearAccount()
    const sentAt = performance.now()
    const response = await this.fetchWorkKey(new URL('/api/work/key', server), {
      method: 'POST', headers, body: JSON.stringify({ public_key: publicKey }),
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) throw new BridgeError('account_auth', 'Aivory could not authorize work mode')
    const data = await response.json()
    const receivedAt = performance.now()
    const localTime = Date.now()
    const apiKey = cleanKey(data.key)
    const { uid, sid, iat, exp } = workKeyClaims(apiKey) ?? {}
    const issuedAt = Number.isSafeInteger(iat) && iat > 0 && iat < exp && exp === data.expires_at ? iat * 1000 : null
    const clockSample = Number.isSafeInteger(data.server_time) && data.server_time > 0 ? data.server_time : issuedAt
    const serverTime = clockSample == null ? null : clockSample + (receivedAt - sentAt) / 2
    const expiresInMs = data.expires_at * 1000 - (serverTime ?? localTime)
    if (!Number.isSafeInteger(data.expires_at) || expiresInMs <= 0) {
      throw new BridgeError('account_auth', 'Aivory returned an expired work credential')
    }
    if (revision !== this.accountRevision || this.workBinding !== binding || this.serverBaseUrl() !== server) {
      throw new BridgeError('account_auth', 'The Aivory account changed')
    }
    const account = {
      server, apiKey, validUntil: localTime + expiresInMs,
      ...(serverTime == null ? {} : { clockOffsetMs: serverTime - localTime }),
      ...(typeof uid === 'string' && uid && typeof sid === 'string' && sid ? { identity: JSON.stringify([server, publicKey, uid, sid]) } : {}),
      signingKey: privateKey.export({ type: 'pkcs8', format: 'pem' }), models,
    }
    this.account = account
    if (this.child) await this.hostCall('providers.registerAccount', account)
    return { ok: true, models: models.length, expiresAt: data.expires_at, ...(serverTime == null ? {} : { expiresInMs }) }
  }

  async clearAccount() {
    this.accountRevision += 1
    this.account = null
    this.workBinding = null
    if (this.child) await this.hostCall('providers.unregisterAccount', {})
    return { ok: true }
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

  credentialsPath() { return path.join(this.agentDir, 'credentials.json') }

  loadCredentials() {
    this.credentials ??= (async () => {
      let stored = {}
      try { stored = plainObject(JSON.parse(await this.fs.readFile(this.credentialsPath(), 'utf8'))) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      const store = {
        keys: Object.assign(Object.create(null), plainObject(stored.version === 2 ? stored.keys : {})),
        oauth: Object.assign(Object.create(null), plainObject(stored.version === 2 ? stored.oauth : {})),
        custom: Array.isArray(stored.custom) ? stored.custom.filter((item) => item && ID_PATTERN.test(item.id)) : [],
      }
      const legacy = stored.version === 1 ? {
        keys: plainObject(stored.keys), oauth: plainObject(stored.oauth),
        custom: Object.fromEntries(store.custom.filter((item) => item.key).map((item) => [item.id, item.key])),
      } : plainObject(stored.legacy)
      if (stored.version === 1) store.custom = store.custom.map((item) => ({ ...item, key: null }))
      const migrated = this.migrateLegacy(store, legacy)
      if (stored.version === 1 || migrated) await this.writeCredentials(store)
      return store
    })()
    const loading = this.credentials
    void loading.catch(() => { if (this.credentials === loading) this.credentials = null })
    return loading
  }

  migrateLegacy(store, legacy) {
    const remaining = {}
    let changed = false
    const convert = (section, accept) => {
      for (const [id, value] of Object.entries(plainObject(legacy[section]))) {
        if (!ID_PATTERN.test(id) || typeof value !== 'string') continue
        try {
          const key = this.legacySafeStorage?.decryptString(Buffer.from(value, 'base64'))
          if (!key) throw new Error('Legacy key unavailable')
          accept(id, key)
          changed = true
        } catch {
          ;(remaining[section] ??= Object.create(null))[id] = value
        }
      }
    }
    convert('keys', (id, key) => { store.keys[id] ??= key })
    convert('oauth', (id, value) => {
      const credential = JSON.parse(value)
      if (!['api_key', 'oauth'].includes(credential?.type)) throw new Error('Invalid legacy credential')
      store.oauth[id] ??= credential
    })
    convert('custom', (id, key) => {
      const provider = store.custom.find((item) => item.id === id)
      if (provider) provider.key ??= key
    })
    if (Object.keys(remaining).length) store.legacy = remaining
    return changed
  }

  queueCredentialWrite(operation) {
    const write = this.credentialWrites.then(operation)
    this.credentialWrites = write.catch(() => this.log.warn?.('agent: could not save local credentials'))
    return write
  }

  async writeCredentials(store) {
    await this.fs.mkdir(this.agentDir, { recursive: true, mode: 0o700 })
    const file = this.credentialsPath()
    const temp = file + '.tmp-' + randomUUID()
    try {
      await this.fs.writeFile(temp, JSON.stringify({ version: 2, ...store }, null, 2), { mode: 0o600, flag: 'wx' })
      await this.fs.rename(temp, file)
    } finally {
      await this.fs.rm(temp, { force: true })
    }
  }

  updateCredentials(update, apply) {
    return this.queueCredentialWrite(async () => {
      const previous = await this.loadCredentials()
      const next = structuredClone(previous)
      // These maps accept provider identifiers such as "__proto__" only as keys.
      next.keys = Object.assign(Object.create(null), next.keys)
      next.oauth = Object.assign(Object.create(null), next.oauth)
      await update(next)
      await this.writeCredentials(next)
      this.credentials = Promise.resolve(next)
      if (apply) {
        try {
          await apply(next)
        } catch (error) {
          await this.writeCredentials(previous)
          this.credentials = Promise.resolve(previous)
          // An IPC timeout can arrive after the host applied the change.
          await apply(previous).catch(() => this.log.warn?.('agent: could not restore the previous provider in the running host'))
          throw error
        }
      }
    })
  }

  storeHostCredential(providerId, credential) {
    if (typeof providerId !== 'string' || !ID_PATTERN.test(providerId) ||
        (credential !== null && !['oauth', 'api_key'].includes(credential?.type))) return
    return this.updateCredentials((store) => {
      if (credential === null) delete store.oauth[providerId]
      else store.oauth[providerId] = credential
      if (store.legacy?.oauth) delete store.legacy.oauth[providerId]
    }).catch(() => {})
  }

  customForHost({ id, name, baseUrl, api, models, key }) {
    return { id, name, baseUrl, api, models, ...(key ? { apiKey: key } : {}) }
  }

  async saveKey(providerId, key) {
    await this.updateCredentials((store) => {
      store.keys[providerId] = key
      if (store.legacy?.keys) delete store.legacy.keys[providerId]
    })
    if (this.child) await this.hostCall('providers.setKey', { providerId, apiKey: key })
    return { ok: true, persistent: true }
  }

  async deleteKey(providerId) {
    await this.updateCredentials((store) => {
      delete store.keys[providerId]
      if (store.legacy?.keys) delete store.legacy.keys[providerId]
    })
    if (this.child) await this.hostCall('providers.removeKey', { providerId })
    return { ok: true }
  }

  async listCustomProviders() {
    await this.credentialWrites
    const store = await this.loadCredentials()
    return store.custom.map((provider) => ({
      id: provider.id, name: provider.name, baseUrl: provider.baseUrl, api: provider.api,
      models: provider.models, hasKey: Boolean(provider.key),
    }))
  }

  async saveCustom(params) {
    const id = cleanId(params.id)
    if (!CUSTOM_APIS.has(params.api)) throw new BridgeError('invalid_input', 'Unsupported provider API')
    const models = (Array.isArray(params.models) ? params.models : [])
      .slice(0, 20)
      .map((model) => ({
        id: typeof model?.id === 'string' ? model.id.trim().slice(0, 200) : '',
        ...savedModelOptions(model),
      }))
      .filter((model) => model.id)
    if (models.length === 0) throw new BridgeError('invalid_input', 'Add at least one model id')
    const provider = {
      id,
      name: typeof params.name === 'string' && params.name.trim() ? params.name.trim().slice(0, 100) : id,
      baseUrl: (typeof params.baseUrl === 'string' ? params.baseUrl.trim().slice(0, 2048) : '') || DEFAULT_URLS[params.api] || '',
      api: params.api,
      models,
    }
    const key = typeof params.apiKey === 'string' && params.apiKey.trim() ? cleanKey(params.apiKey) : null
    await this.changeCustom(id, provider, key)
    return { ok: true, persistent: true }
  }

  async deleteCustom(id) {
    await this.changeCustom(id, null)
    return { ok: true }
  }

  async changeCustom(id, provider, key) {
    // Startup replays the credential file. Wait for it outside the write queue.
    const child = await (provider ? this.ensureHost() : this.hostReady?.catch(() => null))
    await this.updateCredentials(async (store) => {
      const previous = store.custom.find((item) => item.id === id)
      store.custom = store.custom.filter((item) => item.id !== id)
      if (provider) {
        const next = { ...provider, key: key ?? previous?.key ?? null }
        await this.send_(child, 'providers.validateCustom', this.customForHost(next))
        store.custom.unshift(next)
        if (!next.key) return
      }
      if (store.legacy?.custom) delete store.legacy.custom[id]
    }, async (store) => {
      // A replacement host waits for this write and replays the committed file.
      if (!child || child !== this.child) return
      const saved = store.custom.find((item) => item.id === id)
      if (saved) await this.send_(child, 'providers.registerCustom', this.customForHost(saved))
      else await this.send_(child, 'providers.unregisterCustom', { id })
    })
  }

  // ---- Workspaces ---------------------------------------------------------------------

  workspacesPath() { return path.join(this.agentDir, 'workspaces.json') }

  async loadWorkspaces() {
    if (this.workspaces) return this.workspaces
    let stored = {}
    try { stored = JSON.parse(await this.fs.readFile(this.workspacesPath(), 'utf8')) } catch { /* first run */ }
    this.workspaces ??= Array.isArray(stored.paths) ? stored.paths.filter((item) => typeof item === 'string' && path.isAbsolute(item)).slice(0, MAX_WORKSPACES) : []
    return this.workspaces
  }

  updateWorkspaces(change) {
    const write = this.workspaceWrites.then(async () => {
      const paths = change(await this.loadWorkspaces())
      await this.fs.mkdir(this.agentDir, { recursive: true })
      const file = this.workspacesPath()
      const temporary = `${file}.tmp`
      try {
        await this.fs.writeFile(temporary, JSON.stringify({ paths }, null, 2), { mode: 0o600 })
        await this.fs.rename(temporary, file)
      } catch (error) {
        await this.fs.rm(temporary, { force: true }).catch(() => {})
        throw error
      }
      this.workspaces = paths
    })
    this.workspaceWrites = write.catch(() => {})
    return write
  }

  async remember(dir, { previouslyChosen = false } = {}) {
    await this.updateWorkspaces((list) => {
      if (previouslyChosen && !list.includes(dir)) throw new BridgeError('workspace_not_allowed', 'Choose this folder again to use it')
      return [dir, ...list.filter((item) => item !== dir)].slice(0, MAX_WORKSPACES)
    })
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
    return picked ? this.openWorkspace(path.resolve(picked)) : null
  }

  /** A folder supplied by the native picker or operating system. */
  async openWorkspace(picked) {
    if (typeof picked !== 'string' || !path.isAbsolute(picked)) return null
    const dir = path.resolve(picked)
    try {
      if (!(await this.fs.stat(dir)).isDirectory()) return null
    } catch { return null }
    await this.remember(dir)
    return { path: dir, name: path.basename(dir) || dir, exists: true }
  }

  async forgetWorkspace(dir) {
    if (typeof dir !== 'string') throw new BridgeError('invalid_input', 'path is required')
    await this.updateWorkspaces((list) => list.filter((item) => item !== dir))
    return { ok: true }
  }

  /** Files from the computer the user attaches to a message (paths only). */
  async pickAttachments() {
    if (!this.pickFiles) throw new BridgeError('unavailable', 'Attaching files is not available')
    const picked = await this.pickFiles()
    const files = []
    for (const file of (Array.isArray(picked) ? picked : []).slice(0, MAX_ATTACHMENTS)) {
      if (typeof file !== 'string' || !path.isAbsolute(file)) continue
      try {
        const info = await this.fs.stat(file)
        if (info.isFile()) files.push({ path: path.resolve(file), name: path.basename(file), size: info.size })
      } catch { /* moved or unreadable */ }
    }
    return files
  }

  /** Opens a folder the user chose earlier in the system file manager. */
  async revealWorkspace(dir) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new BridgeError('invalid_input', 'Choose a workspace folder')
    const resolved = path.resolve(dir)
    const list = await this.loadWorkspaces()
    if (!list.includes(resolved)) throw new BridgeError('workspace_not_allowed', 'Choose this folder again to use it')
    let directory = false
    try { directory = (await this.fs.stat(resolved)).isDirectory() } catch { /* moved or deleted */ }
    if (!directory) throw new BridgeError('cwd_missing', 'The folder no longer exists')
    if (!this.openPath) throw new BridgeError('unavailable', 'Opening folders is not available')
    const failure = await this.openPath(resolved)
    if (failure) throw new BridgeError('open_failed', String(failure).slice(0, 400))
    return { ok: true }
  }

  /**
   * Opens a task's file with the system's default app, or shows it in the file
   * manager. The host resolves the path inside the task's folder; programs and
   * scripts are only ever revealed, never opened.
   */
  async openWorkspaceFile(params, reveal) {
    if (typeof params.path !== 'string' || !params.path) throw new BridgeError('invalid_input', 'Choose a file')
    const located = await this.hostCall('files.locate', {
      sessionId: params.sessionId, path: params.path,
      ...(reveal && params.markdownLink === true ? { markdownLink: true } : {}),
    })
    const target = typeof located?.path === 'string' && path.isAbsolute(located.path) ? located.path : null
    if (!target) throw new BridgeError('not_found', 'The file no longer exists')
    if (reveal) {
      if (!this.revealPath) throw new BridgeError('unavailable', 'Showing files is not available')
      this.revealPath(target)
      return { ok: true }
    }
    if (located.kind === 'file' && RUNNABLE.has(path.extname(target).slice(1).toLowerCase())) {
      throw new BridgeError('runnable_file', 'Programs and scripts are shown in the folder instead of opened')
    }
    if (!this.openPath) throw new BridgeError('unavailable', 'Opening files is not available')
    const failure = await this.openPath(target)
    if (failure) throw new BridgeError('open_failed', String(failure).slice(0, 400))
    return { ok: true }
  }

  // ---- Work-mode memory (agent/work-memory.cjs) ------------------------------

  /** The memory file a settings request names: global, or a chosen folder's. */
  async memoryFile(params) {
    if (params.scope !== 'project') return { scope: 'global', file: memory.globalMemoryFile(this.homeDir), root: null }
    if (typeof params.path !== 'string' || !path.isAbsolute(params.path)) throw new BridgeError('invalid_input', 'Choose a workspace folder')
    const dir = path.resolve(params.path)
    if (!(await this.loadWorkspaces()).includes(dir)) throw new BridgeError('workspace_not_allowed', 'Choose this folder again to use it')
    let directory = false
    try { directory = (await this.fs.stat(dir)).isDirectory() } catch { /* moved or deleted */ }
    if (!directory) throw new BridgeError('cwd_missing', 'The folder no longer exists')
    return { scope: 'project', file: await memory.projectMemoryFile(dir), root: dir }
  }

  async getMemory(params) {
    const { scope, file } = await this.memoryFile(params)
    const current = await memoryCall(() => memory.readMemory(file))
    return {
      scope, path: file, display: memory.displayPath(file), name: path.basename(file),
      text: current.text, exists: current.exists, version: current.version, size: current.size, limit: memory.MAX_MEMORY_BYTES,
    }
  }

  async putMemory(params) {
    if (typeof params.text !== 'string') throw new BridgeError('invalid_input', 'Memory must be text')
    const { scope, file, root } = await this.memoryFile(params)
    const expected = typeof params.version === 'string' ? params.version : null
    await memoryCall(() => memory.writeMemory(file, params.text, { root, expected, mode: scope === 'global' ? 0o600 : null }))
    return this.getMemory(params)
  }

  /** The folders the user chose, and whether each has project memory yet. */
  async memoryProjects() {
    const list = await this.loadWorkspaces()
    return Promise.all(list.map(async (dir) => {
      const entry = { path: dir, name: path.basename(dir) || dir, exists: false, file: memory.MEMORY_FILE, size: 0, hasMemory: false }
      try { entry.exists = (await this.fs.stat(dir)).isDirectory() } catch { /* moved or deleted */ }
      if (!entry.exists) return entry
      const file = await memory.projectMemoryFile(dir)
      entry.file = path.basename(file)
      try {
        const info = await this.fs.stat(file)
        entry.hasMemory = info.isFile()
        entry.size = info.size
      } catch { /* none yet */ }
      return entry
    }))
  }

  /** Opens the folder that holds global memory (~/.aivory). */
  async revealMemory() {
    if (!this.openPath) throw new BridgeError('unavailable', 'Opening folders is not available')
    await this.fs.mkdir(this.homeDir, { recursive: true, mode: 0o700 })
    const failure = await this.openPath(this.homeDir)
    if (failure) throw new BridgeError('open_failed', String(failure).slice(0, 400))
    return { ok: true }
  }

  // ---- Extensions and subagents (agent/work-extensions.cjs) ------------------

  async isDirectory(dir) {
    try { return (await this.fs.stat(dir)).isDirectory() } catch { return false }
  }

  /** The switch, global and package extensions, agents, and each chosen folder's own. */
  async listExtensions() {
    const trust = await extensions.readTrust(this.agentDir)
    const view = (item) => extensions.extensionView(trust, item)
    const agentView = ({ name, description, tools, model, source, file }) => ({ name, description, tools, model, source, file })
    const folders = []
    for (const dir of await this.loadWorkspaces()) {
      if (!(await this.isDirectory(dir))) continue
      const items = (await extensions.discoverExtensions({ cwd: dir })).map(view)
      const agents = (await extensions.discoverAgents({ agentDir: this.agentDir, cwd: dir })).filter((agent) => agent.source === 'project').map(agentView)
      if (items.length || agents.length) folders.push({ path: dir, name: path.basename(dir) || dir, extensions: items, agents })
    }
    const own = await extensions.discoverExtensions({ agentDir: this.agentDir })
    return {
      enabled: trust.enabled,
      extensionsDir: extensions.globalExtensionsDir(this.agentDir),
      agentsDir: extensions.globalAgentsDir(this.agentDir),
      global: own.filter((item) => item.scope === 'global').map(view),
      packages: own.filter((item) => item.scope === 'package').map(view),
      agents: (await extensions.discoverAgents({ agentDir: this.agentDir })).map(agentView),
      folders,
    }
  }

  async setExtensionsEnabled(params) {
    if (typeof params.enabled !== 'boolean') throw new BridgeError('invalid_input', 'Expected on or off')
    const next = await extensions.updateTrust(this.agentDir, (trust) => ({ ...trust, enabled: params.enabled }))
    return { enabled: next.enabled }
  }

  /**
   * The extension at `params.path`, found again on disk: an installed
   * package's, a global one, or one in the `.pi/extensions` of a folder the
   * user chose.
   */
  async findExtension(params) {
    if (typeof params.path !== 'string' || !path.isAbsolute(params.path)) throw new BridgeError('invalid_input', 'Expected an extension path')
    const target = path.resolve(params.path)
    const fromPackage = (await extensions.discoverPackageExtensions(this.agentDir)).find((item) => path.resolve(item.path) === target)
    if (fromPackage) return fromPackage
    const globalDir = path.resolve(extensions.globalExtensionsDir(this.agentDir))
    let candidates = []
    if (path.dirname(target) === globalDir) {
      candidates = await extensions.discoverExtensions({ agentDir: this.agentDir })
    } else {
      const folder = path.dirname(path.dirname(path.dirname(target)))
      if (path.resolve(extensions.projectExtensionsDir(folder)) !== path.dirname(target)) throw new BridgeError('extension_not_found', 'Not an extension location')
      if (!(await this.loadWorkspaces()).includes(folder)) throw new BridgeError('workspace_not_allowed', 'Choose this folder again to use it')
      candidates = await extensions.discoverExtensions({ cwd: folder })
    }
    return candidates.find((item) => path.resolve(item.path) === target) ?? null
  }

  /** Approves the files the user reviewed: the hash must still match them. */
  async trustExtension(params) {
    const found = await this.findExtension(params)
    if (!found) throw new BridgeError('extension_not_found', 'The extension no longer exists')
    if (found.error) throw new BridgeError('extension_invalid', found.error)
    if (params.hash !== found.hash) throw new BridgeError('extension_changed', 'The extension changed since you reviewed it')
    const next = await extensions.updateTrust(this.agentDir, (trust) => ({
      ...trust,
      trusted: { ...trust.trusted, [found.realPath]: { hash: found.hash, scope: found.scope, name: found.name, approvedAt: Date.now() } },
    }))
    return extensions.extensionView(next, found)
  }

  async revokeExtension(params) {
    if (typeof params.path !== 'string' || !path.isAbsolute(params.path)) throw new BridgeError('invalid_input', 'Expected an extension path')
    const found = await this.findExtension(params).catch(() => null)
    const keys = new Set([path.resolve(params.path), ...(found ? [found.realPath] : [])])
    await extensions.updateTrust(this.agentDir, (trust) => ({
      ...trust,
      trusted: Object.fromEntries(Object.entries(trust.trusted).filter(([key]) => !keys.has(key))),
    }))
    return { ok: true }
  }

  /** Opens ~/.aivory/agent/extensions or ~/.aivory/agent/agents, creating it first. */
  async revealAgentFolder(folder) {
    if (!this.openPath) throw new BridgeError('unavailable', 'Opening folders is not available')
    const dir = folder === 'agents' ? extensions.globalAgentsDir(this.agentDir) : extensions.globalExtensionsDir(this.agentDir)
    await this.fs.mkdir(dir, { recursive: true })
    const failure = await this.openPath(dir)
    if (failure) throw new BridgeError('open_failed', String(failure).slice(0, 400))
    return { ok: true }
  }

  async allowedWorkspace(dir) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new BridgeError('invalid_input', 'Choose a workspace folder')
    const resolved = path.resolve(dir)
    // Only folders chosen through the native dialog or OS can host a new session.
    await this.remember(resolved, { previouslyChosen: true })
    return resolved
  }
}

async function memoryCall(run) {
  try {
    return await run()
  } catch (error) {
    if (error instanceof memory.MemoryError) throw new BridgeError(error.code, error.message)
    throw error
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
