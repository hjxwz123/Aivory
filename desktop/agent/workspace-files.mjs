// Files for a work-mode session's workspace: directory listing, text/image
// preview, in-place saves and search.
//
// File operations use workspace-relative paths. Both the authored path and
// its symlink-resolved target must stay inside the workspace, and files are
// opened non-blocking without following a final symlink.

import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { git, gitRepository } from './workspace-git.mjs'

const MAX_ENTRIES = 1000
// One host serves all work sessions. Hard links can have different canonical paths.
const saving = new Set()
/** Bounds for previews that render every line (untracked-file diffs). */
export const PREVIEW_LIMITS = Object.freeze({ bytes: 512 * 1024, lines: 10_000 })
/** The editor renders only visible lines, so it opens and saves larger files. */
export const EDITOR_LIMITS = Object.freeze({ bytes: 5 * 1024 * 1024, lines: 200_000 })
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_STATUS = 5000
const MAX_CANDIDATES = 20_000
const MAX_NAME_RESULTS = 100
const MAX_CONTENT_RESULTS = 200
const MAX_CONTENT_FILES = 5000
const MAX_CONTENT_BYTES = 512 * 1024
const CONTENT_BUDGET_MS = 4000
const MAX_LINE_TEXT = 240
const WALK_SKIP = new Set(['.git', 'node_modules', '.hg', '.svn'])
const names = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

export class FileError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

function inside(root, target) {
  const relative = path.relative(root, target)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/** Absolute, symlink-resolved location of a workspace-relative path ("" is the workspace). */
export async function workspacePath(cwd, file) {
  if (typeof file !== 'string' || file.length > 4096 || file.includes('\0') || file.includes('\\') || path.isAbsolute(file) || path.win32.isAbsolute(file)) {
    throw new FileError('invalid_path', 'Invalid workspace path')
  }
  const root = await realpath(cwd)
  const target = path.resolve(root, file)
  if (!inside(root, target)) throw new FileError('outside', 'The file is outside the workspace', 403)
  const canonical = await realpath(target)
  if (!inside(root, canonical)) throw new FileError('outside', 'The file is outside the workspace', 403)
  return canonical
}

async function fileOperation(operation) {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof FileError) throw error
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new FileError('not_found', 'The file or folder no longer exists', 404)
    if (error.code === 'EACCES' || error.code === 'EPERM') throw new FileError('forbidden', 'No permission to read this file or folder', 403)
    throw error
  }
}

export async function listFiles(cwd, dir) {
  return fileOperation(async () => {
    const target = await workspacePath(cwd, dir)
    const entries = []
    let truncated = false
    for await (const entry of await opendir(target)) {
      if (entry.name === '.git') continue
      if (entries.length === MAX_ENTRIES) { truncated = true; break }
      const child = dir ? `${dir}/${entry.name}` : entry.name
      let kind = entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other'
      if (entry.isSymbolicLink()) {
        try {
          const info = await stat(await workspacePath(cwd, child))
          kind = info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'other'
        } catch { /* Broken, unreadable and escaping links stay visible but inert. */ }
      }
      entries.push({ name: entry.name, path: child, kind })
    }
    entries.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || names.compare(a.name, b.name) || a.name.localeCompare(b.name))
    return { path: dir, entries, truncated }
  })
}

/** Only inert raster formats are images; SVG and HTML stay source text. */
export function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) return 'image/gif'
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return undefined
}

async function readAll(file, size, limit) {
  // Read at most limit + 1 even if the file grows after stat.
  const buffer = Buffer.alloc(Math.min(size + 1, limit + 1))
  let length = 0
  while (length < buffer.length) {
    const { bytesRead } = await file.read(buffer, length, buffer.length - length, length)
    if (!bytesRead) break
    length += bytesRead
  }
  return buffer.subarray(0, length)
}

