import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * MCP servers in work mode run on this computer, through Pi's MCP extension.
 *
 * Two sources feed it:
 * - Services explicitly imported from the Aivory account (chat mode's MCP services and
 *   connectors). The server sends their address and the names of the
 *   credentials they take, never the values (server/internal/api/work_mcp_connection.go).
 *   The member enters their own values here; they are kept in
 *   `mcp-aivory.json` (0600) beside Aivory's other local credentials.
 * - The member's own servers in `mcp.json`, in Pi's format (stdio or HTTP).
 *
 * A folder's `.pi/mcp.json` is not read: a cloned repository could otherwise
 * start programs. Calls go straight to the servers; nothing is relayed
 * through the Aivory server.
 */

export const MCP_FILE = 'mcp.json'
export const AIVORY_MCP_FILE = 'mcp-aivory.json'
const EXPOSURES = new Set(['codemode', 'deferred', 'direct', 'hidden'])
const FIELD_KINDS = new Set(['header', 'query', 'path'])
const MAX_SERVERS = 60
const MAX_VALUE = 8_000
const MAX_FIELDS = 32
const NAME = /^[A-Za-z0-9_-]{1,64}$/
const prefixKey = (name) => name.replace(/-/g, '_').toLowerCase()
const failure = (code, message) => Object.assign(new Error(message), { code })
const HEADER = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/

const hash = (value) => createHash('sha256').update(String(value)).digest('hex')
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const plain = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null)

/** Pi names a server's tools `mcp__<server>__<tool>` with characters other than letters, digits and `_` replaced. */
export const toolPrefix = (server) => `mcp__${server.replace(/[^A-Za-z0-9_]/g, '_')}__`

/** A Pi-safe, stable server name for a shared service: its title plus a short hash of its id. */
export function sharedServerName(id, title) {
  const base = String(title ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '')
  return `${base || 'mcp'}-${hash(id).slice(0, 4)}`
}

/** A shared service's connection from the catalog: an http(s) URL template and the fields it takes. */
export function normalizeConnection(input) {
  const value = plain(input)
  if (!value || typeof value.url !== 'string' || value.url.length > 4_000) return null
  let url
  try { url = new URL(value.url.replaceAll('{{', '%7B%7B').replaceAll('}}', '%7D%7D')) } catch { return null }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null
  const fields = []
  const seen = new Set()
  for (const field of (Array.isArray(value.fields) ? value.fields : []).slice(0, MAX_FIELDS)) {
    const kind = field?.kind
    const name = text(field?.name, 128)
    if (!FIELD_KINDS.has(kind) || !name || seen.has(`${kind}:${name}`)) continue
    if (kind === 'header' && !HEADER.test(name)) continue
    if (kind === 'path' && !/^path\d{1,2}$/.test(name)) continue
    seen.add(`${kind}:${name}`)
    fields.push({ kind, name })
  }
  const template = value.url.matchAll(/\{\{([^{}]+)\}\}/g)
  for (const [token, name] of template) {
    if (!url.pathname.includes(encodeURIComponent(token)) || !seen.has(`path:${name}`)) return null
  }
  return { url: value.url, fields }
}

