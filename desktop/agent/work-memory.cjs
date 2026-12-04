'use strict'

// Work-mode memory: plain Markdown files on this computer, the same files
// other coding agents read (Pi, Codex, DeepSeek Harness, Claude Code).
//
// - Global memory: <Aivory home>/AGENTS.md (~/.aivory/AGENTS.md), loaded into
//   every task.
// - Project memory: the task folder's AGENTS.md, or the CLAUDE.md /
//   AGENTS.override.md it already has (agents load the first one present, so
//   that is the file to keep).
//
// Nothing here is sent to the Aivory server; chat mode's memories are separate.
// Used by the agent host (the memory tool, prompt context) and by the main
// process (the settings page).

const path = require('node:path')
const os = require('node:os')
const fsp = require('node:fs/promises')
const { createHash, randomUUID } = require('node:crypto')

const MEMORY_TOOL = 'memory'
const MEMORY_FILE = 'AGENTS.md'
// The order Pi reads a folder's instructions in (resource-loader.js).
const CONTEXT_FILES = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']
/** Memory the agent or the settings page may grow a file to. */
const MAX_MEMORY_BYTES = 32 * 1024
/** Larger files are not read (a user's own AGENTS.md can be big, but not this big). */
const MAX_READ_BYTES = 1024 * 1024
const MAX_ENTRY = 1_000
const SECTION = '## Memory'
const SECTION_LINE = /^##\s+memory\s*$/i
const HEADING = /^#{1,2}\s/
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|rk|pk)-(?:[a-z]+-)?[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
]

class MemoryError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const memoryVersion = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16)