export async function readFile(cwd, file, limits = PREVIEW_LIMITS) {
  return fileOperation(async () => {
    const target = await workspacePath(cwd, file)
    if (!(await stat(target)).isFile()) throw new FileError('not_file', 'This is not a regular file')
    const handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
    try {
      const info = await handle.stat()
      if (!info.isFile()) throw new FileError('not_file', 'This is not a regular file')
      const meta = { path: file, size: info.size }
      const head = Buffer.alloc(16)
      await handle.read(head, 0, head.length, 0)
      const mimeType = imageType(head)
      const limit = mimeType ? MAX_IMAGE_BYTES : limits.bytes
      if (info.size > limit) return { ...meta, kind: 'too-large', limit, unit: 'bytes' }
      const bytes = await readAll(handle, info.size, limit)
      if (bytes.length > info.size) throw new FileError('changing', 'The file is changing; read it again', 409)
      if (mimeType) return { ...meta, kind: 'image', mimeType, data: bytes.toString('base64') }
      if (bytes.some((byte) => byte === 0 || (byte < 32 && ![9, 10, 12, 13, 27].includes(byte)))) return { ...meta, kind: 'unsupported' }
      let lines = 1
      for (let index = 0; index < bytes.length - 1; index++) {
        if (bytes[index] === 10 && ++lines > limits.lines) return { ...meta, kind: 'too-large', limit: limits.lines, unit: 'lines' }
      }
      try {
        return { ...meta, kind: 'text', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), version: digest(bytes) }
      } catch {
        return { ...meta, kind: 'unsupported' }
      }
    } finally {
      await handle.close()
    }
  })
}

/** Binary documents the files panel renders (PDF and Office); the renderer parses them. */
const DOCUMENT_TYPES = new Set(['pdf', 'docx', 'pptx', 'xlsx', 'xlsm'])
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024

/** A PDF or Office file's bytes (base64) for the renderer's previewers. */
export async function readDocument(cwd, file) {
  const extension = typeof file === 'string' ? path.extname(file).slice(1).toLowerCase() : ''
  if (!DOCUMENT_TYPES.has(extension)) throw new FileError('unsupported', 'This file type has no document preview')
  return fileOperation(async () => {
    const target = await workspacePath(cwd, file)
    if (!(await stat(target)).isFile()) throw new FileError('not_file', 'This is not a regular file')
    const handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
    try {
      const info = await handle.stat()
      if (!info.isFile()) throw new FileError('not_file', 'This is not a regular file')
      const meta = { path: file, size: info.size }
      if (info.size > MAX_DOCUMENT_BYTES) return { ...meta, kind: 'too-large', limit: MAX_DOCUMENT_BYTES, unit: 'bytes' }
      const bytes = await readAll(handle, info.size, MAX_DOCUMENT_BYTES)
      if (bytes.length > info.size) throw new FileError('changing', 'The file is changing; read it again', 409)
      return { ...meta, kind: 'document', data: bytes.toString('base64') }
    } finally {
      await handle.close()
    }
  })
}

/**
 * The bytes of a workspace file used as an image-model input (generate_image),
 * refusing anything over `limit` before reading it. The caller checks the type.
 */
export async function readImageInput(cwd, file, limit) {
  return fileOperation(async () => {
    const target = await workspacePath(cwd, file)
    if (!(await stat(target)).isFile()) throw new FileError('not_file', 'This is not a regular file')
    const handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
    try {
      const info = await handle.stat()
      if (!info.isFile()) throw new FileError('not_file', 'This is not a regular file')
      if (info.size > limit) throw new FileError('too_large', 'The file is too large', 413)
      const bytes = await readAll(handle, info.size, limit)
      if (bytes.length > info.size) throw new FileError('changing', 'The file is changing; read it again', 409)
      return bytes
    } finally {
      await handle.close()
    }
  })
}

