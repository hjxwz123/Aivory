// Aivory work-mode agent host. Runs in an Electron utility process (or a
// plain Node child process in tests) and embeds the Pi coding agent SDK.
//
// Protocol over the parent port:
//   parent → host  { type: 'request', id, method, params }
//   host → parent  { type: 'response', id, ok, result | error: { code, message } }
//                  { type: 'event', event, data }
//                  { type: 'ready', sdkVersion }
//                  { type: 'credential', providerId, credential }
//
// Credentials stay in memory here. The main process encrypts them on disk
// and restores them before forwarding renderer requests.
// Sessions, settings and Pi's own files live under AIVORY_AGENT_DIR, separate
// from any Pi CLI installation in ~/.pi.

import path from 'node:path'
import { MemoryCredentialStore } from './credential-store.mjs'
import { ProviderLoginController } from './provider-login.mjs'
import { TerminalRegistry } from './terminals.mjs'
import { DEFAULT_PERMISSION, isPermission, ToolPermissions } from './tool-permissions.mjs'
import * as files from './workspace-files.mjs'
import * as git from './workspace-git.mjs'
import { mkdir, mkdtemp, realpath, rm, stat, unlink } from 'node:fs/promises'
import { partialOutput, projectEntries, projectMessage, projectSessionInfo, sessionTitle, toolSummary, truncate } from './projection.mjs'

export const STREAM_INTERVAL_MS = 60
export const MAX_OPEN_SESSIONS = 6
export const IDLE_EXIT_MS = 20 * 60 * 1000
const THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
const CUSTOM_APIS = new Set(['openai-completions', 'openai-responses', 'anthropic-messages'])
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/

export class HostError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function text(value, field, { min = 1, max = 200 } = {}) {
  if (typeof value !== 'string') throw new HostError('invalid_input', `${field} must be a string`)
  const trimmed = value.trim()
  if (trimmed.length < min || trimmed.length > max) throw new HostError('invalid_input', `${field} has an invalid length`)
  return trimmed
}

function safe(read, fallback) {
  try { return read() ?? fallback } catch { return fallback }
}

function modelRef(model) {
  return model ? { provider: model.provider, id: model.id, name: model.name || model.id, reasoning: Boolean(model.reasoning), contextWindow: Number(model.contextWindow) || 0 } : null
}

async function isDirectory(dir) {
  try { return (await stat(dir)).isDirectory() } catch { return false }
}

const MAX_IMAGES = 10
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_IMAGES_BYTES = 20 * 1024 * 1024

export function promptImages(images) {
  if (images === undefined) return []
  if (!Array.isArray(images) || images.length > MAX_IMAGES) {
    throw new HostError('invalid_images', 'Attach up to 10 images')
  }
  let totalBytes = 0
  return images.map((image) => {
    const { data, mimeType } = image ?? {}
    if (typeof data !== 'string' || data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 ||
      data.length % 4 !== 0 || /[^a-zA-Z0-9+/=]/.test(data)) {
      throw new HostError('invalid_images', 'Invalid image data')
    }
    const bytes = Buffer.from(data, 'base64')
    totalBytes += bytes.length
    if (bytes.length > MAX_IMAGE_BYTES || totalBytes > MAX_IMAGES_BYTES ||
      bytes.toString('base64') !== data || !bytes.length || typeof mimeType !== 'string' || files.imageType(bytes) !== mimeType) {
      throw new HostError('invalid_images', 'Unsupported image type or size')
    }
    return { type: 'image', data, mimeType }
  })
}

const emptyStream = () => ({ message: null, tools: {} })