/** One server from `mcp.json`, checked: a stdio command or an http(s) URL, plus the shared options. */
export function normalizeServerConfig(input) {
  const value = plain(input)
  if (!value) return { error: 'must be an object' }
  const out = {}
  if (value.type !== undefined && !['stdio', 'http', 'streamable-http'].includes(value.type)) return { error: 'type must be stdio, http or streamable-http' }
  if (typeof value.command === 'string' && value.command.trim()) {
    if (value.url !== undefined) return { error: 'has both command and url' }
    out.command = value.command.trim()
    if (value.args !== undefined) {
      if (!Array.isArray(value.args) || !value.args.every((arg) => typeof arg === 'string')) return { error: 'args must be a list of strings' }
      out.args = [...value.args]
    }
    if (value.env !== undefined) {
      const env = plain(value.env)
      if (!env || !Object.values(env).every((item) => typeof item === 'string')) return { error: 'env must map names to strings' }
      out.env = { ...env }
    }
    if (value.cwd !== undefined) {
      if (typeof value.cwd !== 'string') return { error: 'cwd must be a string' }
      out.cwd = value.cwd
    }
  } else if (typeof value.url === 'string' && value.url.trim()) {
    let url
    try { url = new URL(value.url.trim()) } catch { return { error: 'url is not valid' } }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return { error: 'url must use http or https' }
    out.url = value.url.trim()
    if (value.headers !== undefined) {
      const headers = plain(value.headers)
      if (!headers || !Object.entries(headers).every(([name, item]) => HEADER.test(name) && typeof item === 'string')) return { error: 'headers must map header names to strings' }
      out.headers = { ...headers }
    }
    for (const key of ['oauth', 'auth']) if (plain(value[key])) out[key] = { ...value[key] }
  } else {
    return { error: 'needs a command or a url' }
  }
  if (value.exposure !== undefined) {
    const exposure = value.exposure === 'codemode-deferred' ? 'codemode' : value.exposure
    if (!EXPOSURES.has(exposure)) return { error: 'exposure must be codemode, deferred, direct or hidden' }
    out.exposure = exposure
  }
  if (value.toolExposure !== undefined) {
    const map = plain(value.toolExposure)
    if (!map || !Object.values(map).every((item) => EXPOSURES.has(item === 'codemode-deferred' ? 'codemode' : item))) return { error: 'toolExposure values must be exposures' }
    out.toolExposure = Object.fromEntries(Object.entries(map).map(([key, item]) => [key, item === 'codemode-deferred' ? 'codemode' : item]))
  }
  if (typeof value.description === 'string') out.description = value.description.slice(0, 1_000)
  if (value.enabled === false) out.enabled = false
  if (Number.isFinite(value.timeout) && value.timeout > 0) out.timeout = Math.min(value.timeout, 3_600)
  if (value.protocol === '2026-07-28' || value.protocol === 'auto') out.protocol = value.protocol
  return { config: out }
}

/** The URL and headers of a shared service with the member's values filled in, or what is missing. */
export function fillConnection(connection, values = {}) {
  const missing = []
  let address = connection.url
  for (const field of connection.fields.filter(({ kind }) => kind === 'path')) {
    const value = values[`path:${field.name}`]
    if (!value) missing.push(field)
    else address = address.replaceAll(`{{${field.name}}}`, encodeURIComponent(value))
  }
  if (missing.length) return { missing }
  const url = new URL(address)
  for (const field of connection.fields.filter(({ kind }) => kind === 'query')) {
    const value = values[`query:${field.name}`]
    if (value) url.searchParams.set(field.name, value)
  }
  const headers = {}
  for (const field of connection.fields.filter(({ kind }) => kind === 'header')) {
    const value = values[`header:${field.name}`]
    if (value) headers[field.name] = value
  }
  return { url: url.href, headers, missing }
}

async function writePrivate(file, data) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, data, { mode: 0o600, flag: 'wx' })
    await rename(temporary, file)
    await chmod(file, 0o600).catch(() => {})
  } finally { await rm(temporary, { force: true }).catch(() => {}) }
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

function accountServer(input) {
  const id = text(input?.id, 128)
  const title = text(input?.name, 200)
  const connection = normalizeConnection(input?.connection)
  const tools = Array.isArray(input?.tools)
    ? [...new Set(input.tools.slice(0, 300).filter((tool) => typeof tool === 'string' && tool.length <= 128 && tool && !tool.includes('*')))]
    : []
  if (!id || !title || !connection || !tools.length) return null
  return { id, name: sharedServerName(id, title), title, connection, tools,
    icon: text(input.icon, 100), description: text(input.description, 1000), connectorId: text(input.connectorId, 128) }
}

export class WorkMcp {
  #shared = []
  #prefs = { servers: {} }
  #local = { servers: [], errors: [] }
  #localRaw = {}
  #localReadError = false
  #writes = Promise.resolve()

  constructor({ agentDir, codemode = () => true }) {
    this.file = path.join(agentDir, MCP_FILE)
    this.aivoryFile = path.join(agentDir, AIVORY_MCP_FILE)
    this.codemode = codemode
  }

