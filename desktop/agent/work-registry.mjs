import { FEATURED_CONNECTORS } from './work-featured-connectors.mjs'
import { clean } from './work-market.mjs'

/**
 * Remote connectors from the official MCP Registry
 * (https://registry.modelcontextprotocol.io), requested from this computer:
 * nothing is kept on disk or on the Aivory server, and no account data is
 * sent. Every server with a streamable HTTP address is listed, without
 * checking whether it signs in; once added, connectors that ask for an
 * account show Sign in (work-mcp-auth.mjs), and the few that publish header
 * or address values (API keys) ask for them. Connectors no catalog lists
 * (work-featured-connectors.mjs) come first, and still show when the registry
 * cannot be reached.
 */

export const REGISTRY_API = 'https://registry.modelcontextprotocol.io/v0.1'
/** Servers per registry request; most have an address, the rest are local packages and are skipped. */
const REQUEST_LIMIT = 100
/** A page keeps reading the registry until it has this many connectors (or 4 requests). */
const PAGE_MIN = 24
const PAGE_REQUESTS = 4
const TIMEOUT_MS = 20_000
const MAX_JSON = 4 * 1024 * 1024
const MAX_VALUE = 8_000
const MAX_FIELDS = 32
/** Registry names: a reverse-DNS namespace and a name (com.notion/mcp, io.github.owner/server). */
const ID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,199}\/[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/
const SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/
/** Last parts of names that say nothing about the service (com.notion/mcp): the namespace names it instead. */
const GENERIC = /^(?:mcp|mcp-server|server|remote|remote-mcp|api|official|connector|app|main|default|prod|production|v\d+)$/i
const TEMPLATE = /\{([^{}]{1,128})\}/g

const failure = (code, message) => Object.assign(new Error(message), { code })
const plain = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null)
const list = (value) => (Array.isArray(value) ? value : [])

export function validRegistryId(value) {
  return typeof value === 'string' && ID.test(value) && !value.includes('..')
}

function httpsUrl(value) {
  if (typeof value !== 'string' || value.length > 2_000) return ''
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

/** The namespace as a domain (com.notion → notion.com), and the publisher shown on cards. */
function publisher(id) {
  const labels = id.split('/')[0].split('.')
  if (labels[0] === 'io' && labels[1] === 'github' && labels[2]) return { domain: '', author: labels.slice(2).join('.'), brand: labels[2] }
  return { domain: [...labels].reverse().join('.').toLowerCase(), author: labels.slice(0, 2).reverse().join('.').toLowerCase(), brand: labels[1] ?? labels[0] }
}

const titleCase = (text) => text.split(/[-_.\s]+/).filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ')

/** A key for one value a member fills in: letters, digits and `_`. */
function fieldKey(name) {
  const key = String(name).replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 128)
  return /^[0-9]/.test(key) ? `_${key}` : key
}

/** The address this computer connects to: streamable HTTP over https (Pi has no legacy SSE). */
function usableRemote(server) {
  for (const remote of list(server?.remotes).slice(0, 10)) {
    const value = plain(remote)
    if (!value || (value.type !== 'streamable-http' && value.type !== 'http')) continue
    const url = typeof value.url === 'string' ? value.url.trim() : ''
    // Address variables are filled in later; the rest must already be an https URL.
    if (!httpsUrl(url.replace(TEMPLATE, 'x'))) continue
    const variables = plain(value.variables) ?? {}
    if ([...url.matchAll(TEMPLATE)].some(([, name]) => !plain(variables[name]))) continue
    return { url, variables, headers: list(value.headers).map(plain).filter(Boolean).slice(0, MAX_FIELDS) }
  }
  return null
}

/** The values a remote leaves to the member: address variables, header variables and headers without a value. */
export function remoteFields(remote) {
  const fields = new Map()
  const add = (name, spec, secretByDefault = false) => {
    const key = fieldKey(name)
    if (!key || fields.has(key) || fields.size >= MAX_FIELDS) return
    fields.set(key, {
      key,
      description: clean(spec?.description, 300),
      required: spec?.isRequired !== false,
      secret: typeof spec?.isSecret === 'boolean' ? spec.isSecret : secretByDefault,
      value: typeof spec?.default === 'string' && !spec.isSecret ? spec.default.slice(0, MAX_VALUE) : '',
    })
  }
  for (const [, name] of remote.url.matchAll(TEMPLATE)) add(name, remote.variables[name], /key|token|secret/i.test(name))
  for (const header of remote.headers) {
    if (typeof header.name !== 'string' || !header.name) continue
    if (typeof header.value === 'string' && header.value) {
      const variables = plain(header.variables) ?? {}
      for (const [, name] of header.value.matchAll(TEMPLATE)) add(name, { isSecret: header.isSecret, ...plain(variables[name]) }, true)
    } else {
      add(header.name, { ...header, isRequired: header.isRequired === true }, /auth|key|token|secret/i.test(header.name))
    }
  }
  return [...fields.values()]
}

