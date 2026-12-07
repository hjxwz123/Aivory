import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * Work mode's catalog of public skills and MCP servers: ModelScope's OpenAPI
 * (https://www.modelscope.cn/.well-known/openapi.json), requested from this
 * computer. Nothing goes through the Aivory server and no account data is
 * sent; an optional ModelScope token stays in `modelscope.json` (0600).
 *
 * Skills install from the archive ModelScope's own installer downloads
 * (`/skills/<id>/archive/zip/master`); MCP servers install from the
 * `server_config` of their detail page, written to the member's `mcp.json`.
 */

export const MODELSCOPE_API = 'https://modelscope.cn/openapi/v1'
export const MODELSCOPE_SITE = 'https://www.modelscope.cn'
export const MARKET_PAGE_SIZE = 20
export const SKILL_SEARCH_NAME = 'find-skills'
export const SKILL_SEARCH_TOOL = 'search_skills'
/** The MCP list answers only while page_number × page_size ≤ 100. */
export const MCP_LIST_WINDOW = 100
const TOKEN_FILE = 'modelscope.json'
const TIMEOUT_MS = 20_000
const ARCHIVE_TIMEOUT_MS = 60_000
const MAX_JSON = 4 * 1024 * 1024
export const MAX_SKILL_ARCHIVE = 10 * 1024 * 1024
const MAX_VALUE = 8_000
const MAX_FIELDS = 32
const ID = /^@?[\w.-]{1,100}\/[\w.-]{1,128}$/
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/
const HEADER = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/
/** Sample values in published configs ("xxxx", "<key>", "your_api_key_here", "sk-xxxx", "${KEY}"). */
const PLACEHOLDER = /^(?:x{3,}|\*{3,}|<[^<>]*>|\$\{[^{}]*\}|your[\s_-].*|.*_here(?:_[a-z]+)?|sk-x{2,}|\.{3})$/i
const SECRET = /key|token|secret|password|passwd|auth|credential|cookie/i
const TOKEN = /\$\{([A-Za-z_][A-Za-z0-9_]{0,127})\}/g

const failure = (code, message) => Object.assign(new Error(message), { code })
const plain = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null)
const count = (value) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0)

/** One line of display text: control characters and runs of spaces collapsed. */
export function clean(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

function httpsUrl(value) {
  if (typeof value !== 'string' || value.length > 2_000) return ''
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

export function validCatalogId(value) {
  return typeof value === 'string' && ID.test(value) && !value.split('/').some((part) => /^@?\.{1,2}$/.test(part))
}

/** Registry names (com.notion/mcp); work-registry.mjs lists them. */
const REGISTRY_ID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,199}\/[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/

/**
 * Where a skill or connector came from, as kept beside it (mcp.json, the
 * skill's marker file): ModelScope, or the MCP Registry with the service's site.
 */
export function normalizeCatalog(input) {
  const value = plain(input)
  if (value?.source === 'registry' && typeof value.id === 'string' && REGISTRY_ID.test(value.id) && !value.id.includes('..')) {
    const url = httpsUrl(value.url)
    return { source: 'registry', id: value.id, title: clean(value.title, 120) || value.id.split('/').pop(), logo: httpsUrl(value.logo), ...(url ? { url } : {}) }
  }
  if (!value || value.source !== 'modelscope' || !validCatalogId(value.id)) return null
  return { source: 'modelscope', id: value.id, title: clean(value.title, 120) || value.id.split('/').pop(), logo: httpsUrl(value.logo) }
}

export const marketUrl = (kind, id) => `${MODELSCOPE_SITE}/${kind === 'skill' ? 'skills' : 'mcp/servers'}/${id}`

const localized = (raw, locale) => plain(plain(raw?.locales)?.[locale]) ?? {}

function skillItem(raw, locale) {
  const id = clean(raw?.id, 240)
  if (!validCatalogId(id)) return null
  const local = localized(raw, locale)
  return {
    id, name: clean(raw.display_name, 120) || id.split('/').pop(),
    description: clean(local.description, 600) || clean(raw.description, 600),
    logo: httpsUrl(raw.logo_url), author: clean(raw.owner, 100).replace(/^@/, '') || id.split('/')[0].replace(/^@/, ''),
    category: clean(local.category, 40), downloads: count(raw.downloads), views: count(raw.view_count),
    url: marketUrl('skill', id),
  }
}

/** Many MCP servers on ModelScope have no description but are tagged: show the tags instead. */
const tagLine = (tags) => (Array.isArray(tags) ? tags : []).map((tag) => clean(tag, 40)).filter(Boolean).slice(0, 8).join(' · ')

function mcpItem(raw, locale) {
  const id = clean(raw?.id, 240)
  if (!validCatalogId(id)) return null
  const local = localized(raw, locale)
  const name = locale === 'zh' ? clean(raw.chinese_name, 120) || clean(local.name, 120) : clean(local.name, 120)
  return {
    id, name: name || clean(raw.name, 120) || id.split('/').pop(),
    description: clean(local.description, 600) || clean(raw.description, 600) || tagLine(raw.tags),
    logo: httpsUrl(raw.logo_url), author: id.split('/')[0].replace(/^@/, ''),
    category: '', downloads: 0, views: count(raw.view_count),
    verified: raw.is_verified === true, url: marketUrl('mcp', id),
  }
}

async function readLimited(response, limit) {
  const declared = Number(response.headers.get('content-length'))
  if (declared > limit) throw failure('market_too_large', 'The download is too large')
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) {
      await reader.cancel().catch(() => {})
      throw failure('market_too_large', 'The download is too large')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

/**
 * The ZIP without what follows it. ModelScope's archive download appends its
 * JSON status (`{"Code":200,…}`) after the ZIP's end record, which strict
 * readers refuse. Only an end record whose central directory ends right
 * before it is trusted.
 */
export function trimZip(bytes) {
  const END = 0x06054b50
  for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 22 - 0xffff - 4096); index--) {
    if (bytes.readUInt32LE(index) !== END) continue
    const size = bytes.readUInt32LE(index + 12)
    const offset = bytes.readUInt32LE(index + 16)
    const end = index + 22 + bytes.readUInt16LE(index + 20)
    if (offset + size === index && end <= bytes.length) return end === bytes.length ? bytes : bytes.subarray(0, end)
  }
  return bytes
}

function serverName(value, id) {
  const fromKey = clean(value, 200).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '')
  if (SERVER_NAME.test(fromKey)) return fromKey
  const fromId = id.split('/').pop().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '')
  return SERVER_NAME.test(fromId) ? fromId : 'mcp'
}

