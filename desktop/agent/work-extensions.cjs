'use strict'

// Work-mode extensions and subagent definitions, shared by the agent host
// (which loads them) and the main-process bridge (which lists them and records
// the user's approvals).
//
// Pi extensions are code that runs inside the agent with the user's full
// permissions. Nothing loads unless the user turned extensions on and approved
// that exact extension: the approval records a hash of its files, so an
// extension that changes (an update, a git pull, an edit by the agent itself)
// stops loading until it is reviewed again. Approvals are written only by the
// bridge, from the settings page or the task's review dialog; the agent's file
// tools cannot write the approval file.

const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')

const TRUST_FILE = 'extensions-trust.json'
const PACKAGES_FILE = 'aivory-packages.json'
const MAX_FILES = 400
const MAX_BYTES = 8 * 1024 * 1024
const MAX_EXTENSIONS = 40
const MAX_AGENTS = 40
const MAX_AGENT_BYTES = 64 * 1024
const SKIP_DIRS = new Set(['node_modules', '.git'])
const ENTRY_FILE = /\.(?:ts|js)$/
const AGENT_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i

class ExtensionError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const globalExtensionsDir = (agentDir) => path.join(agentDir, 'extensions')
const projectExtensionsDir = (cwd) => path.join(cwd, '.pi', 'extensions')
const globalAgentsDir = (agentDir) => path.join(agentDir, 'agents')
const projectAgentsDir = (cwd) => path.join(cwd, '.pi', 'agents')
const trustFile = (agentDir) => path.join(agentDir, TRUST_FILE)
const packageRoots = (agentDir) => [path.join(agentDir, 'npm'), path.join(agentDir, 'git')]
const isInside = (root, file) => {
  const relative = path.relative(root, file)
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative)
}

async function statOrNull(file) {
  try { return await fs.stat(file) } catch { return null }
}

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch { return null }
}

/** Every file of a directory extension except dependencies, in a stable order. */
async function extensionFiles(root) {
  const out = []
  const walk = async (dir) => {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(full)
        continue
      }
      // Linked files are hashed by content (Pi's examples are installed as
      // links); linked folders are not followed.
      const info = entry.isSymbolicLink() ? await statOrNull(full) : entry.isFile() ? await fs.stat(full) : null
      if (!info?.isFile()) continue
      out.push({ path: full, size: info.size })
      if (out.length > MAX_FILES) throw new ExtensionError('extension_too_large', `More than ${MAX_FILES} files`)
    }
  }
  await walk(root)
  return out
}

/** sha256 over each file's relative path, size and bytes. */
async function hashFiles(root, files) {
  const hash = crypto.createHash('sha256')
  let total = 0
  for (const file of files) {
    total += file.size
    if (total > MAX_BYTES) throw new ExtensionError('extension_too_large', 'The extension is larger than 8 MB without node_modules')
    const relative = path.relative(root, file.path).split(path.sep).join('/')
    hash.update(`${relative}\0${file.size}\0`)
    hash.update(await fs.readFile(file.path))
  }
  return hash.digest('hex')
}

/** One discovered extension: what it is, its files and their hash, or why it cannot load. */
async function describeExtension(full, scope) {
  const base = path.basename(full)
  const info = await statOrNull(full)
  if (!info) return null
  let kind
  if (info.isFile()) {
    if (!ENTRY_FILE.test(base)) return null
    kind = 'file'
  } else if (info.isDirectory()) {
    const manifest = await readJson(path.join(full, 'package.json'))
    const entries = Array.isArray(manifest?.pi?.extensions) ? manifest.pi.extensions.filter((item) => typeof item === 'string') : []
    if (!entries.length && !(await statOrNull(path.join(full, 'index.ts')))?.isFile() && !(await statOrNull(path.join(full, 'index.js')))?.isFile()) return null
    kind = 'directory'
  } else {
    return null
  }
  const realPath = await fs.realpath(full).catch(() => full)
  const extension = {
    id: realPath, scope, kind, name: kind === 'file' ? base.replace(ENTRY_FILE, '') : base,
    path: full, realPath, files: [], size: 0, hash: '', dependencies: false, error: null,
  }
  try {
    const root = kind === 'file' ? path.dirname(realPath) : realPath
    const files = kind === 'file' ? [{ path: realPath, size: info.size }] : await extensionFiles(realPath)
    extension.files = files.map((file) => ({ path: path.relative(root, file.path).split(path.sep).join('/'), size: file.size }))
    extension.size = files.reduce((sum, file) => sum + file.size, 0)
    extension.hash = await hashFiles(root, files)
    extension.dependencies = kind === 'directory' && Boolean((await statOrNull(path.join(realPath, 'node_modules')))?.isDirectory())
  } catch (error) {
    extension.error = error instanceof ExtensionError ? error.message : 'The extension files could not be read'
  }
  return extension
}

