import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { builtinDefinitions, GENERATE_IMAGE_TOOL, PUBLISH_ARTIFACT_TOOL } from './work-builtins.mjs'

/**
 * The MCP tools and skills work mode shares with chat mode. The renderer
 * fetches the member's catalog from the server and syncs it here; credentials
 * never reach this process. An MCP call is relayed back to the renderer, which
 * runs it through the server, so the server re-checks access on every call.
 */

const MAX_SERVERS = 40
const MAX_TOOLS = 300
const MAX_SCHEMA = 64_000
const MAX_SKILLS = 100
const MAX_INSTRUCTIONS = 200_000
const MAX_SKILL_FILES = 200
const MAX_SKILL_BYTES = 8 * 1024 * 1024
const MAX_OUTPUT = 100_000
const CALL_TIMEOUT_MS = 200_000
const SKILL_MARKER = '.aivory-skill.json'

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const hash = (value) => createHash('sha256').update(value).digest('hex')

function slug(value, max) {
  return value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '')
}

/** Pi lets `mcp__…` tools past its allowlist; the hash keeps names unique and stable. */
export function proxyToolName(serverToolName, title) {
  const base = (title || 'tool').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'tool'
  return `mcp__${base}_${hash(serverToolName).slice(0, 8)}`
}

function normalizeSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return null
  if (JSON.stringify(schema).length > MAX_SCHEMA) return null
  return { ...schema, type: 'object', properties: schema.properties && typeof schema.properties === 'object' ? schema.properties : {} }
}

export function normalizeCatalog(input) {
  const servers = []
  let tools = 0
  for (const server of (Array.isArray(input?.servers) ? input.servers : []).slice(0, MAX_SERVERS)) {
    const id = text(server?.id, 128)
    if (!id) continue
    const entry = {
      id, kind: server.kind === 'usermcp' ? 'usermcp' : 'mcp', name: text(server.name, 200) || id,
      icon: text(server.icon, 100), description: text(server.description, 2_000), connectorId: text(server.connectorId, 128), tools: [],
    }
    for (const tool of Array.isArray(server.tools) ? server.tools : []) {
      if (tools >= MAX_TOOLS) break
      const name = text(tool?.name, 128)
      const inputSchema = normalizeSchema(tool?.inputSchema)
      if (!/^[A-Za-z0-9_-]+$/.test(name) || !inputSchema) continue
      entry.tools.push({ name, title: text(tool.title, 128) || name, description: text(tool.description, 4_000), inputSchema })
      tools++
    }
    if (entry.tools.length) servers.push(entry)
  }
  const skills = []
  for (const skill of (Array.isArray(input?.skills) ? input.skills : []).slice(0, MAX_SKILLS)) {
    const id = text(skill?.id, 128)
    const name = text(skill?.name, 200)
    const instructions = typeof skill?.instructions === 'string' ? skill.instructions.slice(0, MAX_INSTRUCTIONS) : ''
    if (!id || !name || !instructions.trim()) continue
    skills.push({
      id, name, description: text(skill.description, 900), instructions,
      files: Number.isInteger(skill.files) && skill.files > 0 ? Math.min(skill.files, MAX_SKILL_FILES) : 0,
      version: Number.isFinite(skill.version) ? skill.version : 0,
    })
  }
  // Server-backed tools the member may use (see work-builtins.mjs).
  // Memory is local (work-memory.cjs), so it stays on unless switched off.
  const features = {
    artifacts: input?.features?.artifacts === true,
    imageGeneration: input?.features?.imageGeneration === true,
    // The server takes input images for generate_image (references, edits).
    imageInputs: input?.features?.imageInputs === true,
    memory: input?.features?.memory !== false,
    subagent: input?.features?.subagent !== false,
    todo: input?.features?.todo !== false,
    // Scripts that call tools (Pi's codemode); on unless switched off.
    codemode: input?.features?.codemode !== false,
    // Safety features, on unless the user turned them off.
    guard: input?.features?.guard !== false,
    checkpoints: input?.features?.checkpoints !== false,
  }
  return { servers, skills, features }
}