const strings = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string')

/** The first entry of a published `server_config` this computer can run: a command, or an http(s) address. */
function pickConfig(list, platform) {
  const candidates = []
  for (const entry of Array.isArray(list) ? list.slice(0, 20) : []) {
    for (const [key, raw] of Object.entries(plain(plain(entry)?.mcpServers) ?? {}).slice(0, 10)) {
      const value = plain(raw)
      if (!value) continue
      if (typeof value.command === 'string' && value.command.trim()) {
        const command = value.command.trim()
        const args = strings(value.args) ? value.args.slice(0, 100) : []
        if (command === '...' || args.includes('...')) continue
        // `cmd /c npx …` is the Windows spelling of the same server.
        const windowsOnly = /^cmd(?:\.exe)?$/i.test(command)
        const env = Object.fromEntries(Object.entries(plain(value.env) ?? {})
          .filter(([name, item]) => ENV_NAME.test(name) && typeof item === 'string').slice(0, MAX_FIELDS))
        candidates.push({ key, windowsOnly, config: { command, ...(args.length ? { args } : {}), ...(Object.keys(env).length ? { env } : {}) } })
      } else if (httpsUrl(value.url) || /^http:\/\//i.test(value.url ?? '')) {
        const headers = Object.fromEntries(Object.entries(plain(value.headers) ?? {})
          .filter(([name, item]) => HEADER.test(name) && typeof item === 'string').slice(0, MAX_FIELDS))
        candidates.push({ key, windowsOnly: false, config: { url: value.url.trim(), ...(Object.keys(headers).length ? { headers } : {}) } })
      }
    }
  }
  const windows = platform === 'win32'
  return candidates.find((item) => item.windowsOnly === windows) ?? candidates.find((item) => !item.windowsOnly) ?? null
}

/** The values a published config leaves for the member: sample env values, `${NAME}` tokens and the declared env schema. */
function configFields(config, schema) {
  const properties = plain(plain(schema)?.properties) ?? {}
  const required = new Set(Array.isArray(schema?.required) ? schema.required.filter((name) => typeof name === 'string') : [])
  const fields = new Map()
  const add = (key, { value = '', token = false } = {}) => {
    if (!ENV_NAME.test(key) || fields.has(key) || fields.size >= MAX_FIELDS) return
    const property = plain(properties[key]) ?? {}
    fields.set(key, {
      key, description: clean(property.description, 300) || clean(property.title, 300),
      required: token || required.has(key), secret: SECRET.test(key), value,
    })
  }
  for (const [key, value] of Object.entries(config.env ?? {})) add(key, { value: PLACEHOLDER.test(value.trim()) || !value.trim() ? '' : value.slice(0, MAX_VALUE) })
  const tokens = [...(config.args ?? []), config.url ?? '', ...Object.values(config.headers ?? {})]
  for (const text of tokens) for (const [, name] of text.matchAll(TOKEN)) add(name, { token: true })
  // A declared variable a command reads from its environment.
  if (config.command) for (const key of Object.keys(properties)) add(key)
  return [...fields.values()]
}