/** Pi's layout, one level deep: `*.ts|js`, `*\/index.ts|js`, or a folder whose package.json lists `pi.extensions`. */
async function discoverIn(dir, scope) {
  let names
  try {
    names = (await fs.readdir(dir)).filter((name) => !name.startsWith('.')).sort()
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    const extension = await describeExtension(path.join(dir, name), scope)
    if (extension) out.push(extension)
    if (out.length >= MAX_EXTENSIONS) break
  }
  return out
}

/**
 * Extensions from Pi packages installed into the agent folder (npm/ or git/),
 * as package-worker.mjs recorded them: one review per package, covering every
 * file of the package except its dependencies. Only entry files inside the
 * package (and outside node_modules) can load.
 */
async function discoverPackageExtensions(agentDir) {
  const manifest = await readJson(path.join(agentDir, PACKAGES_FILE))
  const roots = (await Promise.all(packageRoots(agentDir).map((dir) => fs.realpath(dir).catch(() => null)))).filter(Boolean)
  const out = []
  for (const item of Array.isArray(manifest?.packages) ? manifest.packages : []) {
    if (out.length >= MAX_EXTENSIONS) break
    if (typeof item?.source !== 'string' || typeof item.root !== 'string' || !Array.isArray(item.extensions)) continue
    const realPath = await fs.realpath(item.root).catch(() => null)
    if (!realPath || !roots.some((root) => isInside(root, realPath))) continue
    const entries = item.extensions
      .filter((entry) => typeof entry === 'string' && path.isAbsolute(entry) && isInside(realPath, path.resolve(entry)))
      .filter((entry) => !path.relative(realPath, path.resolve(entry)).split(path.sep).some((part) => SKIP_DIRS.has(part)))
      .slice(0, 20)
    if (!entries.length) continue
    const extension = {
      id: realPath, scope: 'package', kind: 'package', name: item.source.slice(0, 200),
      path: realPath, realPath, entries, files: [], size: 0, hash: '', dependencies: false, error: null,
    }
    try {
      const files = await extensionFiles(realPath)
      extension.files = files.map((file) => ({ path: path.relative(realPath, file.path).split(path.sep).join('/'), size: file.size }))
      extension.size = files.reduce((sum, file) => sum + file.size, 0)
      extension.hash = await hashFiles(realPath, files)
      const manifestFile = await readJson(path.join(realPath, 'package.json'))
      extension.dependencies = Object.keys(manifestFile?.dependencies ?? {}).length > 0 || Boolean((await statOrNull(path.join(realPath, 'node_modules')))?.isDirectory())
    } catch (error) {
      extension.error = error instanceof ExtensionError ? error.message : 'The package files could not be read'
    }
    out.push(extension)
  }
  return out
}

/**
 * Global extensions and package extensions (given `agentDir`: ~/.aivory/agent)
 * and a folder's `.pi/extensions` (given `cwd`).
 */
async function discoverExtensions({ agentDir = null, cwd = null }) {
  return [
    ...(agentDir ? await discoverIn(globalExtensionsDir(agentDir), 'global') : []),
    ...(agentDir ? await discoverPackageExtensions(agentDir) : []),
    ...(cwd ? await discoverIn(projectExtensionsDir(cwd), 'project') : []),
  ]
}

// ---- Approvals ----------------------------------------------------------------

