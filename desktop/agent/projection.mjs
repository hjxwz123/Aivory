// Projects Pi SDK session entries and messages into the compact view sent to
// the renderer. Pure functions only: no SDK import, so this is unit-tested on
// its own. Payload limits keep IPC and renderer memory bounded — the complete
// transcript always stays in the session file.

export const COMMAND_ENTRY = 'aivory.command'

export const LIMITS = Object.freeze({
  text: 60_000, // assistant/user text per block
  thinking: 24_000,
  toolArgs: 4_000, // JSON of a tool call's arguments (write/edit carry whole files)
  toolOutput: 12_000, // per tool-result block
  summary: 240,
})

export function truncate(value, max) {
  if (typeof value !== 'string') return ''
  if (value.length <= max) return value
  return `${value.slice(0, max)}\n… [${value.length - max} more characters]`
}

function json(value) {
  try { return JSON.stringify(value ?? {}) } catch { return '{}' }
}

function assistantIdentity(text) {
  if (typeof text !== 'string') return text
  // Old turns can still use the SDK's previous self-introduction. Keep the
  // stored message intact and leave technical mentions of Pi as written.
  return text
    .replace(/^(我是|我是一[个位])运行在\s*pi\s*(?:编码助手环境|编码代理环境|编码助手)?(?:中|里)?的/i, '$1运行在 Aivory 工作模式中的')
    .replace(/^我是\s*pi(?=\s*(?:[，。！、,.!]|$))/i, '我运行在 Aivory 工作模式')
    .replace(/^(I am|I'm) (?:an? (?:AI |coding )*assistant running (?:in|inside) )?pi(?=[\s,.!]|$)/i, '$1 an assistant running in Aivory Work Mode')
}

/** A one-line description of what a tool call does, for collapsed rows. */
export function toolSummary(args) {
  if (!args || typeof args !== 'object') return ''
  const question = Array.isArray(args.questions) ? args.questions[0]?.question : undefined
  if (typeof question === 'string' && question.trim()) return truncate(question.replace(/\s+/g, ' ').trim(), LIMITS.summary)
  // subagent: the agents it runs, side by side or one after another.
  const runs = Array.isArray(args.chain) ? args.chain : Array.isArray(args.tasks) ? args.tasks : null
  const agents = runs?.map((run) => run?.agent).filter((name) => typeof name === 'string' && name.trim())
  if (agents?.length) return truncate(agents.join(runs === args.chain ? ' → ' : ', '), LIMITS.summary)
  if (typeof args.agent === 'string' && typeof args.task === 'string' && args.agent.trim()) {
    return truncate(`${args.agent.trim()} · ${args.task.replace(/\s+/g, ' ').trim()}`, LIMITS.summary)
  }
  for (const key of ['command', 'path', 'file_path', 'pattern', 'url', 'query', 'prompt', 'text', 'old_text']) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) {
      return truncate(value.replace(/\s+/g, ' ').trim(), LIMITS.summary)
    }
  }
  return ''
}

/** Content parts of a Pi message → view blocks. Images become placeholders. */
export function contentBlocks(content, role) {
  if (typeof content === 'string') return content ? [{ kind: 'text', text: truncate(role === 'assistant' ? assistantIdentity(content) : content, LIMITS.text) }] : []
  if (!Array.isArray(content)) return []
  const blocks = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if (part.type === 'text') {
      const text = role === 'assistant' ? assistantIdentity(part.text) : part.text
      blocks.push({ kind: 'text', text: truncate(text, role === 'toolResult' ? LIMITS.toolOutput : LIMITS.text) })
    } else if (part.type === 'thinking') {
      if (part.redacted) blocks.push({ kind: 'thinking', text: '', redacted: true })
      else if (part.thinking) blocks.push({ kind: 'thinking', text: truncate(part.thinking, LIMITS.thinking) })
    } else if (part.type === 'toolCall') {
      blocks.push({
        kind: 'toolCall',
        toolCallId: String(part.id ?? ''),
        toolName: String(part.name ?? ''),
        text: truncate(json(part.arguments), LIMITS.toolArgs),
        summary: toolSummary(part.arguments),
        ...(part.argumentsError ? { error: truncate(String(part.argumentsError), LIMITS.summary) } : {}),
      })
    } else if (part.type === 'image') {
      blocks.push({ kind: 'image', text: '', mimeType: typeof part.mimeType === 'string' ? part.mimeType : '' })
    }
  }
  return blocks
}