export class AgentHost {
  constructor({ sdk, agentDir, emit, credentialChanged, now = Date.now, onIdleExit = null, idleExitMs = IDLE_EXIT_MS }) {
    this.sdk = sdk
    this.agentDir = agentDir
    this.sessionDir = path.join(agentDir, 'sessions')
    this.scratchDir = path.join(agentDir, 'workspaces')
    this.emit = emit
    this.credentials = new MemoryCredentialStore(credentialChanged)
    this.login = new ProviderLoginController((view) => this.emit('auth.update', view))
    this.terminals = new TerminalRegistry(emit)
    this.now = now
    this.onIdleExit = onIdleExit
    this.idleExitMs = idleExitMs
    this.runtimes = new Map()
    this.known = new Map()
    this.custom = new Set()
    this.liveCounter = 0
    this.lastActivity = now()
    this.idleTimer = null
  }

  async init() {
    await mkdir(this.sessionDir, { recursive: true })
    this.modelRuntime = await this.sdk.ModelRuntime.create({
      credentials: this.credentials,
      modelsPath: path.join(this.agentDir, 'models.json'),
    })
    if (this.onIdleExit) {
      this.idleTimer = setInterval(() => this.checkIdle(), 60_000)
      this.idleTimer.unref?.()
    }
  }

  checkIdle() {
    const busy = [...this.runtimes.values()].some((rt) => rt.session.isStreaming || rt.prompting || rt.gitWriting)
    if (busy || this.terminals.running || this.login.active || this.now() - this.lastActivity < this.idleExitMs) return
    return this.dispose().finally(() => this.onIdleExit?.())
  }

  async dispose() {
    clearInterval(this.idleTimer)
    this.login.close()
    for (const rt of [...this.runtimes.values()]) this.closeRuntime(rt)
    await Promise.all([this.terminals.dispose(), this.modelRuntime?.settleCredentialWrites?.()])
  }

  touch() {
    this.lastActivity = this.now()
  }

