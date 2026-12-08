import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { ASK_USER_TOOL } from './ask-user.mjs'
import { commandRisk, pathRisk } from './work-guard.mjs'

export const DEFAULT_PERMISSION = 'ask'
export const READ_TOOLS = ['read', 'grep', 'find', 'ls']
export const WORK_TOOLS = [...READ_TOOLS, 'bash', 'pwsh', 'powershell', 'edit', 'write']
const MODES = new Set(['ask', 'read-only', 'plan', 'full'])
const PERMISSION_ENTRY = 'aivory.toolPermission'
const BLOCKED = { block: true, reason: 'Tool execution was not approved.' }

export function isPermission(value) {
  return MODES.has(value)
}

function inside(root, target) {
  const relative = path.relative(root, target)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

async function isWorkspaceRead(cwd, input) {
  const requested = input.path ?? '.'
  if (typeof requested !== 'string') return false
  // Match Pi's space normalization. Path aliases with separate expansion rules
  // require approval, even if a similarly spelled file exists in the workspace.
  const normalized = requested.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, ' ')
  if (/^(?:[@~]|file:\/\/)/i.test(normalized) || (process.platform === 'win32' && /^\/(?!\/)/.test(normalized))) return false
  const target = path.resolve(cwd, normalized)
  if (!inside(cwd, target)) return false
  try {
    const [root, canonical] = await Promise.all([realpath(cwd), realpath(target)])
    return inside(root, canonical)
  } catch {
    return false
  }
}

/** Reads by absolute path inside a folder the app manages, such as installed skills. */
async function isRootRead(roots, input) {
  const requested = input.path
  if (typeof requested !== 'string' || !path.isAbsolute(requested)) return false
  for (const root of roots) {
    if (await isWorkspaceRead(root, input)) return true
  }
  return false
}

/** A file that may not exist yet still has to resolve inside the workspace. */
async function isWorkspaceWrite(cwd, requested) {
  if (typeof requested !== 'string' || !requested) return false
  const normalized = requested.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, ' ')
  if (/^(?:[@~]|file:\/\/)/i.test(normalized) || (process.platform === 'win32' && /^\/(?!\/)/.test(normalized))) return false
  const target = path.resolve(cwd, normalized)
  if (!inside(cwd, target) || target === path.resolve(cwd)) return false
  try {
    const root = await realpath(cwd)
    // Resolve the deepest part that exists, so a symlinked folder cannot point outside.
    let existing = target
    const rest = []
    for (;;) {
      try {
        const canonical = await realpath(existing)
        return inside(root, path.join(canonical, ...rest))
      } catch {
        if (existing === path.dirname(existing)) return false
        rest.unshift(path.basename(existing))
        existing = path.dirname(existing)
      }
    }
  } catch {
    return false
  }
}

const SHELL_TOOLS = ['bash', 'pwsh', 'powershell']
const EDIT_TOOLS = ['edit', 'write']
const MAX_REASON = 2_000

export class ToolPermissions {
  #pending = new Map()
  #stopping = false
  /** Approvals the user extended to the rest of this task (until it closes). */
  #grants = new Set()
  #extra = new Map()
  /** Tools that only touch the app's own files (memory): no approval, not in read-only mode. */
  #free = new Set()
  /** Tools that run without asking in every mode, read-only included (subagents, whose own calls are checked). */
  #freeReadOnly = new Set()
  /** Files the user attached to a message: readable without asking. */
  #attached = new Set()

  constructor(manager, notify, initialMode) {
    this.manager = manager
    /** Folders outside the workspace whose files may be read without asking. */
    this.readRoots = []
    /** Files the agent's write tools may never change, in any mode (the extension approvals). */
    this.protectedFiles = []
    /** Guardrails: risky commands and writes (work-guard.mjs) ask in every mode, full access included. */
    this.guard = true
    /** Tools only plan mode offers (submitting the plan). */
    this.planTools = []
    /** Labels for tools that register later (MCP servers connecting): name → label or undefined. */
    this.toolLabel = () => undefined
    this.cwd = manager.getCwd()
    this.notify = notify
    this.mode = initialMode ?? manager.getEntries().findLast((entry) =>
      entry.type === 'custom' && entry.customType === PERMISSION_ENTRY && isPermission(entry.data))?.data ?? DEFAULT_PERMISSION
    if (initialMode && initialMode !== DEFAULT_PERMISSION) this.persist()
  }