function usageOf(usage) {
  if (!usage || typeof usage !== 'object') return undefined
  const cost = usage.cost && typeof usage.cost === 'object' ? Number(usage.cost.total) || 0 : 0
  return {
    input: Number(usage.input) || 0,
    output: Number(usage.output) || 0,
    cacheRead: Number(usage.cacheRead) || 0,
    cacheWrite: Number(usage.cacheWrite) || 0,
    totalTokens: Number(usage.totalTokens) || 0,
    cost,
  }
}

function isoTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString()
  if (typeof value === 'string' && value) return value
  return new Date(0).toISOString()
}

/** What the transcript shows for a published Artifact, generated images or a memory change. */
function builtinDetails(message) {
  const details = message.details
  if (!details || typeof details !== 'object' || message.isError) return {}
  if (message.toolName === 'publish_artifact' && details.artifact && typeof details.artifact.url === 'string') {
    const artifact = details.artifact
    return {
      artifact: {
        url: truncate(artifact.url, 2_000), title: truncate(String(artifact.title ?? ''), 200), entry: truncate(String(artifact.entry ?? ''), 300),
        files: Number(artifact.files) || 0, size: Number(artifact.size) || 0, folder: truncate(String(artifact.folder ?? ''), 400),
      },
    }
  }
  if (message.toolName === 'generate_image' && Array.isArray(details.images)) {
    const images = details.images
      .filter((image) => typeof image?.path === 'string')
      .slice(0, 8)
      .map((image) => ({ path: truncate(image.path, 1_000), mimeType: typeof image.mimeType === 'string' ? image.mimeType : '', size: Number(image.size) || 0 }))
    return images.length ? { images } : {}
  }
  if (message.toolName === 'subagent') {
    const subagent = subagentView(details.subagent)
    return subagent ? { subagent } : {}
  }
  if (message.toolName === 'memory' && details.memory && typeof details.memory === 'object') {
    const memory = details.memory
    return {
      memory: {
        scope: memory.scope === 'project' ? 'project' : 'global',
        action: ['add', 'replace', 'remove'].includes(memory.action) ? memory.action : 'add',
        file: truncate(String(memory.file ?? ''), 400),
        text: truncate(String(memory.text ?? ''), 1_000),
        previous: truncate(String(memory.previous ?? ''), 1_000),
      },
    }
  }
  return {}
}

/**
 * One Pi message → a view message, or null for messages the transcript does
 * not show (system prompts and unknown roles).
 */
export function projectMessage(message, id, timestamp) {
  if (!message || typeof message !== 'object') return null
  const time = isoTime(timestamp ?? message.timestamp)
  if (message.role === 'user') {
    return { id, role: 'user', timestamp: time, blocks: contentBlocks(message.content, 'user') }
  }
  if (message.role === 'assistant') {
    const view = {
      id,
      role: 'assistant',
      timestamp: time,
      blocks: contentBlocks(message.content, 'assistant'),
      model: message.provider && message.model ? `${message.provider}/${message.model}` : undefined,
      stopReason: typeof message.stopReason === 'string' ? message.stopReason : undefined,
      usage: usageOf(message.usage),
    }
    if (message.stopReason === 'error' && message.errorMessage) view.error = truncate(String(message.errorMessage), 2_000)
    return view
  }
  if (message.role === 'toolResult') {
    return {
      id,
      role: 'tool',
      timestamp: time,
      blocks: contentBlocks(message.content, 'toolResult'),
      toolCallId: String(message.toolCallId ?? ''),
      toolName: String(message.toolName ?? ''),
      isError: Boolean(message.isError),
      ...(message.toolName === 'edit' && typeof message.details?.patch === 'string'
        ? { patch: truncate(message.details.patch, 64 * 1024) } : {}),
      ...builtinDetails(message),
    }
  }
  return null
}