async function workspaceLinkPath(cwd, href) {
  if (typeof href !== 'string' || href.length > 4096 || href.includes('\0')) {
    throw new FileError('invalid_path', 'Invalid file link')
  }
  const target = href.trim().split(/[?#]/, 1)[0].replace(/:\d+(?::\d+)?$/, '')
  let decoded
  try {
    if (/^file:\//i.test(target)) {
      const url = new URL(target)
      if (url.hostname) throw new Error('A local file URL is required')
      decoded = fileURLToPath(url)
    } else {
      decoded = decodeURIComponent(target)
    }
  } catch {
    throw new FileError('invalid_path', 'Invalid file link')
  }
  if (!decoded || /^[\\/]{2}/.test(decoded) || decoded.includes('\0')) throw new FileError('invalid_path', 'Invalid file link')
  if (!path.isAbsolute(decoded)) {
    if (/^[a-z][\w+.-]*:/i.test(decoded)) throw new FileError('invalid_path', 'Invalid file link')
    return workspacePath(cwd, path.sep === '\\' ? decoded.replaceAll('\\', '/') : decoded)
  }
  const targetPath = path.resolve(decoded)
  const workspace = path.resolve(cwd)
  const base = inside(workspace, targetPath) ? workspace : await realpath(cwd)
  if (!inside(base, targetPath)) throw new FileError('outside', 'The file is outside the workspace', 403)
  return workspacePath(cwd, path.relative(base, targetPath).split(path.sep).join('/'))
}

/** The file's location for the native open or reveal action. */
export async function locateFile(cwd, file, { markdownLink = false } = {}) {
  return fileOperation(async () => {
    const target = markdownLink ? await workspaceLinkPath(cwd, file) : await workspacePath(cwd, file)
    const info = await stat(target)
    if (!info.isFile() && !info.isDirectory()) throw new FileError('not_file', 'This is not a regular file or folder')
    return { path: target, kind: info.isDirectory() ? 'directory' : 'file' }
  })
}

/**
 * Overwrite one existing UTF-8 file in place (mode, owner and hard links kept).
 * Refused when the bytes on disk no longer match the version the edit began from.
 */
export async function writeFile(cwd, file, text, version) {
  if (typeof text !== 'string' || typeof version !== 'string' || !/^[0-9a-f]{64}$/.test(version)) throw new FileError('invalid_input', 'Invalid save request')
  const next = Buffer.from(text, 'utf8')
  if (next.length > EDITOR_LIMITS.bytes) throw new FileError('too_large', 'The file is too large to save', 413)
  let lines = 1
  for (const byte of next) if (byte === 10 && ++lines > EDITOR_LIMITS.lines + 1) throw new FileError('too_large', 'The file has too many lines to save', 413)
  return fileOperation(async () => {
    const target = await workspacePath(cwd, file)
    if (!(await stat(target)).isFile()) throw new FileError('not_file', 'Only existing regular files can be saved')
    const handle = await open(target, constants.O_RDWR | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
    let lock
    try {
      const info = await handle.stat({ bigint: true })
      if (!info.isFile()) throw new FileError('not_file', 'Only existing regular files can be saved')
      const id = info.ino ? `${info.dev}:${info.ino}` : target
      if (saving.has(id)) throw new FileError('conflict', 'Another save is in progress', 409)
      saving.add(id)
      lock = id
      if (info.size > EDITOR_LIMITS.bytes) throw new FileError('conflict', 'The file changed on disk; reload it before saving', 409)
      const current = await readAll(handle, Number(info.size), EDITOR_LIMITS.bytes)
      if (current.length > info.size || digest(current) !== version) throw new FileError('conflict', 'The file changed on disk; reload it before saving', 409)
      let written = 0
      while (written < next.length) written += (await handle.write(next, written, next.length - written, written)).bytesWritten
      if (next.length < info.size) await handle.truncate(next.length)
      await handle.sync()
      return { path: file, size: next.length, version: digest(next) }
    } finally {
      if (lock !== undefined) saving.delete(lock)
      await handle.close()
    }
  })
}

// ---- Git decorations and search ------------------------------------------------------

const scoped = (scope, file) => (file.startsWith(scope) ? file.slice(scope.length) || undefined : undefined)

function stateOf(x, y) {
  if (x === 'D' || y === 'D') return x === 'A' ? 'added' : 'deleted'
  if (x === 'A' && (y === '.' || y === 'M')) return 'added'
  return 'modified'
}

/** Changed, untracked and ignored paths for the tree. Directory paths end with "/". */
export async function fileStatus(cwd, env) {
  let repository
  try { repository = await gitRepository(cwd, env) } catch { return { kind: 'unavailable', entries: [], truncated: false } }
  if (repository.kind !== 'repository') return { kind: repository.kind, entries: [], truncated: false }
  let output
  try {
    output = await git(repository.cwd, ['status', '--porcelain=v2', '-z', '--untracked-files=normal', '--ignored=matching', '--', '.'], { limit: 8 * 1024 * 1024, env })
  } catch {
    return { kind: 'unavailable', entries: [], truncated: false }
  }
  const status = { kind: 'repository', entries: [], truncated: false }
  const records = output.split('\0')
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    const type = record[0]
    if (!['1', '2', 'u', '?', '!'].includes(type ?? '')) continue
    const fields = type === '?' || type === '!' ? 1 : type === '1' ? 8 : type === '2' ? 9 : 10
    let start = 0
    for (let part = 0; part < fields; part++) start = record.indexOf(' ', start) + 1
    if (type === '2') index++
    const file = scoped(repository.scope, record.slice(start))
    if (!file) continue
    if (status.entries.length === MAX_STATUS) { status.truncated = true; break }
    const xy = record.slice(2, 4)
    const state = type === '?' ? 'untracked' : type === '!' ? 'ignored' : type === 'u' ? 'conflict' : stateOf(xy[0], xy[1])
    status.entries.push({ path: file, state })
  }
  return status
}

/** Git's tracked plus unignored untracked files, or a bounded walk outside a repository. */
async function candidates(cwd, env) {
  const root = await realpath(cwd)
  let repository
  try { repository = await gitRepository(root, env) } catch { repository = undefined }
  if (repository?.kind === 'repository') {
    try {
      const output = await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate', '--', '.'], { limit: 32 * 1024 * 1024, env })
      const paths = output.split('\0').filter(Boolean)
      return { root, paths: paths.slice(0, MAX_CANDIDATES), truncated: paths.length > MAX_CANDIDATES }
    } catch { /* fall back to a walk */ }
  }
  const paths = []
  const queue = ['']
  while (queue.length) {
    const dir = queue.shift()
    let entries
    try { entries = await opendir(path.join(root, dir)) } catch { continue }
    for await (const entry of entries) {
      const child = dir ? `${dir}/${entry.name}` : entry.name
      // Symbolic links are never followed, so the walk cannot leave the workspace.
      if (entry.isDirectory()) { if (!WALK_SKIP.has(entry.name)) queue.push(child) } else if (entry.isFile()) {
        if (paths.length === MAX_CANDIDATES) return { root, paths, truncated: true }
        paths.push(child)
      }
    }
  }
  return { root, paths, truncated: false }
}

/** Lower is better; undefined when the query letters do not appear in order. */
function nameScore(file, query) {
  const lower = file.toLowerCase()
  const name = lower.slice(lower.lastIndexOf('/') + 1)
  if (name === query) return 0
  if (name.startsWith(query)) return 1
  if (name.includes(query)) return 2
  if (lower.includes(query)) return 3
  let at = 0
  for (const char of query) {
    at = lower.indexOf(char, at) + 1
    if (!at) return undefined
  }
  return 4
}

/** `name` ranks matching paths; `content` finds case-insensitive literal text. */
export async function searchFiles(cwd, query, mode, env) {
  if (typeof query !== 'string' || !query.trim() || query.length > 200 || query.includes('\0')) throw new FileError('invalid_input', 'Invalid search')
  if (mode !== 'name' && mode !== 'content') throw new FileError('invalid_input', 'Invalid search mode')
  const needle = query.trim().toLowerCase()
  const { root, paths, truncated } = await candidates(cwd, env)
  if (mode === 'name') {
    const ranked = paths.flatMap((file) => {
      const score = nameScore(file, needle)
      return score === undefined ? [] : [{ path: file, score }]
    }).sort((a, b) => a.score - b.score || a.path.length - b.path.length || a.path.localeCompare(b.path))
    return { kind: 'name', results: ranked.slice(0, MAX_NAME_RESULTS).map(({ path: file }) => ({ path: file })), truncated: truncated || ranked.length > MAX_NAME_RESULTS }
  }
  const results = []
  const deadline = Date.now() + CONTENT_BUDGET_MS
  let scanned = 0
  let stopped = truncated
  for (const file of paths) {
    if (results.length >= MAX_CONTENT_RESULTS || scanned >= MAX_CONTENT_FILES || Date.now() > deadline) { stopped = true; break }
    const target = path.join(root, file)
    try {
      const info = await lstat(target)
      if (!info.isFile() || info.size === 0 || info.size > MAX_CONTENT_BYTES) continue
      scanned++
      const handle = await open(target, 'r')
      let bytes
      try { bytes = await handle.readFile() } finally { await handle.close() }
      if (bytes.includes(0)) continue
      const lines = bytes.toString('utf8').split('\n')
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index]
        const at = line.toLowerCase().indexOf(needle)
        if (at < 0) continue
        const from = Math.max(0, at - 60)
        results.push({ path: file, line: index + 1, text: (from ? '…' : '') + line.slice(from, from + MAX_LINE_TEXT).replace(/\r$/, '') })
        if (results.length >= MAX_CONTENT_RESULTS) break
      }
    } catch { /* Files that vanish or cannot be read are skipped. */ }
  }
  return { kind: 'content', results, truncated: stopped }
}