  #write(action) {
    const run = this.#writes.then(action)
    this.#writes = run.catch(() => {})
    return run
  }

  async load() {
    const prefs = plain(await readJson(this.aivoryFile).catch(() => null))
    this.#prefs = { servers: plain(prefs?.servers) ?? {} }
    await this.#loadLocal()
    this.#refresh()
  }

  async #loadLocal() {
    const servers = []
    const errors = []
    let raw = {}
    this.#localReadError = false
    try {
      const value = await readJson(this.file)
      if (value !== null) {
        raw = plain(value)
        if (!raw || (value.mcpServers !== undefined && !plain(value.mcpServers))) throw new Error('mcpServers must be an object')
      }
    } catch (error) {
      errors.push(`${MCP_FILE}: ${String(error?.message ?? error).slice(0, 300)}`)
      this.#localReadError = true
      raw = {}
    }
    this.#localRaw = raw ?? {}
    for (const [name, entry] of Object.entries(plain(raw?.mcpServers) ?? {}).slice(0, MAX_SERVERS)) {
      if (!NAME.test(name)) {
        errors.push(`${MCP_FILE}: "${name.slice(0, 64)}": names may contain only letters, digits, _ and -`)
        continue
      }
      const { config, error } = normalizeServerConfig(entry)
      if (error) errors.push(`${MCP_FILE}: "${name}" ${error}`)
      else servers.push({ name, config })
    }
    this.#local = { servers, errors }
  }

  #refresh() {
    this.#shared = Object.entries(this.#prefs.servers).flatMap(([id, prefs]) => {
      const server = accountServer(prefs?.imported)
      return server?.id === id ? [server] : []
    })
  }

  importAccount(input) {
    return this.#write(async () => {
      const server = accountServer(input)
      if (!server) throw failure('invalid_input', 'Invalid account connector')
      if (this.#shared.length >= MAX_SERVERS) throw failure('invalid_input', 'Too many installed connectors')
      if (this.#shared.some(({ id }) => id === server.id)) throw failure('mcp_exists', 'This connector is already installed')
      await this.#loadLocal()
      this.#checkName(server.name)
      const prefs = plain(Object.hasOwn(this.#prefs.servers, server.id) ? this.#prefs.servers[server.id] : null) ?? {}
      const values = Object.fromEntries(server.connection.fields.flatMap(({ kind, name }) => {
        const key = `${kind}:${name}`
        const value = prefs.values?.[key]
        return typeof value === 'string' && value.length <= MAX_VALUE && !/[\r\n\0]/.test(value) ? [[key, value]] : []
      }))
      const imported = { ...server, name: server.title }
      await this.#savePrefs({ ...this.#prefs.servers, [server.id]: { ...prefs, values, imported } })
    })
  }

  removeAccount(id) {
    return this.#write(async () => {
      if (!this.#shared.some((server) => server.id === id)) throw failure('not_found', 'Unknown MCP service')
      const servers = { ...this.#prefs.servers }
      delete servers[id]
      await this.#savePrefs(servers)
    })
  }

  #exposure(value) {
    const exposure = EXPOSURES.has(value) ? value : 'codemode'
    // Without codemode, tools meant for scripts are declared directly instead.
    return exposure === 'codemode' && !this.codemode() ? 'direct' : exposure
  }

  /** What Pi's MCP extension connects (`loadConfig` of createMcpExtension). */
  loadConfig() {
    const servers = []
    const errors = [...this.#local.errors]
    const taken = new Set()
    for (const { name, config } of this.#local.servers) {
      taken.add(prefixKey(name))
      const entry = { ...config }
      if (entry.exposure === undefined || entry.exposure === 'codemode') entry.exposure = this.#exposure(entry.exposure)
      if (entry.toolExposure) entry.toolExposure = Object.fromEntries(Object.entries(entry.toolExposure).map(([tool, item]) => [tool, this.#exposure(item)]))
      servers.push({ name, config: entry, source: this.file, scope: 'global' })
    }
    for (const server of this.#shared) {
      if (taken.has(prefixKey(server.name))) {
        errors.push(`"${server.name}" in ${MCP_FILE} replaces the service shared from Aivory.`)
        continue
      }
      taken.add(prefixKey(server.name))
      const prefs = plain(this.#prefs.servers[server.id]) ?? {}
      const filled = fillConnection(server.connection, plain(prefs.values) ?? {})
      const exposure = this.#exposure(prefs.exposure)
      const config = {
        url: filled.url ?? server.connection.url.replace(/\{\{path\d+\}\}/g, 'missing'),
        description: (server.description || server.title).slice(0, 1_000),
        exposure,
        toolExposure: { ...Object.fromEntries(server.tools.map((tool) => [tool, exposure])), '*': 'hidden' },
        ...(filled.headers && Object.keys(filled.headers).length ? { headers: filled.headers } : {}),
        // A key embedded in the address is still missing: nothing to connect to yet.
        ...(filled.missing.length || prefs.enabled === false ? { enabled: false } : {}),
      }
      servers.push({ name: server.name, config, source: this.aivoryFile, scope: 'global' })
    }
    return { servers, errors, autoEnableCodemode: this.codemode() }
  }

  /** Saves `/mcp` changes (enabled, exposure) for a server. */
  updateConfig(entry, patch) {
    return this.#write(() => this.#updateConfig(entry, patch))
  }

  async #updateConfig(entry, patch) {
    const shared = entry?.source === this.file ? undefined : this.#shared.find((server) => server.name === entry?.name)
    if (shared) {
      const prefs = { ...(plain(this.#prefs.servers[shared.id]) ?? {}) }
      if (patch?.enabled !== undefined) prefs.enabled = patch.enabled !== false
      if (patch?.exposure !== undefined && EXPOSURES.has(patch.exposure)) prefs.exposure = patch.exposure
      await this.#savePrefs({ ...this.#prefs.servers, [shared.id]: prefs })
      return
    }
    await this.#loadLocal()
    const servers = plain(this.#localRaw.mcpServers) ?? {}
    const raw = Object.hasOwn(servers, entry?.name) ? plain(servers[entry.name]) : null
    if (!raw) return
    const next = { ...raw }
    for (const field of ['enabled', 'exposure', 'toolExposure']) {
      if (patch?.[field] === undefined) continue
      if ((field === 'enabled' && patch[field] === true) || (field === 'exposure' && patch[field] === 'codemode')) delete next[field]
      else next[field] = patch[field]
    }
    await this.#saveLocal({ ...plain(this.#localRaw.mcpServers), [entry.name]: next })
  }

  async #savePrefs(servers) {
    await writePrivate(this.aivoryFile, `${JSON.stringify({ version: 2, servers }, null, 2)}\n`)
    this.#prefs = { servers }
    this.#refresh()
  }

  async #saveLocal(mcpServers) {
    if (this.#localReadError) throw failure('invalid_input', 'Fix mcp.json before saving changes')
    await writePrivate(this.file, `${JSON.stringify({ ...this.#localRaw, mcpServers }, null, 2)}\n`)
    await this.#loadLocal()
  }

  /** Tool name prefix → readable server name, for approval cards. */
  serverTitles() {
    const titles = new Map()
    for (const { name } of this.#local.servers) titles.set(toolPrefix(name), name)
    for (const server of this.#shared) if (!titles.has(toolPrefix(server.name))) titles.set(toolPrefix(server.name), server.title)
    return titles
  }

  get configured() {
    return this.#local.servers.length + this.#shared.length > 0
  }

  /** The settings view: shared services (which fields are set, never their values) and local servers. */
  view() {
    const shared = this.#shared.map((server) => {
      const prefs = plain(this.#prefs.servers[server.id]) ?? {}
      const values = plain(prefs.values) ?? {}
      return {
        id: server.id, name: server.name, title: server.title, icon: server.icon, description: server.description,
        connectorId: server.connectorId, url: server.connection.url, tools: server.tools.length,
        fields: server.connection.fields.map((field) => ({ ...field, set: Boolean(values[`${field.kind}:${field.name}`]) })),
        exposure: EXPOSURES.has(prefs.exposure) ? prefs.exposure : 'codemode',
        enabled: prefs.enabled !== false,
        shadowed: this.#local.servers.some(({ name }) => prefixKey(name) === prefixKey(server.name)),
      }
    })
    const local = this.#local.servers.map(({ name, config }) => ({
      name, transport: config.command ? 'stdio' : 'http',
      ...(config.command ? { command: [config.command, ...(config.args ?? [])].join(' ').slice(0, 500) } : { url: config.url }),
      description: config.description ?? '', exposure: config.exposure ?? 'codemode', enabled: config.enabled !== false,
    }))
    return { shared, local, errors: this.#local.errors, file: this.file }
  }

  /** Stores the member's values for a shared service's fields; an empty value clears one. */
  setValues(id, values) {
    return this.#write(() => this.#setValues(id, values))
  }

  async #setValues(id, values) {
    const server = this.#shared.find((item) => item.id === id)
    if (!server) throw Object.assign(new Error('Unknown MCP service'), { code: 'not_found' })
    const input = plain(values)
    if (!input) throw Object.assign(new Error('values must be an object'), { code: 'invalid_input' })
    const prefs = { ...(plain(this.#prefs.servers[id]) ?? {}) }
    const next = { ...(plain(prefs.values) ?? {}) }
    for (const [key, value] of Object.entries(input)) {
      if (!server.connection.fields.some((field) => `${field.kind}:${field.name}` === key)) {
        throw Object.assign(new Error(`Unknown field ${key.slice(0, 140)}`), { code: 'invalid_input' })
      }
      if (value === null || value === '') delete next[key]
      else if (typeof value === 'string' && value.length <= MAX_VALUE && !/[\r\n\0]/.test(value)) next[key] = value
      else throw Object.assign(new Error('Values must be single-line text'), { code: 'invalid_input' })
    }
    prefs.values = next
    await this.#savePrefs({ ...this.#prefs.servers, [id]: prefs })
  }

  /** Enables, disables or changes the exposure of a server from either source. */
  async setServer(name, { enabled, exposure, local } = {}) {
    if (exposure !== undefined && !EXPOSURES.has(exposure)) throw Object.assign(new Error('Unknown exposure'), { code: 'invalid_input' })
    if (enabled !== undefined && typeof enabled !== 'boolean') throw Object.assign(new Error('enabled must be true or false'), { code: 'invalid_input' })
    const known = this.#shared.some((server) => server.name === name) || this.#local.servers.some((server) => server.name === name)
    if (!known) throw Object.assign(new Error('Unknown MCP server'), { code: 'not_found' })
    await this.updateConfig({ name, ...(local ? { source: this.file } : {}) }, { enabled, exposure })
  }

  #checkName(name, reserved = []) {
    if (typeof name !== 'string' || !NAME.test(name)) throw failure('invalid_input', 'Names may contain only letters, digits, _ and -')
    const used = [...reserved, ...this.#shared.map((server) => server.name)]
    if (used.some((item) => prefixKey(item) === prefixKey(name)) ||
      Object.keys(plain(this.#localRaw.mcpServers) ?? {}).some((item) => prefixKey(item) === prefixKey(name))) {
      throw failure('mcp_exists', 'A connector already uses this name')
    }
  }

  addLocal(name, input) {
    return this.#write(() => this.#importLocal([[name, input]]))
  }

  importLocal(input) {
    const servers = plain(input?.mcpServers)
    if (!servers || !Object.keys(servers).length) throw failure('invalid_mcp_file', 'Expected a nonempty mcpServers object')
    return this.#write(() => this.#importLocal(Object.entries(servers)))
  }

  async #importLocal(entries) {
    await this.#loadLocal()
    const servers = plain(this.#localRaw.mcpServers) ?? {}
    if (Object.keys(servers).length + entries.length > MAX_SERVERS) throw failure('invalid_mcp_file', 'Too many installed connectors')
    const additions = []
    for (const [name, input] of entries) {
      this.#checkName(name, additions.map(([existing]) => existing))
      const { config, error } = normalizeServerConfig(input)
      if (error) throw failure('invalid_mcp_file', `${name}: ${error}`)
      additions.push([name, config])
    }
    await this.#saveLocal({ ...servers, ...Object.fromEntries(additions) })
  }

  async localConfig(name) {
    return this.#write(async () => {
      await this.#loadLocal()
      const servers = plain(this.#localRaw.mcpServers) ?? {}
      if (!Object.hasOwn(servers, name)) throw failure('not_found', 'Unknown MCP server')
      return servers[name]
    })
  }

  editLocal(name, input) {
    return this.#write(async () => {
      await this.#loadLocal()
      const servers = plain(this.#localRaw.mcpServers) ?? {}
      if (!Object.hasOwn(servers, name)) throw failure('not_found', 'Unknown MCP server')
      const { config, error } = normalizeServerConfig(input)
      if (error) throw failure('invalid_mcp_file', error)
      await this.#saveLocal({ ...servers, [name]: config })
    })
  }

  removeLocal(name) {
    return this.#write(async () => {
      await this.#loadLocal()
      const servers = { ...plain(this.#localRaw.mcpServers) }
      if (!Object.hasOwn(servers, name)) throw failure('not_found', 'Unknown MCP server')
      delete servers[name]
      await this.#saveLocal(servers)
    })
  }

  /** Reads `mcp.json` again after the member edited it. */
  reloadLocal() {
    return this.#write(() => this.#loadLocal())
  }
}