/** One session entry → a view message (or null for bookkeeping entries). */
export function projectEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  if (entry.type === 'message') return projectMessage(entry.message, entry.id, entry.timestamp)
  if (entry.type === 'compaction') {
    return { id: entry.id, role: 'notice', timestamp: isoTime(entry.timestamp), kind: 'compaction', blocks: [] }
  }
  if (entry.type === 'custom_message' && entry.display) {
    return {
      id: entry.id, role: 'notice', timestamp: isoTime(entry.timestamp), kind: 'custom',
      ...(typeof entry.customType === 'string' && entry.customType ? { source: truncate(entry.customType, 80) } : {}),
      blocks: contentBlocks(entry.content, 'user'),
    }
  }
  // An extension command the user ran from the composer.
  if (entry.type === 'custom' && entry.customType === COMMAND_ENTRY && typeof entry.data?.text === 'string') {
    return { id: entry.id, role: 'notice', timestamp: isoTime(entry.timestamp), kind: 'command', blocks: [{ kind: 'text', text: truncate(entry.data.text, 4_000) }] }
  }
  return null
}

export function projectEntries(entries) {
  const out = []
  for (const entry of entries ?? []) {
    const view = projectEntry(entry)
    if (view) out.push(view)
  }
  return out
}

/** The session's display title: its explicit name, else the first user text. */
export function sessionTitle(name, messages) {
  const explicit = typeof name === 'string' ? name.trim() : ''
  if (explicit) return truncate(explicit, 120)
  for (const message of messages ?? []) {
    if (message.role !== 'user') continue
    const text = message.blocks.filter((block) => block.kind === 'text').map((block) => block.text).join(' ')
    const line = text.replace(/\s+/g, ' ').trim()
    if (line) return line.length > 80 ? `${line.slice(0, 80)}…` : line
  }
  return ''
}

/** A session list row from the SDK's SessionInfo. */
export function projectSessionInfo(info, live) {
  const first = typeof info.firstMessage === 'string' ? info.firstMessage.replace(/\s+/g, ' ').trim() : ''
  const name = typeof info.name === 'string' ? info.name.trim() : ''
  return {
    id: String(info.id),
    path: String(info.path),
    cwd: typeof info.cwd === 'string' ? info.cwd : '',
    title: name || (first.length > 80 ? `${first.slice(0, 80)}…` : first),
    created: isoTime(info.created instanceof Date ? info.created.getTime() : info.created),
    modified: isoTime(info.modified instanceof Date ? info.modified.getTime() : info.modified),
    messageCount: Number(info.messageCount) || 0,
    open: Boolean(live?.open),
    running: Boolean(live?.running),
  }
}

/** Text of a tool's partial result, for the live output of a running tool. */
const SUBAGENT_STATUS = new Set(['pending', 'running', 'done', 'error', 'aborted', 'skipped'])
const SUBAGENT_SOURCES = new Set(['builtin', 'user', 'project'])

/** A subagent run (live or finished) → what the transcript card shows. */
export function subagentView(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.tasks)) return undefined
  const number = (input) => Math.max(0, Number(input) || 0)
  return {
    mode: ['single', 'parallel', 'chain'].includes(value.mode) ? value.mode : 'single',
    tasks: value.tasks.slice(0, 8).map((task) => ({
      agent: truncate(String(task?.agent ?? ''), 64),
      source: SUBAGENT_SOURCES.has(task?.source) ? task.source : 'builtin',
      task: truncate(String(task?.task ?? ''), 2_000),
      status: SUBAGENT_STATUS.has(task?.status) ? task.status : 'pending',
      steps: (Array.isArray(task?.steps) ? task.steps : []).slice(-12).map((step) => ({
        tool: truncate(String(step?.tool ?? ''), 64),
        summary: truncate(String(step?.summary ?? ''), LIMITS.summary),
        status: ['running', 'done', 'error'].includes(step?.status) ? step.status : 'done',
      })),
      stepCount: number(task?.stepCount),
      output: truncate(String(task?.output ?? ''), LIMITS.toolOutput),
      error: truncate(String(task?.error ?? ''), 1_000),
      model: truncate(String(task?.model ?? ''), 200),
      usage: { input: number(task?.usage?.input), output: number(task?.usage?.output), cost: number(task?.usage?.cost), turns: number(task?.usage?.turns) },
    })),
  }
}

export function partialOutput(partialResult) {
  if (!partialResult || typeof partialResult !== 'object') return ''
  const content = Array.isArray(partialResult.content) ? partialResult.content : []
  const text = content.filter((part) => part?.type === 'text').map((part) => part.text).join('')
  return truncate(text, LIMITS.toolOutput)
}