/** A file path inside a skill folder, or null when it would escape it. */
export function skillFilePath(value) {
  if (typeof value !== 'string' || !value || value.length > 500 || value.includes('\0') || value.includes('\\')) return null
  const normalized = path.posix.normalize(value)
  if (normalized.startsWith('/') || normalized === '.' || normalized.split('/').some((part) => part === '..' || part === '')) return null
  if (normalized === 'SKILL.md' || normalized === SKILL_MARKER) return null
  return normalized
}

function skillDocument(skill, name) {
  const description = (skill.description ? `${skill.name}: ${skill.description}` : skill.name).replace(/\s+/g, ' ').slice(0, 1_000)
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n# ${skill.name.replace(/\s+/g, ' ')}\n\n${skill.instructions.trim()}\n`
}

async function writeAtomic(file, data) {
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, data)
  await rename(temporary, file)
}

const DEFAULT_FEATURES = Object.freeze({ memory: true, subagent: true, todo: true, codemode: true, guard: true, checkpoints: true })

export class WorkTools {
  #catalog = { servers: [], skills: [], features: DEFAULT_FEATURES }
  #pending = new Map()

  constructor({ dir, emit, timeoutMs = CALL_TIMEOUT_MS }) {
    this.dir = dir
    this.skillsDir = path.join(dir, 'skills')
    this.emit = emit
    this.timeoutMs = timeoutMs
  }

  async load() {
    try {
      this.#catalog = normalizeCatalog(JSON.parse(await readFile(path.join(this.dir, 'catalog.json'), 'utf8')))
    } catch {
      this.#catalog = { servers: [], skills: [], features: DEFAULT_FEATURES }
    }
  }

  /** Built-in features the user left on (see normalizeCatalog). */
  get features() {
    return this.#catalog.features
  }

  get summary() {
    return {
      servers: this.#catalog.servers.map(({ id, name, icon, connectorId, tools }) => ({ id, name, icon, connectorId, tools: tools.length })),
      skills: this.#catalog.skills.map(({ id, name, description }) => ({ id, name, description })),
    }
  }