  persist() {
    this.manager.appendCustomEntry(PERMISSION_ENTRY, this.mode)
  }

  /** Lets read tools open files the user attached (canonical absolute paths). */
  allowRead(files) {
    for (const file of files) {
      if (typeof file === 'string' && path.isAbsolute(file)) this.#attached.add(file)
    }
  }

  async #isAttachedRead(input) {
    if (!this.#attached.size || typeof input.path !== 'string' || !path.isAbsolute(input.path)) return false
    try {
      const canonical = await realpath(input.path)
      return this.#attached.has(canonical) && (await stat(canonical)).isFile()
    } catch {
      return false
    }
  }

  /** MCP tools shared with chat mode: name → label shown on the approval card. */
  setExtraTools(labels) {
    this.#extra = new Map(labels)
  }

  /**
   * Tools that run without asking: `names` outside read-only mode (work-mode
   * memory), `readOnlyNames` in every mode (subagents, whose calls are checked).
   */
  setFreeTools(names, readOnlyNames = []) {
    this.#free = new Set(names)
    this.#freeReadOnly = new Set(readOnlyNames)
  }

  /** Read-only and plan mode: reading inside the workspace, nothing that changes anything. */
  get readOnly() {
    return this.mode === 'read-only' || this.mode === 'plan'
  }

