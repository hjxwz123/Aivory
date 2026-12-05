import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import yauzl from 'yauzl'

const MAX_ARCHIVE = 10 * 1024 * 1024
const MAX_BYTES = 16 * 1024 * 1024
const MAX_FILE = 8 * 1024 * 1024
const MAX_DOCUMENT = 256 * 1024
const MAX_FILES = 200
const MAX_SKILLS = 100
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const RESERVED = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i
const MARKER = '.aivory-skill.json'
const DOCUMENT = 'SKILL.md'

const failure = (code, message) => Object.assign(new Error(message), { code })
const invalid = (message) => failure('invalid_skill', message)
const safeName = (name) => typeof name === 'string' && name.length <= 64 && NAME.test(name) && !RESERVED.test(name)
const nameKey = (value) => value.normalize('NFC').toLowerCase()

function safePath(value) {
  if (typeof value !== 'string' || !value || value.length > 500 || /[<>:"\\|?*\u0000-\u001f]/.test(value)) {
    throw invalid('Invalid path inside the skill')
  }
  const parts = value.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..' || /[. ]$/.test(part) || RESERVED.test(part) || nameKey(part) === MARKER)) {
    throw invalid('Invalid path inside the skill')
  }
  return value
}

function decode(value, limit) {
  if (typeof value !== 'string' || value.length > Math.ceil(limit / 3) * 4) throw invalid('Invalid file size')
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length > limit || bytes.toString('base64') !== value) throw invalid('Invalid file data')
  return bytes
}

/** Check both explicit files and implicit parent directories before writing. */
function checkPaths(files) {
  const seen = new Map()
  for (const file of files) {
    const parts = file.path.split('/')
    for (let count = 1; count <= parts.length; count++) {
      const relative = parts.slice(0, count).join('/')
      const key = nameKey(relative)
      const directory = count < parts.length || file.directory === true
      const previous = seen.get(key)
      if (previous && (previous.relative !== relative || !previous.directory || !directory)) throw invalid('Conflicting paths inside the skill')
      seen.set(key, { relative, directory })
    }
  }
}

async function archiveFiles(data) {
  const archive = await yauzl.fromBufferPromise(decode(data, MAX_ARCHIVE), { strictFileNames: true })
  try {
    if (archive.entryCount > MAX_FILES * 2) throw invalid('Too many ZIP entries')
    const entries = []
    const paths = new Set()
    let size = 0
    for await (const entry of archive.eachEntry()) {
      const directory = entry.fileName.endsWith('/')
      const relative = safePath(directory ? entry.fileName.slice(0, -1) : entry.fileName)
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000
      if (mode && mode !== (directory ? 0o040000 : 0o100000)) throw invalid('ZIP contains a link or special file')
      if (paths.has(nameKey(relative))) throw invalid('Duplicate path inside the ZIP')
      paths.add(nameKey(relative))
      if (relative.startsWith('__MACOSX/') || path.posix.basename(relative) === '.DS_Store') continue
      entries.push({ path: relative, directory, entry })
      size += entry.uncompressedSize
      if (size > MAX_BYTES || entry.uncompressedSize > MAX_FILE) throw invalid('The ZIP is too large after extraction')
    }
    checkPaths(entries)
    const files = entries.filter((file) => !file.directory)
    const documents = files.filter((file) => path.posix.basename(file.path) === DOCUMENT)
    if (files.length > MAX_FILES || documents.length !== 1) throw invalid('The ZIP must contain one SKILL.md')
    const document = documents[0]
    const folder = path.posix.dirname(document.path)
    const prefix = folder === '.' ? '' : `${folder}/`
    if (files.some((file) => !file.path.startsWith(prefix)) || document.entry.uncompressedSize > MAX_DOCUMENT) throw invalid('The ZIP files must be inside the skill folder')

    const result = []
    for (const file of files) {
      const chunks = []
      for await (const chunk of await archive.openReadStreamPromise(file.entry)) chunks.push(chunk)
      result.push({
        path: file.path.slice(prefix.length), data: Buffer.concat(chunks),
        executable: Boolean((file.entry.externalFileAttributes >>> 16) & 0o100),
      })
    }
    return result
  } finally {
    archive.close()
  }
}

function parseDocument(raw, parseFrontmatter) {
  let frontmatter
  let content
  try {
    ({ frontmatter, body: content } = parseFrontmatter(new TextDecoder('utf-8', { fatal: true }).decode(raw)))
  } catch { throw invalid('SKILL.md must be UTF-8 Markdown with YAML frontmatter') }
  const { name, description } = frontmatter ?? {}
  if (!safeName(name) || typeof description !== 'string' || !description.trim() || description.length > 1024 || !content?.trim()) {
    throw invalid('SKILL.md needs a valid name, description and instructions')
  }
  return { name, description }
}

function accountSkill(skill, files) {
  const { id, name, description, instructions } = skill ?? {}
  if (typeof id !== 'string' || !id || id.length > 128 || typeof name !== 'string' || !name.trim() || name.length > 200 ||
    typeof instructions !== 'string' || !instructions.trim() || Buffer.byteLength(instructions) > MAX_DOCUMENT - 2048 ||
    !Array.isArray(files) || files.length > MAX_FILES) throw invalid('Invalid account skill')
  const slug = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '')
  const skillName = safeName(slug) ? slug : `skill-${createHash('sha256').update(id).digest('hex').slice(0, 8)}`
  const title = name.replace(/\s+/g, ' ').trim()
  const detail = (typeof description === 'string' && description.trim() ? description : title).replace(/\s+/g, ' ').trim().slice(0, 1024)
  const document = `---\nname: ${skillName}\ndescription: ${JSON.stringify(detail)}\n---\n\n${instructions}\n`
  const assets = [{ path: DOCUMENT, data: Buffer.from(document) }]
  let total = assets[0].data.length
  for (const file of files) {
    const data = decode(file?.data, Math.min(MAX_FILE, MAX_BYTES - total))
    total += data.length
    assets.push({ path: safePath(file?.path), data })
  }
  return { origin: { accountId: id, title }, files: assets }
}