function registryEntry(raw) {
  const entry = plain(raw)
  const server = plain(entry?.server) ?? entry
  const status = plain(plain(entry?._meta)?.['io.modelcontextprotocol.registry/official'])?.status
  if (!server || (status && status !== 'active')) return null
  const id = clean(server.name, 401)
  if (!validRegistryId(id)) return null
  const remote = usableRemote(server)
  return remote ? { id, server, remote } : null
}

/** A card for the discover list. */
export function registryItem(raw) {
  const entry = registryEntry(raw)
  if (!entry) return null
  const { id, server, remote } = entry
  const { domain, author, brand } = publisher(id)
  const last = id.split('/')[1]
  const host = (() => { try { return new URL(remote.url.replace(TEMPLATE, 'x')).hostname.toLowerCase() } catch { return '' } })()
  const icon = list(server.icons).map((value) => httpsUrl(plain(value)?.src)).find(Boolean) ?? ''
  const fields = remoteFields(remote)
  return {
    id,
    name: clean(server.title, 120) || titleCase(GENERIC.test(last) ? brand : last) || id,
    description: clean(server.description, 600),
    logo: icon,
    author,
    category: '',
    downloads: 0,
    views: 0,
    // The publisher proved the namespace's domain, and the domain serves the connector itself.
    verified: Boolean(domain) && (host === domain || host.endsWith(`.${domain}`)),
    url: httpsUrl(server.websiteUrl) || (host ? `https://${host}` : ''),
    source: 'registry',
    needsValues: fields.some((field) => field.required && !field.value),
  }
}

/** A name for mcp.json from the registry name (or `preferred`), unique among `taken`. */
export function suggestedName(id, taken = new Set(), preferred = '') {
  const last = id.split('/')[1] ?? ''
  const base = (preferred || (GENERIC.test(last) ? publisher(id).brand : last))
    .replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '').toLowerCase() || 'connector'
  if (!taken.has(base)) return base
  for (let index = 2; index < 1000; index++) {
    const name = `${base}-${index}`
    if (!taken.has(name)) return name
  }
  return `${base}-${Date.now() % 100000}`
}

/** The mcp.json entry for a remote, with the member's values in its address and headers. */
export function remoteConfig(remote, values = {}) {
  const given = new Map()
  for (const [key, value] of Object.entries(plain(values) ?? {}).slice(0, MAX_FIELDS)) {
    if (typeof value !== 'string' || value.length > MAX_VALUE || /[\r\n\0]/.test(value)) throw failure('invalid_input', 'Values must be single-line text')
    if (value.trim()) given.set(key, value.trim())
  }
  const fields = new Map(remoteFields(remote).map((field) => [field.key, field]))
  const value = (name) => given.get(fieldKey(name)) ?? (fields.get(fieldKey(name))?.value || '')
  const missing = []
  const url = remote.url.replace(TEMPLATE, (_, name) => {
    const filled = value(name)
    if (!filled) missing.push(fieldKey(name))
    return encodeURIComponent(filled)
  })
  const headers = {}
  for (const header of remote.headers) {
    if (typeof header.name !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(header.name)) continue
    if (typeof header.value === 'string' && header.value) {
      let complete = true
      const filled = header.value.replace(TEMPLATE, (_, name) => {
        const text = value(name)
        if (!text) complete = false
        return text
      })
      if (complete) headers[header.name] = filled
      else if (header.isRequired === true) missing.push(...[...header.value.matchAll(TEMPLATE)].map(([, name]) => fieldKey(name)).filter((key) => !value(key)))
    } else {
      const filled = value(header.name)
      if (filled) headers[header.name] = filled
      else if (header.isRequired === true) missing.push(fieldKey(header.name))
    }
  }
  if (missing.length) throw failure('values_required', `Fill in ${[...new Set(missing)].join(', ')}`)
  if (!httpsUrl(url)) throw failure('invalid_input', 'The connector address is not a valid https URL')
  return { url, ...(Object.keys(headers).length ? { headers } : {}) }
}

