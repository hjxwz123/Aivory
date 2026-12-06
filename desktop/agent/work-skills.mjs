import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import yauzl from 'yauzl'
import { clean, normalizeCatalog } from './work-market.mjs'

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
const DISPLAY_LANGUAGES = ['en', 'zh', 'zh-Hant', 'ja', 'fr']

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

async function archiveFiles(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_ARCHIVE) throw invalid('Invalid ZIP archive')
  const archive = await yauzl.fromBufferPromise(bytes, { strictFileNames: true })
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

/** A skill name from a catalog id, for a SKILL.md whose own name Pi would not load. */
function catalogName(id) {
  const slug = id.split('/').pop().normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '')
  return safeName(slug) ? slug : `skill-${createHash('sha256').update(id).digest('hex').slice(0, 8)}`
}

/** SKILL.md with its frontmatter `name` replaced. */
function renameDocument(raw, name) {
  const text = raw.toString('utf8')
  const match = /^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/.exec(text)
  if (!match) return raw
  const lines = match[2].split(/\r?\n/)
  const index = lines.findIndex((line) => /^name\s*:/.test(line))
  if (index >= 0) {
    // Drop a folded or block value's continuation lines with the old name.
    let end = index + 1
    while (end < lines.length && /^\s+\S/.test(lines[end])) end++
    lines.splice(index, end - index, `name: ${name}`)
  } else lines.unshift(`name: ${name}`)
  return Buffer.from(`${match[1]}${lines.join('\n')}${match[3]}${text.slice(match[0].length)}`)
}

/**
 * Work-mode skill folders. The optional marker keeps display metadata,
 * the on/off switch, and the origin of a ModelScope install.
 */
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
        const catalog = normalizeCatalog(prefs?.catalog)
        const logo = prefs?.logo
        const descriptions = DISPLAY_LANGUAGES.map((locale) => [locale, clean(prefs?.descriptions?.[locale], 500)])
          .filter(([, text]) => text)
        const entry = {
          name, title: catalog?.title ?? name, description, enabled: prefs?.enabled !== false,
          ...(catalog ? { catalog } : {}),
          ...(typeof logo === 'string' && logo.length <= 16_384 && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(logo) ? { logo } : {}),
          ...(descriptions.length ? { descriptions: Object.fromEntries(descriptions) } : {}),
        }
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

  /**
   * Installs a skill from a ZIP the member chose (`zip`, base64), a pasted
   * SKILL.md (`text`) or a ModelScope download (`archive`, with its `catalog`
   * origin). A downloaded skill whose name Pi would not load is renamed after
   * its catalog id.
   */
  async install(input) {
    let files
    const catalog = input.source === 'archive' ? normalizeCatalog(input.catalog) : null
    if (input.source === 'zip' || (input.source === 'archive' && catalog)) {
      try { files = await archiveFiles(input.source === 'zip' ? decode(input.data, MAX_ARCHIVE) : input.archive) }
      catch (error) { throw invalid(error?.message || 'Invalid ZIP archive') }
    } else if (input.source === 'text' && typeof input.document === 'string' && Buffer.byteLength(input.document) <= MAX_DOCUMENT) {
      files = [{ path: DOCUMENT, data: Buffer.from(input.document) }]
    } else {
      throw invalid('Expected a ZIP archive or SKILL.md')
    }
    if (files.reduce((sum, file) => sum + file.data.length, 0) > MAX_BYTES) throw invalid('The skill is too large')
    checkPaths(files)
    const document = files.find((file) => file.path === DOCUMENT)
    if (catalog && document) {
      let declared
      try { declared = this.parseFrontmatter(document.data.toString('utf8')).frontmatter?.name } catch { /* parseDocument reports it */ }
      if (!safeName(declared)) document.data = renameDocument(document.data, catalogName(catalog.id))
    }
    const { name } = parseDocument(document?.data, this.parseFrontmatter)
    await this.load()
    if (this.#entries.has(name) || (catalog && this.view().some((entry) => entry.catalog?.id === catalog.id))) {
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
      if (catalog) await writeFile(path.join(temporary, MARKER), JSON.stringify({ name, catalog }), { mode: 0o600 })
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
    const { catalog, logo, descriptions } = entry
    const next = { name, enabled, catalog, logo, descriptions }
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
