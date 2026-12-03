import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import path from 'node:path'

export const DEFAULT_PERMISSION = 'ask'
export const READ_TOOLS = ['read', 'grep', 'find', 'ls']
export const WORK_TOOLS = [...READ_TOOLS, 'bash', 'pwsh', 'powershell', 'edit', 'write']
const MODES = new Set(['ask', 'read-only', 'full'])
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

export class ToolPermissions {
  #pending = new Map()
  #stopping = false

  constructor(manager, notify, initialMode) {
    this.manager = manager
    this.cwd = manager.getCwd()
    this.notify = notify
    this.mode = initialMode ?? manager.getEntries().findLast((entry) =>
      entry.type === 'custom' && entry.customType === PERMISSION_ENTRY && isPermission(entry.data))?.data ?? DEFAULT_PERMISSION
    if (initialMode && initialMode !== DEFAULT_PERMISSION) this.persist()
  }

  persist() {
    this.manager.appendCustomEntry(PERMISSION_ENTRY, this.mode)
  }

  get tools() {
    return this.mode === 'read-only' ? READ_TOOLS : WORK_TOOLS
  }

  get requests() {
    return [...this.#pending.values()].map(({ request }) => request)
  }

  setMode(mode) {
    if (this.mode === mode) return
    this.mode = mode
    this.persist()
  }

  async check({ toolName, input }) {
    if (this.#stopping) return BLOCKED
    if (this.mode === 'full') return
    if (READ_TOOLS.includes(toolName) && await isWorkspaceRead(this.cwd, input)) return this.#stopping ? BLOCKED : undefined
    if (this.#stopping) return BLOCKED
    if (this.mode === 'read-only') return { block: true, reason: 'Read-only mode allows reading files inside the workspace.' }

    const command = ['bash', 'pwsh', 'powershell'].includes(toolName) ? input.command : undefined
    const details = typeof command === 'string' ? command : JSON.stringify(input, null, 2) ?? ''
    // Confirm the whole command. For file writes a long body can be previewed.
    if (typeof command === 'string' && command.length > 64_000) {
      return { block: true, reason: 'The command is too long to show for approval.' }
    }
    const request = { id: randomUUID(), toolName, details: details.slice(0, 64_000), truncated: details.length > 64_000 }
    return new Promise((resolve) => {
      this.#pending.set(request.id, { request, resolve })
      this.notify()
    })
  }

  respond(id, allow) {
    const pending = this.#pending.get(id)
    if (!pending) return false
    this.#pending.delete(id)
    pending.resolve(allow ? undefined : BLOCKED)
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