  async handle(method, params = {}) {
    this.touch()
    switch (method) {
      case 'host.status':
        return { sdkVersion: this.sdk.VERSION, openSessions: this.runtimes.size }
      case 'providers.list':
        return this.listProviders()
      case 'providers.restoreCredentials': {
        this.credentials.restore(params.entries)
        const providers = params.entries.map(({ providerId }) => providerId)
        if (providers.length) await this.modelRuntime.refresh({ providers, allowNetwork: false })
        return { ok: true }
      }
      case 'providers.login': {
        const providerId = text(params.providerId, 'providerId', { max: 64 })
        const provider = this.modelRuntime.getProviders().find(({ id }) => id === providerId)
        if (!provider || !this.loginMethods(provider).includes(params.method)) throw new HostError('invalid_input', 'Unknown login method')
        return this.login.start(providerId, params.method, async (interaction) => {
          await this.modelRuntime.login(providerId, params.method, interaction, { agentName: 'Aivory' })
          await this.modelRuntime.refresh({ providers: [providerId], allowNetwork: false })
        })
      }
      case 'providers.loginActive':
        return this.login.active
      case 'providers.loginRespond':
        return { ok: this.login.respond(params.id, params.value) }
      case 'providers.loginCancel':
        return { ok: this.login.cancel(params.id) }
      case 'providers.logout': {
        const providerId = text(params.providerId, 'providerId', { max: 64 })
        if (this.login.active?.providerId === providerId) throw new HostError('login_busy', 'A provider login is in progress')
        if (await this.credentials.read(providerId)) {
          await this.modelRuntime.logout(providerId)
          await this.modelRuntime.refresh({ providers: [providerId], allowNetwork: false })
        }
        return { ok: true }
      }
      case 'providers.setKey':
        await this.modelRuntime.setRuntimeApiKey(text(params.providerId, 'providerId', { max: 64 }), text(params.apiKey, 'apiKey', { max: 4096 }))
        return { ok: true }
      case 'providers.removeKey':
        await this.modelRuntime.removeRuntimeApiKey(text(params.providerId, 'providerId', { max: 64 }))
        return { ok: true }
      case 'providers.registerCustom':
        return this.registerCustom(params)
      case 'providers.unregisterCustom': {
        const id = text(params.id, 'id', { max: 64 })
        if (this.custom.has(id)) {
          this.modelRuntime.unregisterProvider(id)
          this.custom.delete(id)
        }
        return { ok: true }
      }
      case 'models.list':
        return this.listModels()
      case 'sessions.list':
        return this.listSessions()
      case 'sessions.create':
        return this.createSession(params)
      case 'sessions.open':
        return this.openSession(text(params.sessionId, 'sessionId'))
      case 'sessions.close': {
        const rt = this.runtimes.get(text(params.sessionId, 'sessionId'))
        if (rt && !rt.session.isStreaming && !rt.prompting && !rt.gitWriting) this.closeRuntime(rt)
        return { ok: true }
      }
      case 'sessions.delete':
        return this.deleteSession(text(params.sessionId, 'sessionId'))
      case 'sessions.rename':
        return this.renameSession(text(params.sessionId, 'sessionId'), text(params.name, 'name', { max: 120 }))
      case 'session.get':
        return this.view(this.require(params.sessionId))
      case 'session.prompt': {
        const images = promptImages(params.images)
        return this.prompt(this.require(params.sessionId), text(params.text, 'text', { min: images.length ? 0 : 1, max: 100_000 }), images)
      }
      case 'git.status': return git.gitStatus(this.require(params.sessionId).cwd)
      case 'git.control': return git.gitControl(this.require(params.sessionId).cwd)
      case 'git.diff': {
        const { cwd } = this.require(params.sessionId)
        return git.gitDiff(cwd, params.path, params.area, { readText: (file) => files.readFile(cwd, file) })
      }
      case 'git.history': return git.gitHistory(this.require(params.sessionId).cwd, { limit: params.limit, cursor: params.cursor })
      case 'git.commit': return git.gitCommit(this.require(params.sessionId).cwd, params.hash, { parentIndex: params.parentIndex })
      case 'git.commitDiff': return git.gitCommitDiff(this.require(params.sessionId).cwd, params.hash, params.path, { parentIndex: params.parentIndex })
      case 'git.write': {
        const rt = this.require(params.sessionId)
        if (rt.session.isStreaming || rt.prompting) throw new HostError('agent_busy', 'Wait for the agent to finish')
        if (rt.gitWriting) throw new HostError('busy', 'Another Git operation is in progress')
        rt.gitWriting = true
        try { return await git.gitWrite(rt.cwd, params) } finally { rt.gitWriting = false }
      }
      case 'files.list': return files.listFiles(this.require(params.sessionId).cwd, params.path ?? '')
      case 'files.status': return files.fileStatus(this.require(params.sessionId).cwd)
      case 'files.read': return files.readFile(this.require(params.sessionId).cwd, params.path, params.editor === true ? files.EDITOR_LIMITS : undefined)
      case 'files.write': return files.writeFile(this.require(params.sessionId).cwd, params.path, params.text, params.version)
      case 'files.search': return files.searchFiles(this.require(params.sessionId).cwd, params.query, params.mode)
      case 'terminal.create': return this.terminals.create(params.sessionId, this.require(params.sessionId).cwd, params)
      case 'terminal.list':
        this.require(params.sessionId)
        return this.terminals.list(params.sessionId)
      case 'terminal.attach': return this.terminals.attach(params.sessionId, params.terminalId)
      case 'terminal.input': return this.terminals.input(params.sessionId, params.terminalId, params.data)
      case 'terminal.resize': return this.terminals.resize(params.sessionId, params.terminalId, params.cols, params.rows)
      case 'terminal.close': return this.terminals.close(params.sessionId, params.terminalId)
      case 'session.abort': {
        const rt = this.require(params.sessionId)
        const abort = rt.session.abort()
        rt.permissions.stop()
        await abort
        return { ok: true }
      }
      case 'session.setPermission': {
        const rt = this.require(params.sessionId)
        if (!isPermission(params.permission)) throw new HostError('invalid_input', 'Unknown tool permission')
        if (rt.prompting || rt.session.isStreaming) throw new HostError('session_busy', 'The agent is still working')
        rt.permissions.setMode(params.permission)
        this.applyToolPermissions(rt)
        this.emitState(rt)
        return this.state(rt)
      }
      case 'session.respondPermission': {
        const rt = this.require(params.sessionId)
        if (typeof params.allow !== 'boolean') throw new HostError('invalid_input', 'Expected a permission decision')
        if (!rt.permissions.respond(params.id, params.allow)) {
          throw new HostError('approval_expired', 'This tool request is no longer pending')
        }
        return { ok: true }
      }
      case 'session.setModel': {
        const rt = this.require(params.sessionId)
        const model = this.modelRuntime.getModel(text(params.provider, 'provider', { max: 64 }), text(params.modelId, 'modelId'))
        if (!model) throw new HostError('model_not_found', 'The selected model is not available')
        await rt.session.setModel(model)
        this.emitState(rt)
        return this.state(rt)
      }
      case 'session.setThinkingLevel': {
        const rt = this.require(params.sessionId)
        if (!THINKING_LEVELS.has(params.level)) throw new HostError('invalid_input', 'Unknown thinking level')
        rt.session.setThinkingLevel(params.level)
        this.emitState(rt)
        return this.state(rt)
      }
      default:
        throw new HostError('unknown_method', `Unknown method: ${String(method)}`)
    }
  }

