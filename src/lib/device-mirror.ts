/**
 * What a desktop uploads so the web can display its work sessions. The mirror
 * is display-only and capped: long tool output is clipped, image bytes are
 * dropped, and the oldest messages go first when a transcript is too large.
 */
import type {
  WorkApproval,
  WorkBlock,
  WorkContextUsage,
  WorkInterruptedTurn,
  WorkMessage,
  WorkMessageBranches,
  WorkPermission,
  WorkQueue,
  WorkQuestion,
  WorkSessionRow,
  WorkSessionView,
  WorkStream,
  WorkStreamTool,
  WorkThinkingLevel,
} from '@/lib/desktop-agent'
import type { ApiDeviceSessionInput } from '@/api/devices'

/** Stays under the server's 1.5 MiB transcript limit. */
export const MIRROR_MAX_BYTES = 1_400_000
/** Stays under the server's 64 KiB live limit. */
export const LIVE_MAX_BYTES = 60_000

const LIMITS = { text: 20_000, thinking: 4_000, toolCall: 4_000, toolResult: 4_000, patch: 16_000, error: 2_000 }
const PENDING_ID = 'pending-user'

export interface MirrorView {
  sessionId: string
  name: string
  cwd: string
  scratch: boolean
  running: boolean
  readOnly: boolean
  model: { provider: string; id: string; name: string } | null
  thinkingLevel: WorkThinkingLevel | null
  permission: WorkPermission
  contextUsage: WorkContextUsage | null
  messages: WorkMessage[]
  branches?: Record<string, WorkMessageBranches>
  retry?: WorkInterruptedTurn | null
  /** Number of older messages left out to fit the size limit. */
  truncatedBefore?: number
}

export interface MirrorLive {
  running: boolean
  stream: WorkStream
  approvals: Pick<WorkApproval, 'id' | 'toolName'>[]
  /** Questions the agent is waiting on (first question of each), answered on the computer. */
  questions?: string[]
  queue: WorkQueue
}

const encoder = new TextEncoder()
const byteSize = (value: unknown) => encoder.encode(JSON.stringify(value)).length

export function clip(text: string | undefined, max: number): string | undefined {
  if (text == null || text.length <= max) return text
  return `${text.slice(0, max)}\n… [${text.length - max} more characters on the device]`
}

function tail(text: string, max: number): string {
  return text.length <= max ? text : `…${text.slice(-max)}`
}

function mirrorBlock(block: WorkBlock, role: WorkMessage['role']): WorkBlock {
  const { data: _data, ...rest } = block
  const limit = block.kind === 'thinking' ? LIMITS.thinking
    : block.kind === 'toolCall' ? LIMITS.toolCall
      : role === 'tool' ? LIMITS.toolResult : LIMITS.text
  return { ...rest, text: clip(block.text, limit) ?? '', ...(block.error ? { error: clip(block.error, LIMITS.error) } : {}) }
}

export function mirrorMessage(message: WorkMessage): WorkMessage {
  return {
    ...message,
    blocks: message.blocks.map((block) => mirrorBlock(block, message.role)),
    ...(message.patch ? { patch: clip(message.patch, LIMITS.patch) } : {}),
    ...(message.error ? { error: clip(message.error, LIMITS.error) } : {}),
  }
}

export function mirrorView(view: WorkSessionView, maxBytes = MIRROR_MAX_BYTES): MirrorView {
  const messages = view.messages.filter((message) => message.id !== PENDING_ID).map(mirrorMessage)
  const mirror: MirrorView = {
    sessionId: view.sessionId,
    name: view.name,
    cwd: view.cwd,
    scratch: Boolean(view.scratch),
    running: view.running,
    readOnly: view.readOnly,
    model: view.model ? { provider: view.model.provider, id: view.model.id, name: view.model.name } : null,
    thinkingLevel: view.thinkingLevel,
    permission: view.permission ?? 'ask',
    contextUsage: view.contextUsage,
    messages,
    ...(view.branches ? { branches: view.branches } : {}),
    ...(view.retry !== undefined ? { retry: view.retry } : {}),
  }
  if (byteSize(mirror) <= maxBytes) return mirror
  // Drop whole turns from the start until the transcript fits.
  let start = 0
  while (start < messages.length) {
    start = Math.min(messages.length, start + Math.max(1, Math.ceil(messages.length / 10)))
    while (start < messages.length && messages[start].role !== 'user') start++
    const trimmed = { ...mirror, messages: messages.slice(start), truncatedBefore: start }
    if (byteSize(trimmed) <= maxBytes) return trimmed
  }
  return { ...mirror, messages: [], truncatedBefore: messages.length }
}

function streamTools(tools: WorkStream['tools'] | Record<string, WorkStreamTool> | undefined): WorkStreamTool[] {
  if (!tools) return []
  return Array.isArray(tools) ? tools : Object.values(tools)
}

export function mirrorLive(input: {
  running: boolean
  stream?: WorkStream | null
  approvals?: WorkApproval[]
  questions?: WorkQuestion[]
  queue?: WorkQueue
}, maxBytes = LIVE_MAX_BYTES): MirrorLive {
  const tools = streamTools(input.stream?.tools).slice(-20).map((tool) => ({ ...tool, output: tail(tool.output ?? '', 2_000) }))
  const live: MirrorLive = {
    running: input.running,
    stream: { message: input.stream?.message ? mirrorMessage(input.stream.message) : null, tools },
    approvals: (input.approvals ?? []).slice(0, 20).map(({ id, toolName }) => ({ id, toolName })),
    // A plan waiting for approval reads as its steps.
    questions: (input.questions ?? []).slice(0, 5).map(({ questions, plan }) =>
      clip(plan ? plan.steps.map((step, index) => `${index + 1}. ${step}`).join('  ') : questions[0]?.question ?? '', 300) ?? ''),
    queue: {
      steering: (input.queue?.steering ?? []).slice(0, 10).map((text) => tail(text, 400)),
      followUp: (input.queue?.followUp ?? []).slice(0, 10).map((text) => tail(text, 400)),
    },
  }
  for (let limit = 16_000; byteSize(live) > maxBytes && limit >= 500; limit = Math.floor(limit / 2)) {
    const message = live.stream.message
    live.stream = {
      message: message ? { ...message, blocks: message.blocks.map((block) => ({ ...block, text: tail(block.text, limit) })) } : null,
      tools: live.stream.tools.slice(-5).map((tool) => ({ ...tool, output: tail(tool.output, Math.min(limit, 500)) })),
    }
  }
  return live
}

export function workspaceLabel(cwd: string, scratch: boolean | undefined): string {
  if (scratch) return ''
  return cwd.split(/[\\/]+/).filter(Boolean).at(-1) ?? ''
}

export function rowMeta(row: WorkSessionRow): ApiDeviceSessionInput {
  return {
    id: row.id,
    title: row.title,
    workspace: workspaceLabel(row.cwd, row.scratch),
    scratch: Boolean(row.scratch),
    running: row.running,
    message_count: row.messageCount,
    modified_at: Date.parse(row.modified) || 0,
  }
}

export function viewMeta(view: WorkSessionView, modifiedAt: number): ApiDeviceSessionInput {
  return {
    id: view.sessionId,
    title: view.name,
    workspace: workspaceLabel(view.cwd, view.scratch),
    scratch: Boolean(view.scratch),
    running: view.running,
    message_count: view.messages.filter((message) => message.id !== PENDING_ID).length,
    modified_at: modifiedAt,
  }
}