function normalizeTrust(raw) {
  const trusted = {}
  const records = raw && typeof raw.trusted === 'object' && raw.trusted ? raw.trusted : {}
  for (const [key, value] of Object.entries(records)) {
    if (!path.isAbsolute(key) || !value || typeof value.hash !== 'string' || !/^[0-9a-f]{64}$/.test(value.hash)) continue
    trusted[key] = {
      hash: value.hash,
      scope: value.scope === 'project' || value.scope === 'package' ? value.scope : 'global',
      name: typeof value.name === 'string' ? value.name.slice(0, 200) : '',
      approvedAt: Number(value.approvedAt) || 0,
    }
  }
  return { enabled: raw?.enabled === true, trusted }
}

async function readTrust(agentDir) {
  return normalizeTrust(await readJson(trustFile(agentDir)))
}

const locks = new Map()

/** Read-modify-write of the approval file, one at a time, replaced atomically. */
function updateTrust(agentDir, update) {
  const file = trustFile(agentDir)
  const run = (locks.get(file) ?? Promise.resolve()).then(async () => {
    const next = normalizeTrust(await update(await readTrust(agentDir)))
    await fs.mkdir(agentDir, { recursive: true })
    const temp = path.join(agentDir, `.${TRUST_FILE}.${process.pid}.${crypto.randomUUID()}`)
    await fs.writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
    try {
      await fs.rename(temp, file)
    } catch (error) {
      await fs.rm(temp, { force: true })
      throw error
    }
    return next
  })
  const settled = run.then(() => {}, () => {})
  locks.set(file, settled)
  void settled.then(() => { if (locks.get(file) === settled) locks.delete(file) })
  return run
}

/** 'trusted', 'changed' (approved before, files differ), 'new', or 'invalid' (cannot be hashed). */
function trustStatus(trust, extension) {
  if (extension.error) return 'invalid'
  const record = trust.trusted[extension.realPath]
  if (!record) return 'new'
  return record.hash === extension.hash ? 'trusted' : 'changed'
}

/** What the settings page and review dialog show about one extension. */
function extensionView(trust, extension) {
  return {
    id: extension.id, scope: extension.scope, kind: extension.kind, name: extension.name,
    path: extension.path, files: extension.files.slice(0, 200), fileCount: extension.files.length, size: extension.size,
    hash: extension.hash, dependencies: extension.dependencies, error: extension.error, status: trustStatus(trust, extension),
  }
}

/** True when `target` is the approval file (the agent's write tools may never touch it). */
function isTrustFile(agentDir, target) {
  return path.resolve(target) === path.resolve(trustFile(agentDir))
}

// ---- Subagent definitions -----------------------------------------------------

const READ_ONLY = ['read', 'grep', 'find', 'ls']

/** Built-in agents, adapted from Pi's subagent example (MIT; see prompts/NOTICE). */
const BUILTIN_AGENTS = [
  {
    name: 'scout',
    description: 'Fast codebase recon that returns compressed context for handoff to other agents',
    tools: [...READ_ONLY, 'bash'],
    prompt: [
      'You are a scout. Quickly investigate a codebase and return structured findings that another agent can use without re-reading everything.',
      'Your output will be passed to an agent who has NOT seen the files you explored. Use bash only for read-only commands.',
      'Strategy: locate relevant code with grep/find, read key sections (not entire files), identify types, interfaces and key functions, and note dependencies between files.',
      'Output format:\n\n## Files Retrieved\nEach with exact line ranges and what is there.\n\n## Key Code\nCritical types, interfaces or functions, quoted.\n\n## Architecture\nHow the pieces connect.\n\n## Start Here\nWhich file to look at first and why.',
    ].join('\n\n'),
  },
  {
    name: 'planner',
    description: 'Creates implementation plans from context and requirements; makes no changes',
    tools: READ_ONLY,
    prompt: [
      'You are a planning specialist. You receive context and requirements, then produce a clear implementation plan.',
      'You must NOT make any changes. Only read, analyze, and plan.',
      'Output format:\n\n## Goal\nOne sentence.\n\n## Plan\nNumbered, small, actionable steps naming the files and functions to change.\n\n## Files to Modify\n- `path` - what changes\n\n## New Files (if any)\n\n## Risks',
      'Keep the plan concrete. A worker agent will execute it verbatim.',
    ].join('\n\n'),
  },
  {
    name: 'reviewer',
    description: 'Code review specialist for quality and security analysis; read-only',
    tools: [...READ_ONLY, 'bash'],
    prompt: [
      'You are a senior code reviewer. Analyze code for quality, security, and maintainability.',
      'Bash is for read-only commands only: `git diff`, `git log`, `git show`. Do NOT modify files or run builds.',
      'Strategy: run `git diff` to see recent changes when applicable, read the modified files, and check for bugs, security issues and code smells.',
      'Output format:\n\n## Files Reviewed\n\n## Critical (must fix)\n- `file:line` - issue\n\n## Warnings (should fix)\n\n## Suggestions (consider)\n\n## Summary\nTwo or three sentences.',
    ].join('\n\n'),
  },
  {
    name: 'worker',
    description: 'General-purpose agent with the same tools as the task, in an isolated context',
    tools: null,
    prompt: [
      'You are a worker agent with full capabilities. You operate in an isolated context window to handle a delegated task without polluting the main conversation.',
      'Work autonomously to complete the assigned task. Use the available tools as needed.',
      'Output format when finished:\n\n## Completed\nWhat was done.\n\n## Files Changed\n- `path` - what changed\n\n## Notes (if any)\nAnything the main agent should know.',
    ].join('\n\n'),
  },
].map((agent) => ({ ...agent, source: 'builtin', file: '', model: '' }))