/** A config ready for mcp.json: the member's values set in its environment and in `${NAME}` tokens; samples left out. */
export function fillMcpConfig(input, values) {
  const config = plain(input)
  if (!config) throw failure('invalid_input', 'Expected a connector config')
  const given = new Map()
  for (const [key, value] of Object.entries(plain(values) ?? {}).slice(0, MAX_FIELDS)) {
    if (!ENV_NAME.test(key) || typeof value !== 'string' || value.length > MAX_VALUE || /[\r\n\0]/.test(value)) {
      throw failure('invalid_input', 'Values must be single-line text')
    }
    if (value.trim()) given.set(key, value.trim())
  }
  const fill = (text) => text.replace(TOKEN, (token, name) => given.get(name) ?? token)
  const out = { ...config }
  if (strings(config.args)) out.args = config.args.map(fill)
  if (typeof config.url === 'string') out.url = fill(config.url)
  if (plain(config.headers)) out.headers = Object.fromEntries(Object.entries(config.headers).map(([name, item]) => [name, typeof item === 'string' ? fill(item) : item]))
  if (typeof config.command === 'string') {
    const env = {}
    for (const [key, item] of Object.entries(plain(config.env) ?? {})) {
      if (typeof item === 'string' && item.trim() && !PLACEHOLDER.test(item.trim())) env[key] = item
    }
    for (const [key, value] of given) env[key] = value
    if (Object.keys(env).length) out.env = env
    else delete out.env
  }
  return out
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

export class WorkMarket {
  constructor({ agentDir, fetch: fetchImpl = globalThis.fetch, env = process.env, platform = process.platform }) {
    this.tokenFile = path.join(agentDir, TOKEN_FILE)
    this.fetch = fetchImpl
    this.env = env
    this.platform = platform
  }

  async #token() {
    try {
      const value = JSON.parse(await readFile(this.tokenFile, 'utf8'))
      if (typeof value?.token === 'string' && value.token.trim()) return value.token.trim()
    } catch { /* No saved token. */ }
    const env = this.env?.MODELSCOPE_TOKEN
    return typeof env === 'string' && env.trim() ? env.trim() : ''
  }

  async settings() {
    let saved = false
    try { saved = Boolean(JSON.parse(await readFile(this.tokenFile, 'utf8'))?.token) } catch { /* none */ }
    return { token: saved ? 'saved' : this.env?.MODELSCOPE_TOKEN?.trim() ? 'environment' : 'none' }
  }

  /** Saves the member's ModelScope token for catalog requests; an empty value removes it. */
  async setToken(token) {
    if (typeof token !== 'string' || token.length > 500 || /[\s\0]/.test(token.trim()) || /[\r\n]/.test(token)) {
      throw failure('invalid_input', 'Expected a token')
    }
    if (token.trim()) await writePrivate(this.tokenFile, `${JSON.stringify({ token: token.trim() })}\n`)
    else await rm(this.tokenFile, { force: true })
    return this.settings()
  }

  async #request(url, init, { timeout = TIMEOUT_MS, limit = MAX_JSON, token = true } = {}) {
    const headers = { 'User-Agent': 'Aivory-Desktop', ...init?.headers }
    const secret = token ? await this.#token() : ''
    if (secret) headers.Authorization = `Bearer ${secret}`
    let response
    const deadline = AbortSignal.timeout(timeout)
    const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline
    try {
      response = await this.fetch(url, { ...init, headers, redirect: 'follow', signal })
    } catch (error) {
      init?.signal?.throwIfAborted()
      throw failure('market_unreachable', `ModelScope is unreachable: ${clean(String(error?.message ?? error), 200)}`)
    }
    if (response.status === 404) throw failure('not_found', 'ModelScope does not have this item')
    if (response.status === 401 || response.status === 403) throw failure('market_denied', `ModelScope refused the request (${response.status})`)
    if (!response.ok) throw failure('market_failed', `ModelScope answered ${response.status}`)
    return readLimited(response, limit)
  }

  async #json(url, init) {
    const bytes = await this.#request(url, { ...init, headers: { Accept: 'application/json', ...init?.headers } })
    let body
    try { body = JSON.parse(bytes.toString('utf8')) } catch { throw failure('market_failed', 'ModelScope sent an unreadable answer') }
    if (body?.success === false) {
      throw failure(body.code === 'ResourceNotFound' ? 'not_found' : 'market_failed', clean(body.message, 200) || 'ModelScope refused the request')
    }
    return plain(body?.data) ?? {}
  }

  /** One page of skills or MCP servers in ModelScope's order, or of matches for `search`. */
  async list({ kind, search, page, locale, signal } = {}) {
    const query = clean(search, 100)
    const number = Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1
    const language = locale === 'en' ? 'en' : 'zh'
    if (kind === 'skill') {
      const url = new URL(`${MODELSCOPE_API}/skills`)
      url.searchParams.set('page_number', String(number))
      url.searchParams.set('page_size', String(MARKET_PAGE_SIZE))
      if (query) url.searchParams.set('search', query)
      const data = await this.#json(url.href, { signal })
      const items = (Array.isArray(data.skills) ? data.skills : []).slice(0, 100).map((raw) => skillItem(raw, language)).filter(Boolean)
      const total = count(data.total)
      return { kind, items, total, page: number, more: number * MARKET_PAGE_SIZE < total, capped: false }
    }
    if (kind !== 'mcp') throw failure('invalid_input', 'Unknown catalog')
    if (number * MARKET_PAGE_SIZE > MCP_LIST_WINDOW) throw failure('invalid_input', 'ModelScope lists only the first 100 MCP servers')
    const data = await this.#json(`${MODELSCOPE_API}/mcp/servers`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page_number: number, page_size: MARKET_PAGE_SIZE, ...(query ? { search: query } : {}) }),
    })
    const items = (Array.isArray(data.mcp_server_list) ? data.mcp_server_list : []).slice(0, 100).map((raw) => mcpItem(raw, language)).filter(Boolean)
    const total = count(data.total_count)
    return { kind, items, total, page: number, more: number * MARKET_PAGE_SIZE < Math.min(total, MCP_LIST_WINDOW), capped: total > MCP_LIST_WINDOW }
  }

  /** What installing an MCP server would write: a suggested name, the config and the values it needs. */
  async mcpDraft(id, locale) {
    if (!validCatalogId(id)) throw failure('invalid_input', 'Unknown MCP server')
    const raw = await this.#json(`${MODELSCOPE_API}/mcp/servers/${id}`)
    const item = mcpItem({ ...raw, id }, locale === 'en' ? 'en' : 'zh')
    const choice = pickConfig(raw.server_config, this.platform)
    if (!item || !choice) return { item, name: '', config: null, fields: [] }
    const fields = configFields(choice.config, raw.env_schema)
    const config = { ...choice.config }
    if (config.env) config.env = Object.fromEntries(Object.keys(config.env).map((key) => [key, fields.find((field) => field.key === key)?.value ?? '']))
    return { item, name: serverName(choice.key, id), config, fields }
  }

  /** The skill's files, as ModelScope's installer downloads them. */
  async skillArchive(id) {
    if (!validCatalogId(id)) throw failure('invalid_input', 'Unknown skill')
    const bytes = await this.#request(`${MODELSCOPE_SITE}/skills/${id}/archive/zip/master`, { headers: { Accept: 'application/zip' } },
      { timeout: ARCHIVE_TIMEOUT_MS, limit: MAX_SKILL_ARCHIVE + 64 * 1024, token: false })
    return trimZip(bytes)
  }
}

/** Search the same public catalog from a work task, without installing anything. */
export function skillSearchTool(market) {
  return {
    name: SKILL_SEARCH_TOOL,
    label: 'Find skills',
    description: 'Search or browse published Agent Skills on ModelScope when the user asks to find a skill. Use short search terms from the request.',
    promptSnippet: 'Find published Agent Skills in the ModelScope catalog',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 100, description: 'A short search term. Leave it empty to browse.' },
        page: { type: 'integer', minimum: 1, maximum: 10000 },
        locale: { type: 'string', enum: ['zh', 'en'], description: 'Preferred language for catalog descriptions.' },
      },
    },
    async execute(_id, params, signal) {
      const query = clean(params?.query, 100)
      const result = await market.list({ kind: 'skill', search: query, page: params?.page, locale: params?.locale, signal })
      const items = result.items.slice(0, MARKET_PAGE_SIZE).map(({ id, name, author, description, url }) => ({
        id, name, author, description: description.slice(0, 300), url,
      }))
      const text = JSON.stringify({ query, page: result.page, total: result.total, more: result.more, items })
      return { content: [{ type: 'text', text }], details: { count: items.length } }
    },
  }
}