function inside(root, target) {
  const relative = path.relative(root, target)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/** ~/.aivory/AGENTS.md shown as such; other homes as absolute paths. */
function displayPath(file) {
  const home = os.homedir()
  return home && inside(home, file) ? `~${path.sep}${path.relative(home, file)}` : file
}

function globalMemoryFile(home) {
  return path.join(home, MEMORY_FILE)
}

async function regularFile(file) {
  try {
    return (await fsp.stat(file)).isFile()
  } catch {
    return false
  }
}

/** The file a task folder's agents read, or where a new one goes. */
async function projectMemoryFile(cwd) {
  for (const name of CONTEXT_FILES) {
    const file = path.join(cwd, name)
    if (await regularFile(file)) return file
  }
  return path.join(cwd, MEMORY_FILE)
}

async function readMemory(file) {
  let text = ''
  let exists = false
  try {
    const info = await fsp.stat(file)
    if (!info.isFile()) throw new MemoryError('invalid_memory', `${path.basename(file)} is not a file`)
    if (info.size > MAX_READ_BYTES) throw new MemoryError('memory_too_large', `${path.basename(file)} is too large to read`)
    text = (await fsp.readFile(file, 'utf8')).replace(/^﻿/, '')
    exists = true
  } catch (error) {
    if (error instanceof MemoryError) throw error
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error
  }
  return { path: file, text, exists, version: memoryVersion(text), size: Buffer.byteLength(text) }
}

/**
 * Where a write lands: through a link to its target, but never out of `root`
 * (a cloned project cannot point its AGENTS.md at a file elsewhere).
 */
async function writeTarget(file, root) {
  let target
  let mode = null
  try {
    target = await fsp.realpath(file)
    const info = await fsp.stat(target)
    if (!info.isFile()) throw new MemoryError('invalid_memory', `${path.basename(file)} is not a file`)
    mode = info.mode & 0o777
  } catch (error) {
    if (error instanceof MemoryError) throw error
    if (error?.code !== 'ENOENT') throw error
    let link = false
    try { link = (await fsp.lstat(file)).isSymbolicLink() } catch { /* nothing there yet */ }
    if (link) throw new MemoryError('invalid_memory', `${path.basename(file)} is a broken link`)
    target = path.join(await fsp.realpath(path.dirname(file)), path.basename(file))
  }
  if (root && !inside(await fsp.realpath(root), target)) {
    throw new MemoryError('memory_outside', `${path.basename(file)} links outside the task folder`)
  }
  return { target, mode }
}

const locks = new Map()

/** Runs edits of one file one after another (two tasks can share a folder). */
function withLock(key, run) {
  const previous = locks.get(key) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(run)
  const settled = next.catch(() => {})
  locks.set(key, settled)
  settled.then(() => { if (locks.get(key) === settled) locks.delete(key) })
  return next
}

async function writeAtomic(target, text, mode) {
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`)
  try {
    await fsp.writeFile(temporary, text, { mode: mode ?? 0o644 })
    if (mode != null) await fsp.chmod(temporary, mode)
    await fsp.rename(temporary, target)
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * Replaces a memory file's text. `expected` (a version from readMemory) makes
 * the write fail when the file changed in the meantime.
 */
async function writeMemory(file, text, { root = null, expected = null, mode = null } = {}) {
  if (typeof text !== 'string') throw new MemoryError('invalid_input', 'Memory must be text')
  if (Buffer.byteLength(text) > MAX_MEMORY_BYTES) throw new MemoryError('memory_too_large', `Memory is limited to ${MAX_MEMORY_BYTES / 1024} KB`)
  return withLock(file, async () => {
    if (!root) await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    const { target, mode: existing } = await writeTarget(file, root)
    if (expected != null && (await readMemory(target)).version !== expected) {
      throw new MemoryError('memory_conflict', 'Memory changed since it was opened')
    }
    const body = text.trim() ? `${text.replace(/\s+$/, '')}\n` : ''
    await writeAtomic(target, body, existing ?? mode)
    return { path: file, text: body, exists: true, version: memoryVersion(body), size: Buffer.byteLength(body) }
  })
}

// ---- Edits the agent makes ------------------------------------------------------

function secretCheck(value) {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(value))) {
    throw new MemoryError('memory_secret', 'This looks like a password, key or token. Memory must not hold secrets.')
  }
}

const oneLine = (value) => value.replace(/\s*\n\s*/g, ' ').trim()
const bulletText = (line) => line.replace(/^\s*[-*+]\s+/, '').trim()

function entryText(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new MemoryError('invalid_input', `${field} is required`)
  const line = bulletText(oneLine(value))
  if (!line) throw new MemoryError('invalid_input', `${field} is required`)
  if (line.length > MAX_ENTRY) throw new MemoryError('invalid_input', `Keep a memory under ${MAX_ENTRY} characters`)
  secretCheck(line)
  return line
}

/** The memory section's lines: [heading, end) or null. */
function memorySection(lines) {
  const start = lines.findIndex((line) => SECTION_LINE.test(line.trim()))
  if (start === -1) return null
  let end = lines.length
  for (let index = start + 1; index < lines.length; index++) {
    if (HEADING.test(lines[index])) { end = index; break }
  }
  return { start, end }
}

function tidy(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  // A memory heading with nothing left under it goes too.
  const section = memorySection(lines)
  if (section && lines.slice(section.start + 1, section.end).every((line) => !line.trim())) {
    lines.splice(section.start, section.end - section.start)
  }
  const joined = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return joined ? `${joined}\n` : ''
}

/** Adds one bullet under "## Memory" (created at the end when missing). */
function addEntry(text, line) {
  const source = text.replace(/\r\n/g, '\n')
  if (source.split('\n').some((existing) => bulletText(existing) === line)) return { text: source, changed: false }
  const lines = source.replace(/\s+$/, '').split('\n')
  if (lines.length === 1 && !lines[0]) lines.length = 0
  const section = memorySection(lines)
  if (!section) {
    const prefix = lines.length ? `${lines.join('\n')}\n\n` : ''
    return { text: `${prefix}${SECTION}\n\n- ${line}\n`, changed: true }
  }
  let at = section.end
  while (at > section.start + 1 && !lines[at - 1].trim()) at--
  const insert = at === section.start + 1 ? ['', `- ${line}`] : [`- ${line}`]
  if (at < lines.length && lines[at].trim()) insert.push('')
  lines.splice(at, 0, ...insert)
  return { text: `${lines.join('\n')}\n`, changed: true }
}

function locate(text, value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new MemoryError('invalid_input', `${field} is required`)
  const needle = value.trim()
  const start = text.indexOf(needle)
  if (start === -1) throw new MemoryError('memory_not_found', `${field} was not found in this memory. Use action "view" to read it.`)
  if (text.indexOf(needle, start + 1) !== -1) throw new MemoryError('memory_ambiguous', `${field} appears more than once; include more of the line.`)
  return { start, end: start + needle.length, needle }
}

/**
 * Applies one memory action to a file's text.
 * Returns { text, changed, entry, previous } (entry: the line added or written).
 */
function applyMemoryEdit(text, params) {
  const action = params?.action
  const source = text.replace(/\r\n/g, '\n')
  if (action === 'add') {
    const entry = entryText(params.text ?? params.new_text, 'text')
    return { ...addEntry(source, entry), entry }
  }
  if (action === 'replace') {
    const { start, end, needle } = locate(source, params.old_text, 'old_text')
    if (typeof params.new_text !== 'string' || !params.new_text.trim()) throw new MemoryError('invalid_input', 'new_text is required (use action "remove" to delete)')
    if (needle.includes('\n')) {
      // Several lines: exactly that text is replaced.
      const replacement = params.new_text.trim()
      if (replacement.length > MAX_ENTRY * 4) throw new MemoryError('invalid_input', 'new_text is too long')
      secretCheck(replacement)
      const next = tidy(source.slice(0, start) + replacement + source.slice(end))
      return { text: next, changed: next !== tidy(source), entry: bulletText(replacement), previous: bulletText(needle) }
    }
    // Within one line: that memory (the whole line) becomes new_text.
    const entry = entryText(params.new_text, 'new_text')
    const lineStart = source.lastIndexOf('\n', start - 1) + 1
    const lineEnd = source.indexOf('\n', end) === -1 ? source.length : source.indexOf('\n', end)
    const line = source.slice(lineStart, lineEnd)
    const prefix = /^\s*(?:[-*+]\s+)?/.exec(line)[0]
    const next = tidy(source.slice(0, lineStart) + prefix + entry + source.slice(lineEnd))
    return { text: next, changed: next !== tidy(source), entry, previous: bulletText(line) }
  }
  if (action === 'remove') {
    const { start, end, needle } = locate(source, params.old_text, 'old_text')
    let from = start
    let to = end
    // Text within one line removes that whole line (a memory is one line).
    if (!needle.includes('\n')) {
      from = source.lastIndexOf('\n', start - 1) + 1
      const lineEnd = source.indexOf('\n', end)
      to = lineEnd === -1 ? source.length : lineEnd + 1
    }
    const removed = source.slice(from, to)
    return { text: tidy(source.slice(0, from) + source.slice(to)), changed: true, entry: '', previous: bulletText(removed.trim()) }
  }
  throw new MemoryError('invalid_input', 'action must be add, replace, remove or view')
}

// ---- The tool -----------------------------------------------------------------

function toolDescription(scratch) {
  return [
    'Long-term memory for Aivory Work Mode: Markdown files on this computer that are loaded into your instructions at the start of each task.',
    '- scope "global" (~/.aivory/AGENTS.md): the user\'s preferences and ways of working that apply to every task — language, tone, tools and conventions they like, how they want results delivered.',
    scratch
      ? '- scope "project" is not available: this task has no folder.'
      : '- scope "project" (the task folder\'s AGENTS.md, or the CLAUDE.md it already has): this project\'s commands, conventions, structure and pitfalls that are not obvious from the code.',
    'Save when the user asks you to remember or forget something, or when you learn something durable that will clearly help future tasks. Do not save secrets, one-off task details, or what the repository already documents.',
    'Keep each memory to one short line, in the user\'s language. When a memory becomes wrong, replace or remove it rather than adding a contradiction. Briefly tell the user when you change memory.',
    'Actions: add (text), replace (old_text: a unique part of one memory → new_text: that memory rewritten), remove (old_text), view (read the current file).',
  ].join('\n')
}

/**
 * The memory tool for one task. `home` holds the global memory; `cwd` is the
 * task folder (no project memory when `scratch`).
 */
function memoryToolDefinition({ home, cwd, scratch }) {
  const scopes = scratch ? ['global'] : ['global', 'project']
  return {
    name: MEMORY_TOOL,
    label: 'Memory',
    description: toolDescription(scratch),
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'replace', 'remove', 'view'] },
        scope: { type: 'string', enum: scopes, description: 'global: every task. project: tasks in this folder.' },
        text: { type: 'string', description: 'add: the memory, one short line.' },
        old_text: { type: 'string', description: 'replace/remove: a unique part of the memory to change (its whole line is changed).' },
        new_text: { type: 'string', description: 'replace: the whole new memory, one short line.' },
      },
      required: ['action', 'scope'],
    },
    executionMode: 'sequential',
    execute: async (_toolCallId, params) => {
      const scope = params?.scope
      if (!scopes.includes(scope)) {
        throw new MemoryError('invalid_input', scratch && scope === 'project' ? 'This task has no folder, so it has no project memory. Use scope "global".' : 'scope must be global or project')
      }
      const file = scope === 'global' ? globalMemoryFile(home) : await projectMemoryFile(cwd)
      const shown = scope === 'global' ? displayPath(file) : path.basename(file)
      const label = scope === 'global' ? 'global memory' : 'project memory'
      if (params.action === 'view') {
        const memory = await readMemory(file)
        const body = memory.text.trim() ? memory.text.slice(0, MAX_MEMORY_BYTES) : '(empty)'
        return { content: [{ type: 'text', text: `${label} — ${shown}:\n\n${body}` }], details: {} }
      }
      return withLock(`edit:${file}`, async () => {
        const current = await readMemory(file)
        const edit = applyMemoryEdit(current.text, params)
        if (!edit.changed) {
          return { content: [{ type: 'text', text: `Already in ${label} (${shown}).` }], details: {} }
        }
        if (Buffer.byteLength(edit.text) > MAX_MEMORY_BYTES && edit.text.length > current.text.length) {
          throw new MemoryError('memory_too_large', `${label} is full (${MAX_MEMORY_BYTES / 1024} KB). Remove or merge old memories first.`)
        }
        await writeMemory(file, edit.text, { root: scope === 'project' ? cwd : null, mode: scope === 'global' ? 0o600 : null })
        const verb = params.action === 'add' ? 'Saved to' : params.action === 'replace' ? 'Updated' : 'Removed from'
        return {
          content: [{ type: 'text', text: `${verb} ${label} (${shown}).` }],
          details: { memory: { scope, action: params.action, file: shown, text: edit.entry, previous: edit.previous ?? '' } },
        }
      })
    },
  }
}

/** Global memory as the prompt shows it (bounded, and labelled). */
function globalMemoryContext(text) {
  let body = text.trim()
  if (Buffer.byteLength(body) > MAX_MEMORY_BYTES) {
    body = `${Buffer.from(body).subarray(0, MAX_MEMORY_BYTES).toString('utf8').replace(/�+$/, '')}\n\n(Truncated. Use the memory tool's view action for the rest.)`
  }
  return `Global memory — applies to every task. Keep it current with the memory tool (scope "global").\n\n${body}`
}

module.exports = {
  CONTEXT_FILES,
  MAX_MEMORY_BYTES,
  MEMORY_FILE,
  MEMORY_TOOL,
  MemoryError,
  applyMemoryEdit,
  displayPath,
  globalMemoryContext,
  globalMemoryFile,
  memoryToolDefinition,
  memoryVersion,
  projectMemoryFile,
  readMemory,
  writeMemory,
}