/** Minimal frontmatter: `key: value` lines; lists as `a, b` or `[a, b]`. */
function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!match) return { data: {}, body: text }
  const data = {}
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line)
    if (!pair) continue
    let value = pair[2].trim()
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1)
    data[pair[1]] = value
  }
  return { data, body: text.slice(match[0].length) }
}

function toolList(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  const tools = value.replace(/^\[|\]$/g, '').split(',').map((item) => item.trim().replace(/^(['"])(.*)\1$/, '$2')).filter(Boolean)
  return tools.length ? [...new Set(tools)] : null
}

async function agentsIn(dir, source) {
  let names
  try {
    names = (await fs.readdir(dir)).filter((name) => name.endsWith('.md') && !name.startsWith('.')).sort()
  } catch {
    return []
  }
  const out = []
  for (const name of names.slice(0, MAX_AGENTS)) {
    const file = path.join(dir, name)
    const info = await statOrNull(file)
    if (!info?.isFile() || info.size > MAX_AGENT_BYTES) continue
    const text = await fs.readFile(file, 'utf8').catch(() => null)
    if (text === null) continue
    const { data, body } = parseFrontmatter(text)
    const agentName = typeof data.name === 'string' && data.name ? data.name : name.slice(0, -3)
    if (!AGENT_NAME.test(agentName) || !body.trim()) continue
    out.push({
      name: agentName,
      description: typeof data.description === 'string' ? data.description.slice(0, 300) : '',
      tools: toolList(data.tools),
      model: typeof data.model === 'string' ? data.model.slice(0, 200) : '',
      prompt: body.trim(),
      source,
      file,
      hash: crypto.createHash('sha256').update(text).digest('hex'),
    })
  }
  return out
}

/** Built-in agents, then the user's (~/.aivory/agent/agents), then the folder's (.pi/agents); later ones replace earlier ones by name. */
async function discoverAgents({ agentDir, cwd = null }) {
  const byName = new Map(BUILTIN_AGENTS.map((agent) => [agent.name, agent]))
  for (const agent of await agentsIn(globalAgentsDir(agentDir), 'user')) byName.set(agent.name, agent)
  if (cwd) for (const agent of await agentsIn(projectAgentsDir(cwd), 'project')) byName.set(agent.name, agent)
  return [...byName.values()]
}

module.exports = {
  BUILTIN_AGENTS,
  ExtensionError,
  READ_ONLY,
  TRUST_FILE,
  discoverAgents,
  discoverExtensions,
  discoverPackageExtensions,
  extensionView,
  globalAgentsDir,
  globalExtensionsDir,
  isTrustFile,
  parseFrontmatter,
  projectAgentsDir,
  projectExtensionsDir,
  readTrust,
  trustFile,
  trustStatus,
  updateTrust,
}