  /**
   * Tool definitions for Pi: one proxy per MCP function, plus the server-backed
   * tools (Artifacts, image generation) for the task in `cwd`.
   */
  definitions(cwd = '') {
    const result = cwd
      ? builtinDefinitions({ features: this.#catalog.features, cwd: () => cwd, relay: (name, payload, signal, timeoutMs) => this.relay(name, payload, signal, timeoutMs) })
      : []
    for (const server of this.#catalog.servers) {
      for (const tool of server.tools) {
        const name = proxyToolName(tool.name, tool.title)
        const label = `${server.name} · ${tool.title}`
        result.push({
          name,
          label,
          description: `[${server.name}] ${tool.description || tool.title}`.slice(0, 4_000),
          parameters: tool.inputSchema,
          executionMode: 'sequential',
          execute: (_toolCallId, params, signal) => this.call(tool.name, params, signal),
        })
      }
    }
    return result
  }

  /** Tool name → what the approval card shows. */
  labels() {
    const labels = new Map(this.definitions().map(({ name, label }) => [name, label]))
    if (this.#catalog.features?.artifacts) labels.set(PUBLISH_ARTIFACT_TOOL, 'Publish Artifact')
    if (this.#catalog.features?.imageGeneration) labels.set(GENERATE_IMAGE_TOOL, 'Generate image')
    return labels
  }

  async sync(input) {
    const catalog = normalizeCatalog(input)
    await mkdir(this.skillsDir, { recursive: true })
    const needFiles = []
    const used = new Set()
    for (const skill of catalog.skills) {
      let name = slug(skill.name, 48) || `skill-${hash(skill.id).slice(0, 8)}`
      if (used.has(name)) name = `${name.slice(0, 39)}-${hash(skill.id).slice(0, 8)}`
      used.add(name)
      skill.dirName = name
      const dir = path.join(this.skillsDir, name)
      let marker = null
      try { marker = JSON.parse(await readFile(path.join(dir, SKILL_MARKER), 'utf8')) } catch { /* new skill */ }
      if (marker?.id !== skill.id) await rm(dir, { recursive: true, force: true })
      await mkdir(dir, { recursive: true })
      await writeAtomic(path.join(dir, 'SKILL.md'), skillDocument(skill, name))
      const filesVersion = marker?.id === skill.id ? marker.filesVersion : null
      await writeAtomic(path.join(dir, SKILL_MARKER), JSON.stringify({ id: skill.id, version: skill.version, filesVersion }))
      if (skill.files && filesVersion !== skill.version) needFiles.push(skill.id)
    }
    for (const entry of await readdir(this.skillsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && !used.has(entry.name)) await rm(path.join(this.skillsDir, entry.name), { recursive: true, force: true })
    }
    this.#catalog = catalog
    await writeAtomic(path.join(this.dir, 'catalog.json'), JSON.stringify(catalog))
    return { needFiles }
  }

  async putSkillFiles({ id, files }) {
    const skill = this.#catalog.skills.find((item) => item.id === id)
    if (!skill?.dirName || !Array.isArray(files) || files.length > MAX_SKILL_FILES) return false
    const dir = path.join(this.skillsDir, skill.dirName)
    let total = 0
    const decoded = []
    for (const file of files) {
      const relative = skillFilePath(file?.path)
      if (!relative || typeof file.data !== 'string') continue
      const data = Buffer.from(file.data, 'base64')
      total += data.length
      if (total > MAX_SKILL_BYTES) return false
      decoded.push([relative, data])
    }
    for (const [relative, data] of decoded) {
      const target = path.join(dir, ...relative.split('/'))
      await mkdir(path.dirname(target), { recursive: true })
      await writeAtomic(target, data)
    }
    await writeAtomic(path.join(dir, SKILL_MARKER), JSON.stringify({ id, version: skill.version, filesVersion: skill.version }))
    return true
  }

  /** Relays one MCP call to the renderer and waits for its text answer. */
  async call(name, params, signal) {
    const answer = await this.relay(name, params ?? {}, signal)
    const value = typeof answer.output === 'string' ? answer.output : ''
    const output = value.length > MAX_OUTPUT ? `${value.slice(0, MAX_OUTPUT)}\n…[output truncated]` : value || '(no output)'
    return { content: [{ type: 'text', text: output }], details: { tool: name } }
  }

  /**
   * Sends one request to the renderer and resolves with its answer
   * ({ ok, output, result }); a failed answer rejects with its error.
   */
  relay(name, payload, signal, timeoutMs = this.timeoutMs) {
    if (signal?.aborted) return Promise.reject(new Error('The tool call was cancelled.'))
    const requestId = randomUUID()
    return new Promise((resolve, reject) => {
      const finish = (error, answer) => {
        if (!this.#pending.delete(requestId)) return
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else resolve(answer)
      }
      const onAbort = () => finish(new Error('The tool call was cancelled.'))
      const timer = setTimeout(() => finish(new Error('The connector did not answer in time.')), timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.#pending.set(requestId, finish)
      this.emit('tool.call', { requestId, name, arguments: payload ?? {} })
    })
  }

  respond({ requestId, ok, output, error, result }) {
    const finish = this.#pending.get(requestId)
    if (!finish) return false
    if (ok === true) {
      finish(null, { ok: true, output: typeof output === 'string' ? output : '', result: result && typeof result === 'object' ? result : null })
    } else {
      finish(new Error(text(error, 4_000) || 'The connector call failed.'))
    }
    return true
  }
}
