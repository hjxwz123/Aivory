import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { normalizeCatalog } from './work-market.mjs'

/**
 * MCP servers in work mode run on this computer, through Pi's MCP extension,
 * from the member's own `mcp.json` in Pi's format (stdio or HTTP). Servers
 * installed from ModelScope are ordinary entries there, with a `catalog`
 * note (id, title, logo) the library shows; Pi never sees it.
 *
 * Work mode reads nothing about MCP from the Aivory account. A folder's
 * `.pi/mcp.json` is not read either: a cloned repository could otherwise
 * start programs. Calls go straight to the servers.
 */

export const MCP_FILE = 'mcp.json'
const EXPOSURES = new Set(['codemode', 'deferred', 'direct', 'hidden'])
const MAX_SERVERS = 60
const NAME = /^[A-Za-z0-9_-]{1,64}$/
const prefixKey = (name) => name.replace(/-/g, '_').toLowerCase()
const failure = (code, message) => Object.assign(new Error(message), { code })
const HEADER = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/

const plain = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null)

/** Pi names a server's tools `mcp__<server>__<tool>` with characters other than letters, digits and `_` replaced. */
export const toolPrefix = (server) => `mcp__${server.replace(/[^A-Za-z0-9_]/g, '_')}__`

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
  const catalog = normalizeCatalog(value.catalog)
  if (catalog) out.catalog = catalog
  return { config: out }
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

export class WorkMcp {
  #local = { servers: [], errors: [] }
  #localRaw = {}
  #localReadError = false
  #writes = Promise.resolve()

  constructor({ agentDir, codemode = () => true }) {
    this.file = path.join(agentDir, MCP_FILE)
    this.codemode = codemode
  }

  #write(action) {
    const run = this.#writes.then(action)
    this.#writes = run.catch(() => {})
    return run
  }

  async load() {
    await this.#loadLocal()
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

  #exposure(value) {
    const exposure = EXPOSURES.has(value) ? value : 'codemode'
    // Without codemode, tools meant for scripts are declared directly instead.
    return exposure === 'codemode' && !this.codemode() ? 'direct' : exposure
  }

  /** What Pi's MCP extension connects (`loadConfig` of createMcpExtension). */
  loadConfig() {
    const servers = []
    const errors = [...this.#local.errors]
    for (const { name, config } of this.#local.servers) {
      const entry = { ...config }
      delete entry.catalog
      if (entry.exposure === undefined || entry.exposure === 'codemode') entry.exposure = this.#exposure(entry.exposure)
      if (entry.toolExposure) entry.toolExposure = Object.fromEntries(Object.entries(entry.toolExposure).map(([tool, item]) => [tool, this.#exposure(item)]))
      servers.push({ name, config: entry, source: this.file, scope: 'global' })
    }
    return { servers, errors, autoEnableCodemode: this.codemode() }
  }

  /** Saves `/mcp` changes (enabled, exposure) for a server. */
  updateConfig(entry, patch) {
    return this.#write(() => this.#updateConfig(entry, patch))
  }

  async #updateConfig(entry, patch) {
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

  async #saveLocal(mcpServers) {
    if (this.#localReadError) throw failure('invalid_input', 'Fix mcp.json before saving changes')
    await writePrivate(this.file, `${JSON.stringify({ ...this.#localRaw, mcpServers }, null, 2)}\n`)
    await this.#loadLocal()
  }

  /** Tool name prefix → readable server name, for approval cards. */
  serverTitles() {
    const titles = new Map()
    for (const { name, config } of this.#local.servers) titles.set(toolPrefix(name), config.catalog?.title ?? name)
    return titles
  }

  /** A server's checked config from mcp.json, or null. */
  serverConfig(name) {
    return this.#local.servers.find((server) => server.name === name)?.config ?? null
  }

  get configured() {
    return this.#local.servers.length > 0
  }

  /** The settings view: the servers in mcp.json and what is wrong with the file. */
  view() {
    const local = this.#local.servers.map(({ name, config }) => ({
      name, transport: config.command ? 'stdio' : 'http',
      ...(config.command ? { command: [config.command, ...(config.args ?? [])].join(' ').slice(0, 500) } : { url: config.url }),
      description: config.description ?? '', exposure: config.exposure ?? 'codemode', enabled: config.enabled !== false,
      ...(config.catalog ? { catalog: config.catalog } : {}),
    }))
    return { local, errors: this.#local.errors, file: this.file }
  }

  /** Enables, disables or changes the exposure of a server. */
  async setServer(name, { enabled, exposure } = {}) {
    if (exposure !== undefined && !EXPOSURES.has(exposure)) throw Object.assign(new Error('Unknown exposure'), { code: 'invalid_input' })
    if (enabled !== undefined && typeof enabled !== 'boolean') throw Object.assign(new Error('enabled must be true or false'), { code: 'invalid_input' })
    if (!this.#local.servers.some((server) => server.name === name)) throw Object.assign(new Error('Unknown MCP server'), { code: 'not_found' })
    await this.updateConfig({ name }, { enabled, exposure })
  }

  #checkName(name, reserved = []) {
    if (typeof name !== 'string' || !NAME.test(name)) throw failure('invalid_input', 'Names may contain only letters, digits, _ and -')
    if (reserved.some((item) => prefixKey(item) === prefixKey(name)) ||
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