  get tools() {
    // Asking the user a question is never gated; it only pauses the agent.
    // Connector tools can change remote data, so read-only mode leaves them out.
    if (this.mode === 'read-only') return [...READ_TOOLS, ...this.#freeReadOnly, ASK_USER_TOOL]
    if (this.mode === 'plan') return [...READ_TOOLS, ...this.#freeReadOnly, ASK_USER_TOOL, ...this.planTools]
    return [...WORK_TOOLS, ...this.#extra.keys(), ...this.#free, ...this.#freeReadOnly, ASK_USER_TOOL]
  }

  async #touchesProtected(toolName, input) {
    if (!this.protectedFiles.length) return false
    if (EDIT_TOOLS.includes(toolName) && typeof input?.path === 'string') {
      const target = path.resolve(this.cwd, input.path)
      let canonical = target
      try { canonical = await realpath(target) } catch { /* a new file */ }
      return this.protectedFiles.some((file) => file === target || file === canonical)
    }
    if (SHELL_TOOLS.includes(toolName) && typeof input?.command === 'string') {
      return this.protectedFiles.some((file) => input.command.includes(path.basename(file)))
    }
    return false
  }

  /** Why this call is risky enough to ask about even in full access mode, or null. */
  async #risk(toolName, input) {
    if (!this.guard) return null
    if (SHELL_TOOLS.includes(toolName)) return commandRisk(input?.command)
    if (EDIT_TOOLS.includes(toolName) && typeof input?.path === 'string') {
      const target = path.resolve(this.cwd, input.path)
      let canonical = null
      try { canonical = await realpath(target) } catch { /* a new file */ }
      let root = this.cwd
      try { root = await realpath(this.cwd) } catch { /* the folder is gone; the write fails anyway */ }
      return pathRisk(canonical ? root : this.cwd, input.path, canonical)
    }
    return null
  }

  get requests() {
    return [...this.#pending.values()].map(({ request }) => request)
  }

  setMode(mode) {
    if (this.mode === mode) return
    this.mode = mode
    this.persist()
  }

  /**
   * Gates one tool call. `origin.agent` names the subagent making it, shown on
   * the approval card; its calls follow the task's mode and approvals.
   */
  async check({ toolName, input }, origin = {}) {
    if (this.#stopping) return BLOCKED
    if (toolName === ASK_USER_TOOL || this.#freeReadOnly.has(toolName)) return
    // The plan tool opens its own review before allowing changes.
    if (this.mode !== 'read-only' && this.planTools.includes(toolName)) return
    const guarded = await this.#touchesProtected(toolName, input)
    if (guarded && EDIT_TOOLS.includes(toolName)) return { block: true, reason: 'This file holds the user\'s extension approvals and can only be changed in Aivory\'s settings.' }
    const risk = this.readOnly ? null : await this.#risk(toolName, input)
    if (this.mode === 'full' && !guarded && !risk) return
    if (READ_TOOLS.includes(toolName) && (await isWorkspaceRead(this.cwd, input) || await isRootRead(this.readRoots, input) || await this.#isAttachedRead(input))) {
      return this.#stopping ? BLOCKED : undefined
    }
    if (this.#stopping) return BLOCKED
    if (this.mode === 'read-only') return { block: true, reason: 'Read-only mode allows reading files inside the workspace.' }
    if (this.mode === 'plan') return { block: true, reason: 'Plan mode allows reading files inside the workspace only. Submit your plan with submit_plan; you can make changes once the user approves it.' }
    if (this.#free.has(toolName) && !guarded) return

    const command = SHELL_TOOLS.includes(toolName) ? input.command : undefined
    const details = typeof command === 'string' ? command : JSON.stringify(input, null, 2) ?? ''
    // Confirm the whole command. For file writes a long body can be previewed.
    if (typeof command === 'string' && command.length > 64_000) {
      return { block: true, reason: 'The command is too long to show for approval.' }
    }
    // What "allow for this task" would cover: this exact command, every file
    // edit inside the workspace, or otherwise this exact call.
    // A connector tool is granted by name.
    const label = this.#extra.get(toolName) ?? this.toolLabel(toolName)
    const scope = typeof command === 'string' ? 'command'
      : label ? 'tool'
        : EDIT_TOOLS.includes(toolName) && await isWorkspaceWrite(this.cwd, input.path) ? 'edits' : 'exact'
    const grant = scope === 'command' ? `command\u0000${command}` : scope === 'edits' ? 'edits'
      : scope === 'tool' ? `tool\u0000${toolName}` : `exact\u0000${toolName}\u0000${details}`
    if (this.#stopping) return BLOCKED
    // A command touching the approvals file, and a risky write (a secret, .git, a
    // file outside the folder), is asked about every time, even in full mode.
    // A risky command can be allowed for the task, but only that exact command.
    const once = guarded || (Boolean(risk) && EDIT_TOOLS.includes(toolName))
    if (this.#grants.has(grant) && !once) return
    return this.#ask({ toolName, label, details, scope: guarded ? 'exact' : scope, agent: origin.agent, risk, once },
      once ? `once\u0000${randomUUID()}` : grant)
  }

  #ask({ toolName, label, details, scope, agent, risk = null, once = false }, grant) {
    const request = {
      id: randomUUID(), toolName, ...(label ? { label } : {}), ...(agent ? { agent: String(agent).slice(0, 64) } : {}),
      details: details.slice(0, 64_000), truncated: details.length > 64_000, scope,
      ...(risk ? { risk } : {}), ...(once ? { once: true } : {}),
    }
    return new Promise((resolve) => {
      this.#pending.set(request.id, { request, grant, resolve })
      this.notify()
    })
  }

  /**
   * Asks the user about something other than a tool call (running a folder's
   * own subagent), with the same card and "allow for this task" option. Ask
   * mode only: full and read-only modes do not ask.
   */
  async confirm({ toolName, label, details, grant }) {
    if (this.#stopping) return false
    if (this.mode !== 'ask' || this.#grants.has(grant)) return true
    const result = await this.#ask({ toolName, label, details: String(details ?? ''), scope: 'tool' }, grant)
    return !result?.block
  }

  /**
   * Answers a pending request. `scope: 'session'` also allows matching calls
   * for the rest of this task; a denial can carry instructions for the agent.
   */
  respond(id, allow, { scope = 'once', reason } = {}) {
    const pending = this.#pending.get(id)
    if (!pending) return false
    this.#pending.delete(id)
    if (allow) {
      pending.resolve(undefined)
      // A request asked about every time cannot be allowed for the task.
      if (scope === 'session' && !pending.request.once) {
        this.#grants.add(pending.grant)
        // Parallel calls already waiting for the same approval go ahead too.
        for (const [otherId, other] of this.#pending) {
          if (other.grant !== pending.grant) continue
          this.#pending.delete(otherId)
          other.resolve(undefined)
        }
      }
    } else {
      const note = typeof reason === 'string' ? reason.trim().slice(0, MAX_REASON) : ''
      pending.resolve(note
        ? { block: true, reason: `The user declined this tool call and said:\n${note}` }
        : BLOCKED)
    }
    this.notify()
    return true
  }

  beginTurn() {
    this.#stopping = false
  }

  stop() {
    this.#stopping = true
    const hadPending = this.#pending.size > 0
    for (const { resolve } of this.#pending.values()) resolve(BLOCKED)
    this.#pending.clear()
    if (hadPending) this.notify()
  }
}