  // ---- Providers and models -------------------------------------------------

  loginMethods(provider) {
    return [
      ...(provider.auth?.apiKey?.login ? ['api_key'] : []),
      ...(provider.auth?.oauth ? ['oauth'] : []),
    ]
  }

  async listProviders() {
    const listed = new Set((await this.modelRuntime.listCredentials()).map(({ providerId }) => providerId))
    const stored = new Set((await this.credentials.list()).map(({ providerId }) => providerId))
    return this.modelRuntime.getProviders().map((provider) => {
      const status = safe(() => this.modelRuntime.getProviderAuthStatus(provider.id), { configured: false })
      return {
        id: provider.id,
        name: provider.name || provider.id,
        apiKey: Boolean(provider.auth?.apiKey),
        oauth: Boolean(provider.auth?.oauth),
        methods: this.loginMethods(provider),
        storedCredential: listed.has(provider.id) && stored.has(provider.id),
        configured: Boolean(status.configured),
        source: typeof status.source === 'string' ? status.source : null,
        custom: this.custom.has(provider.id),
      }
    })
  }

  async listModels() {
    const available = await this.modelRuntime.getAvailable()
    return available.map(modelRef)
  }

  registerCustom(params) {
    const id = text(params.id, 'id', { max: 64 })
    if (!ID_PATTERN.test(id)) throw new HostError('invalid_input', 'Provider id may use lowercase letters, digits, dot, dash and underscore')
    if (!this.custom.has(id) && this.modelRuntime.getProviders().some((provider) => provider.id === id)) {
      throw new HostError('provider_exists', 'A built-in provider already uses this id')
    }
    const api = CUSTOM_APIS.has(params.api) ? params.api : null
    if (!api) throw new HostError('invalid_input', 'Unsupported provider API')
    let baseUrl
    try {
      const url = new URL(text(params.baseUrl, 'baseUrl', { max: 2048 }))
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('bad url')
      baseUrl = url.href.replace(/\/$/, '')
    } catch {
      throw new HostError('invalid_input', 'Base URL must be an http(s) address without credentials')
    }
    const models = Array.isArray(params.models) ? params.models.slice(0, 20) : []
    if (models.length === 0) throw new HostError('invalid_input', 'Add at least one model id')
    if (this.custom.has(id)) this.modelRuntime.unregisterProvider(id)
    this.modelRuntime.registerProvider(id, {
      name: text(params.name || id, 'name', { max: 100 }),
      baseUrl,
      api,
      ...(typeof params.apiKey === 'string' && params.apiKey ? { apiKey: params.apiKey } : {}),
      models: models.map((model) => {
        const modelId = text(model?.id, 'model id')
        return {
          id: modelId,
          name: typeof model?.name === 'string' && model.name.trim() ? model.name.trim().slice(0, 100) : modelId,
          reasoning: Boolean(model?.reasoning),
          input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: Number.isInteger(model?.contextWindow) && model.contextWindow > 0 ? model.contextWindow : 128_000,
          maxTokens: Number.isInteger(model?.maxTokens) && model.maxTokens > 0 ? model.maxTokens : 8_192,
        }
      }),
    })
    this.custom.add(id)
    return { ok: true }
  }