async function readLimited(response, limit) {
  if (Number(response.headers.get('content-length')) > limit) throw failure('registry_failed', 'The catalog answer is too large')
  const reader = response.body?.getReader()
  if (!reader) return ''
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) {
      await reader.cancel().catch(() => {})
      throw failure('registry_failed', 'The catalog answer is too large')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const LOCALES = new Set(['zh', 'zh-Hant', 'en', 'ja', 'fr'])
const localized = (values, locale) => values?.[LOCALES.has(locale) ? locale : 'en'] ?? values?.en ?? ''

/** A featured connector as the registry would publish it. */
function featuredEntry(featured) {
  const server = {
    name: featured.id, title: localized(featured.names, 'zh'), description: localized(featured.descriptions, 'zh'), websiteUrl: featured.site,
    icons: featured.logo ? [{ src: featured.logo }] : [], remotes: [{ type: 'streamable-http', url: featured.url }],
  }
  return { id: featured.id, server, remote: { url: featured.url, variables: {}, headers: [] }, serverName: featured.name }
}

/** A featured connector's card, in the member's language. */
function featuredItem(featured, locale) {
  return {
    id: featured.id, name: localized(featured.names, locale), description: localized(featured.descriptions, locale),
    logo: httpsUrl(featured.logo), author: featured.author, category: '', downloads: 0, views: 0, verified: false,
    url: httpsUrl(featured.site), source: 'registry', needsValues: false,
  }
}

/** Whether a search names a featured connector, in any language, or its site. */
function featuredMatches(featured, query) {
  if (!query) return true
  const wanted = query.toLowerCase()
  return [...Object.values(featured.names), ...Object.values(featured.descriptions), featured.id, featured.author]
    .some((value) => String(value).toLowerCase().includes(wanted))
}

export class McpRegistry {
  constructor({ fetch: fetchImpl = globalThis.fetch, baseUrl = REGISTRY_API, featured = FEATURED_CONNECTORS } = {}) {
    this.fetch = fetchImpl
    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.featured = featured
  }

  async #json(url, signal) {
    const deadline = AbortSignal.timeout(TIMEOUT_MS)
    let response
    try {
      response = await this.fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Aivory-Desktop' },
        redirect: 'follow',
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      })
    } catch (error) {
      signal?.throwIfAborted()
      throw failure('registry_unreachable', `The connector catalog is unreachable: ${clean(String(error?.message ?? error), 200)}`)
    }
    if (response.status === 404) throw failure('not_found', 'The catalog does not have this connector')
    if (!response.ok) throw failure('registry_failed', `The connector catalog answered ${response.status}`)
    try {
      return plain(JSON.parse(await readLimited(response, MAX_JSON))) ?? {}
    } catch (error) {
      if (error?.code) throw error
      throw failure('registry_failed', 'The connector catalog sent an unreadable answer')
    }
  }

  /**
   * Connectors in the registry's order (or the matches for `search`), from
   * `cursor`; the first page starts with the featured ones. When the registry
   * cannot be reached, the first page still answers with them (`partial`).
   */
  async list({ search, cursor, locale, signal } = {}) {
    const query = clean(search, 100)
    let next = typeof cursor === 'string' ? cursor.slice(0, 400) : ''
    const featured = next ? [] : this.featured.filter((item) => featuredMatches(item, query)).map((item) => featuredItem(item, locale))
    try {
      return await this.#listRegistry(query, next, featured, signal)
    } catch (error) {
      if (!featured.length || signal?.aborted) throw error
      return { kind: 'mcp', source: 'registry', items: featured, total: 0, page: 0, more: false, capped: false, cursor: '', partial: true }
    }
  }

  async #listRegistry(query, cursor, featured, signal) {
    let next = cursor
    const items = [...featured]
    const seen = new Set(featured.map((item) => item.id))
    for (let request = 0; request < PAGE_REQUESTS; request++) {
      const url = new URL(`${this.baseUrl}/servers`)
      url.searchParams.set('limit', String(REQUEST_LIMIT))
      url.searchParams.set('version', 'latest')
      if (query) url.searchParams.set('search', query)
      if (next) url.searchParams.set('cursor', next)
      const data = await this.#json(url.href, signal)
      for (const raw of list(data.servers).slice(0, REQUEST_LIMIT)) {
        const item = registryItem(raw)
        if (item && !seen.has(item.id)) {
          seen.add(item.id)
          items.push(item)
        }
      }
      const after = clean(plain(data.metadata)?.nextCursor, 400)
      next = after && after !== next ? after : ''
      if (!next || items.length - featured.length >= PAGE_MIN) break
    }
    // The registry answers in name order: for a search, the service's own publisher comes first, then verified domains.
    const found = items.slice(featured.length)
    if (query) {
      const wanted = query.toLowerCase()
      const score = (item) => (publisher(item.id).brand.toLowerCase() === wanted ? 2 : 0) + (item.verified ? 1 : 0)
      found.sort((a, b) => score(b) - score(a))
    }
    return { kind: 'mcp', source: 'registry', items: [...featured, ...found], total: 0, page: 0, more: Boolean(next), capped: false, cursor: next }
  }

  /** The latest published version of a connector, with the address this computer would use. */
  async entry(id) {
    if (!validRegistryId(id)) throw failure('invalid_input', 'Unknown connector')
    const featured = this.featured.find((item) => item.id === id)
    if (featured) return featuredEntry(featured)
    const raw = await this.#json(`${this.baseUrl}/servers/${encodeURIComponent(id)}/versions/latest`)
    const entry = registryEntry(raw)
    if (!entry || entry.id !== id) throw failure('registry_no_remote', 'This connector has no address this computer can connect to')
    return entry
  }

  /** What adding a connector would write: a free name, the address and the values it asks for. */
  async draft(id, taken) {
    const entry = await this.entry(id)
    const fields = remoteFields(entry.remote)
    return { item: registryItem(entry.server), name: suggestedName(id, taken, entry.serverName), config: { url: entry.remote.url }, fields }
  }
}