/** Work-mode skill folders. Optional metadata stores local preferences and account provenance. */
export class WorkSkills {
  #entries = new Map()
  #fingerprint = '[]'

  constructor({ agentDir, parseFrontmatter }) {
    this.dir = path.join(agentDir, 'work-skills')
    this.parseFrontmatter = parseFrontmatter
  }

  async load() {
    await mkdir(this.dir, { mode: 0o700, recursive: true })
    const folders = await readdir(this.dir, { withFileTypes: true })
    const entries = new Map()
    const fingerprint = []
    for (const folder of folders.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!folder.isDirectory() || !safeName(folder.name)) continue
      const dir = path.join(this.dir, folder.name)
      try {
        const file = path.join(dir, DOCUMENT)
        const info = await lstat(file)
        if (!info.isFile() || info.size > MAX_DOCUMENT) continue
        const raw = await readFile(file)
        if (raw.length > MAX_DOCUMENT) continue
        const { name, description } = parseDocument(raw, this.parseFrontmatter)
        if (name !== folder.name) continue
        const marker = await readFile(path.join(dir, MARKER), 'utf8').then(JSON.parse).catch(() => null)
        const prefs = marker?.name === name ? marker : null
        const accountId = typeof prefs?.accountId === 'string' ? prefs.accountId : undefined
        const title = accountId && typeof prefs.title === 'string' && prefs.title.trim() ? prefs.title : name
        const entry = { name, title, description, source: accountId ? 'account' : 'local', accountId, enabled: prefs?.enabled !== false }
        entries.set(name, entry)
        fingerprint.push([entry, createHash('sha256').update(raw).digest('hex')])
      } catch { /* Ignore missing or invalid skill documents. */ }
    }
    const key = JSON.stringify(fingerprint)
    const changed = this.#fingerprint !== key
    this.#fingerprint = key
    this.#entries = entries
    return changed
  }

  get enabledPaths() {
    return this.view().filter(({ enabled }) => enabled).map(({ name }) => path.join(this.dir, name, DOCUMENT))
  }

  view() {
    return [...this.#entries.values()].sort((a, b) => a.title.localeCompare(b.title))
  }

  async install(input) {
    let files
    let origin
    if (input.source === 'zip') {
      try { files = await archiveFiles(input.data) }
      catch (error) { throw invalid(error?.message || 'Invalid ZIP archive') }
    } else if (input.source === 'text' && typeof input.document === 'string' && Buffer.byteLength(input.document) <= MAX_DOCUMENT) {
      files = [{ path: DOCUMENT, data: Buffer.from(input.document) }]
    } else if (input.source === 'account') {
      ({ origin, files } = accountSkill(input.skill, input.files))
    } else {
      throw invalid('Expected a ZIP archive or SKILL.md')
    }
    if (files.reduce((sum, file) => sum + file.data.length, 0) > MAX_BYTES) throw invalid('The skill is too large')
    checkPaths(files)
    const raw = files.find((file) => file.path === DOCUMENT)?.data
    const { name } = parseDocument(raw, this.parseFrontmatter)
    await this.load()
    if (this.#entries.has(name) || (origin && this.view().some((entry) => entry.accountId === origin.accountId))) {
      throw failure('skill_exists', 'This skill is already installed')
    }
    if (this.#entries.size >= MAX_SKILLS) throw invalid('Too many installed skills')
    const temporary = await mkdtemp(path.join(this.dir, '.install-'))
    try {
      for (const file of files) {
        const target = path.join(temporary, file.path)
        await mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
        await writeFile(target, file.data, { flag: 'wx', mode: file.executable ? 0o700 : 0o600 })
      }
      if (origin) await writeFile(path.join(temporary, MARKER), JSON.stringify({ name, ...origin }), { mode: 0o600 })
      const target = path.join(this.dir, name)
      if (await lstat(target).catch((error) => { if (error.code !== 'ENOENT') throw error })) {
        throw failure('skill_exists', 'This skill directory already exists')
      }
      await rename(temporary, target)
      await this.load()
    } finally { await rm(temporary, { recursive: true, force: true }).catch(() => {}) }
  }

  async setEnabled(name, enabled) {
    await this.load()
    const entry = this.#entries.get(name)
    if (!entry) throw failure('not_found', 'Unknown skill')
    if (typeof enabled !== 'boolean') throw invalid('Expected a skill state')
    const next = { ...entry, enabled }
    const file = path.join(this.dir, name, MARKER)
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx' })
      await rename(temporary, file)
      await this.load()
    } finally { await rm(temporary, { force: true }).catch(() => {}) }
  }

  async remove(name) {
    await this.load()
    if (!this.#entries.has(name)) throw failure('not_found', 'Unknown skill')
    const temporary = path.join(this.dir, `.remove-${randomUUID()}`)
    await rename(path.join(this.dir, name), temporary)
    await rm(temporary, { recursive: true, force: true }).catch(() => {})
    await this.load()
  }
}