  // ---- Sessions ---------------------------------------------------------------

  async listSessions() {
    const infos = await this.sdk.SessionManager.listAll(this.sessionDir)
    this.known = new Map(infos.map((info) => [info.id, { path: info.path, cwd: info.cwd }]))
    return infos
      .map((info) => {
        const rt = this.runtimes.get(info.id)
        return { ...projectSessionInfo(info, { open: Boolean(rt), running: Boolean(rt?.session.isStreaming) }), scratch: this.isScratch(info.cwd) }
      })
      .sort((a, b) => b.modified.localeCompare(a.modified))
  }

  resolveModel(params) {
    if (params.provider == null && params.modelId == null) return undefined
    const model = this.modelRuntime.getModel(text(params.provider, 'provider', { max: 64 }), text(params.modelId, 'modelId'))
    if (!model) throw new HostError('model_not_found', 'The selected model is not available')
    return model
  }

  isScratch(cwd) {
    return typeof cwd === 'string' && path.dirname(cwd) === this.scratchDir && path.basename(cwd).startsWith('task-')
  }

  async createSession(params) {
    const model = this.resolveModel(params)
    const thinkingLevel = THINKING_LEVELS.has(params.thinkingLevel) ? params.thinkingLevel : undefined
    const permission = params.permission ?? DEFAULT_PERMISSION
    if (!isPermission(permission)) throw new HostError('invalid_input', 'Unknown tool permission')

    const scratch = params.cwd == null
    let cwd
    if (scratch) {
      await mkdir(this.scratchDir, { recursive: true, mode: 0o700 })
      cwd = await mkdtemp(path.join(this.scratchDir, 'task-'))
    } else {
      cwd = path.resolve(text(params.cwd, 'cwd', { max: 4096 }))
      if (!(await isDirectory(cwd))) throw new HostError('cwd_missing', 'The workspace folder does not exist')
    }

    try {
      const manager = this.sdk.SessionManager.create(cwd, this.sessionDir)
      const rt = await this.attach(manager, { model, thinkingLevel, permission })
      return this.view(rt)
    } catch (error) {
      if (scratch) await rm(cwd, { recursive: true, force: true })
      throw error
    }
  }

  async insideSessionDir(file) {
    let real
    try {
      real = await realpath(file)
    } catch {
      throw new HostError('session_not_found', 'The session file no longer exists')
    }
    const dir = await realpath(this.sessionDir)
    if (!real.startsWith(dir + path.sep)) throw new HostError('invalid_input', 'Session file is outside the session directory')
    return real
  }

  async locate(sessionId) {
    let known = this.known.get(sessionId)
    if (!known) {
      await this.listSessions()
      known = this.known.get(sessionId)
    }
    if (!known) throw new HostError('session_not_found', 'The session no longer exists')
    return known
  }

  async openSession(sessionId) {
    const open = this.runtimes.get(sessionId)
    if (open) {
      open.lastUsed = this.now()
      return this.view(open)
    }
    const known = await this.locate(sessionId)
    const file = await this.insideSessionDir(known.path)
    if (!(await isDirectory(known.cwd))) {
      // The project folder moved or was deleted: show the transcript read-only.
      const manager = this.sdk.SessionManager.open(file, this.sessionDir)
      const messages = projectEntries(manager.getBranch())
      return {
        sessionId, path: file, cwd: known.cwd, name: sessionTitle(manager.getSessionName(), messages),
        model: null, thinkingLevel: null, thinkingLevels: ['off'], running: false, contextUsage: null,
        scratch: this.isScratch(known.cwd), permission: DEFAULT_PERMISSION, approvals: [],
        messages, stream: emptyStream(), readOnly: true, notice: 'cwd_missing',
      }
    }
    const rt = await this.attach(this.sdk.SessionManager.open(file, this.sessionDir), {})
    return this.view(rt)
  }

  async attach(manager, { model, thinkingLevel, permission }) {
    const cwd = manager.getCwd()
    const scratch = this.isScratch(cwd)
    let rt
    const permissions = new ToolPermissions(manager, () => { if (rt) this.emitState(rt) }, permission)
    const resourceLoader = new this.sdk.DefaultResourceLoader({
      cwd, agentDir: this.agentDir, noExtensions: true,
      ...(scratch ? { noContextFiles: true, noSkills: true, noPromptTemplates: true } : {}),
      extensionFactories: [(pi) => { pi.on('tool_call', (event) => permissions.check(event)) }],
    })
    await resourceLoader.reload()
    const { session, modelFallbackMessage } = await this.sdk.createAgentSession({
      cwd,
      agentDir: this.agentDir,
      modelRuntime: this.modelRuntime,
      ...(model ? { model } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
      sessionManager: manager,
      resourceLoader,
      tools: permissions.tools,
    })
    rt = { session, cwd, scratch, permissions, stream: emptyStream(), streamTimer: null, lastStreamAt: 0, lastUsed: this.now(), notice: modelFallbackMessage ? truncate(String(modelFallbackMessage), 400) : null }
    this.applyToolPermissions(rt)
    rt.unsubscribe = session.subscribe((event) => this.onEvent(rt, event))
    this.runtimes.set(session.sessionId, rt)
    this.evict()
    return rt
  }

  applyToolPermissions(rt) {
    const tools = new Set(rt.session.getAllTools().map(({ name }) => name))
    rt.session.setActiveToolsByName(rt.permissions.tools.filter((name) => tools.has(name)))
  }

  closeRuntime(rt) {
    rt.permissions.stop()
    clearTimeout(rt.streamTimer)
    safe(() => rt.unsubscribe?.(), null)
    safe(() => rt.session.dispose(), null)
    this.runtimes.delete(rt.session.sessionId)
  }

  evict() {
    if (this.runtimes.size <= MAX_OPEN_SESSIONS) return
    const idle = [...this.runtimes.values()].filter((rt) => !rt.session.isStreaming && !rt.prompting && !rt.gitWriting).sort((a, b) => a.lastUsed - b.lastUsed)
    while (this.runtimes.size > MAX_OPEN_SESSIONS && idle.length) this.closeRuntime(idle.shift())
  }

  require(sessionId) {
    const rt = typeof sessionId === 'string' ? this.runtimes.get(sessionId) : undefined
    if (!rt) throw new HostError('session_not_open', 'The session is not open')
    rt.lastUsed = this.now()
    return rt
  }

  async deleteSession(sessionId) {
    await this.terminals.closeSession(sessionId)
    const rt = this.runtimes.get(sessionId)
    let file = rt?.session.sessionFile ?? this.known.get(sessionId)?.path
    if (!file) file = (await this.locate(sessionId).catch(() => null))?.path
    if (rt) {
      if (rt.session.isStreaming || rt.prompting) {
        const abort = safe(() => rt.session.abort(), Promise.resolve())
        rt.permissions.stop()
        await abort
      }
      this.closeRuntime(rt)
    }
    if (file) {
      const real = await this.insideSessionDir(file).catch((error) => {
        if (error.code === 'session_not_found') return null
        throw error
      })
      if (real) await unlink(real)
    }
    this.known.delete(sessionId)
    this.emit('sessions.changed', {})
    return { ok: true }
  }

  async renameSession(sessionId, name) {
    const rt = this.runtimes.get(sessionId)
    if (rt) {
      rt.session.setSessionName(name)
      this.emitState(rt)
    } else {
      const known = await this.locate(sessionId)
      this.sdk.SessionManager.open(await this.insideSessionDir(known.path), this.sessionDir).appendSessionInfo(name)
    }
    this.emit('sessions.changed', {})
    return { ok: true }
  }

  prompt(rt, message, images) {
    if (rt.session.isStreaming || rt.prompting || rt.gitWriting) throw new HostError('session_busy', 'The agent or Git is still working')
    rt.stream = emptyStream()
    rt.permissions.beginTurn()
    rt.prompting = true
    Promise.resolve().then(() => rt.session.prompt(message, { images })).catch((error) => {
      this.emit('session.error', { sessionId: rt.session.sessionId, message: truncate(String(error?.message ?? error), 2_000) })
      this.emitState(rt)
    }).finally(() => { rt.prompting = false })
    this.emitState(rt, true)
    return { accepted: true }
  }

  // ---- Views and events ---------------------------------------------------------

  state(rt, running) {
    const session = rt.session
    return {
      sessionId: session.sessionId,
      name: sessionTitle(session.sessionName, []) || null,
      model: modelRef(session.model),
      thinkingLevel: session.thinkingLevel ?? null,
      thinkingLevels: safe(() => session.getAvailableThinkingLevels(), ['off']),
      running: running ?? session.isStreaming,
      permission: rt.permissions.mode,
      approvals: rt.permissions.requests,
      contextUsage: safe(() => session.getContextUsage(), null),
    }
  }

  view(rt) {
    const session = rt.session
    const messages = projectEntries(session.sessionManager.getBranch())
    return {
      ...this.state(rt),
      name: sessionTitle(session.sessionName, messages),
      path: session.sessionFile ?? '',
      cwd: rt.cwd,
      scratch: rt.scratch,
      messages,
      stream: this.streamPayload(rt),
      readOnly: false,
      notice: rt.notice,
    }
  }

  streamPayload(rt) {
    return { message: rt.stream.message, tools: Object.values(rt.stream.tools) }
  }

  emitState(rt, running) {
    this.emit('session.state', this.state(rt, running))
  }

  emitStream(rt) {
    rt.lastStreamAt = this.now()
    this.emit('session.stream', { sessionId: rt.session.sessionId, ...this.streamPayload(rt) })
  }

  scheduleStream(rt, immediate = false) {
    if (immediate) {
      clearTimeout(rt.streamTimer)
      rt.streamTimer = null
      this.emitStream(rt)
      return
    }
    if (rt.streamTimer) return
    const wait = Math.max(0, STREAM_INTERVAL_MS - (this.now() - rt.lastStreamAt))
    rt.streamTimer = setTimeout(() => {
      rt.streamTimer = null
      this.emitStream(rt)
    }, wait)
  }

  entryIdFor(rt, message) {
    const leaf = safe(() => rt.session.sessionManager.getLeafEntry(), null)
    if (leaf?.type === 'message' && leaf.message?.role === message?.role && leaf.message?.timestamp === message?.timestamp) return leaf.id
    this.liveCounter += 1
    return `live-${this.liveCounter}`
  }

  onEvent(rt, event) {
    const sessionId = rt.session.sessionId
    this.touch()
    switch (event.type) {
      case 'agent_start':
        rt.stream = emptyStream()
        this.emitState(rt, true)
        break
      case 'message_start':
      case 'message_update':
        if (event.message?.role === 'assistant') {
          rt.stream.message = projectMessage(event.message, 'streaming', event.message.timestamp)
          this.scheduleStream(rt)
        }
        break
      case 'message_end': {
        const view = projectMessage(event.message, this.entryIdFor(rt, event.message), event.message?.timestamp)
        if (event.message?.role === 'assistant') rt.stream.message = null
        if (view) this.emit('session.append', { sessionId, message: view })
        if (event.message?.role === 'assistant') this.scheduleStream(rt, true)
        break
      }
      case 'tool_execution_start':
        rt.stream.tools[event.toolCallId] = { toolCallId: event.toolCallId, toolName: event.toolName, status: 'running', output: '', summary: toolSummary(event.args) }
        this.scheduleStream(rt, true)
        break
      case 'tool_execution_update': {
        const tool = rt.stream.tools[event.toolCallId]
        if (tool) {
          tool.output = partialOutput(event.partialResult)
          this.scheduleStream(rt)
        }
        break
      }
      case 'tool_execution_end': {
        const tool = rt.stream.tools[event.toolCallId] ?? { toolCallId: event.toolCallId, toolName: event.toolName, output: '', summary: '' }
        tool.status = event.isError ? 'error' : 'done'
        if (typeof event.durationMs === 'number') tool.durationMs = Math.round(event.durationMs)
        rt.stream.tools[event.toolCallId] = tool
        this.scheduleStream(rt, true)
        this.emit('workspace.changed', { sessionId })
        break
      }
      case 'agent_settled':
        clearTimeout(rt.streamTimer)
        rt.streamTimer = null
        rt.stream = emptyStream()
        // A full snapshot reconciles anything the live events approximated
        // (entry ids, retried attempts removed from the branch).
        this.emit('session.view', this.view(rt))
        this.emit('sessions.changed', {})
        break
      case 'session_info_changed':
      case 'thinking_level_changed':
        this.emitState(rt)
        if (event.type === 'session_info_changed') this.emit('sessions.changed', {})
        break
      case 'auto_retry_start':
        this.emit('session.notice', { sessionId, kind: 'retry', attempt: event.attempt, maxAttempts: event.maxAttempts, message: truncate(String(event.errorMessage ?? ''), 400) })
        break
      case 'compaction_start':
        this.emit('session.notice', { sessionId, kind: 'compacting' })
        break
      case 'compaction_end':
        this.emit('session.notice', { sessionId, kind: event.errorMessage ? 'compaction_failed' : 'compacted', message: truncate(String(event.errorMessage ?? ''), 400) })
        break
      default:
        break
    }
  }
}

// ---- Process bootstrap ------------------------------------------------------------

function createTransport() {
  if (process.parentPort) {
    // Electron utility process.
    return {
      send: (message) => process.parentPort.postMessage(message),
      onMessage: (listener) => process.parentPort.on('message', (event) => listener(event.data)),
    }
  }
  if (typeof process.send === 'function') {
    // Node child process (tests, development).
    return {
      send: (message) => process.send(message),
      onMessage: (listener) => process.on('message', listener),
    }
  }
  throw new Error('The agent host must run as a child process')
}

async function main() {
  const agentDir = process.env.AIVORY_AGENT_DIR
  if (!agentDir) throw new Error('AIVORY_AGENT_DIR is required')
  // No automatic requests to pi.dev; the only traffic is to configured providers.
  process.env.PI_OFFLINE = '1'
  process.on('unhandledRejection', (reason) => console.error('agent host: unhandled rejection', reason))
  const sdk = await import('@earendil-works/pi-coding-agent')
  const transport = createTransport()
  const host = new AgentHost({
    sdk,
    agentDir,
    emit: (event, data) => transport.send({ type: 'event', event, data }),
    credentialChanged: (providerId, credential) => transport.send({ type: 'credential', providerId, credential }),
    onIdleExit: () => process.exit(0),
    idleExitMs: Number(process.env.AIVORY_AGENT_IDLE_MS) > 0 ? Number(process.env.AIVORY_AGENT_IDLE_MS) : IDLE_EXIT_MS,
  })
  await host.init()
  transport.onMessage(async (message) => {
    if (message?.type === 'shutdown') {
      try { await host.dispose() } finally { process.exit(0) }
    }
    if (!message || message.type !== 'request') return
    try {
      const result = await host.handle(message.method, message.params ?? {})
      transport.send({ type: 'response', id: message.id, ok: true, result })
    } catch (error) {
      transport.send({ type: 'response', id: message.id, ok: false, error: { code: error?.code ?? 'host_error', message: truncate(String(error?.message ?? error), 2_000) } })
    }
  })
  transport.send({ type: 'ready', sdkVersion: sdk.VERSION })
}

if (process.env.AIVORY_AGENT_HOST === '1') {
  main().catch((error) => {
    console.error('agent host failed to start', error)
    process.exit(1)
  })
}
