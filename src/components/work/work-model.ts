import type { WorkBlock, WorkCommand, WorkMessage, WorkModel, WorkStreamTool, WorkSubagentUsage, WorkTodo, WorkUsage } from '@/lib/desktop-agent'
import { isAccountModel } from '@/lib/work-account-state'

// Pure helpers shared by the work-mode components (kept apart so the
// component modules export components only).

export function modelKey(model: Pick<WorkModel, 'provider' | 'id'> | null | undefined): string {
  return model ? `${model.provider}/${model.id}` : ''
}

export interface WorkTurn {
  key: string
  user: WorkMessage | null
  /** An extension command the user ran (a turn of its own, without a model reply). */
  command?: WorkMessage
  additions: WorkMessage[]
  assistantsBeforeAddition?: number
  assistants: WorkMessage[]
  results: Record<string, WorkMessage>
  notices: WorkMessage[]
}

/**
 * The todo list to show above the composer: the latest todo (or approved plan)
 * result on the branch. A list with work left stays; a finished one shows only
 * while the turn that wrote it is still running.
 */
export function visibleTodo(messages: readonly WorkMessage[], running: boolean): WorkTodo | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role === 'user' && !message.steering) {
      // Older lists only show while unfinished.
      for (let older = index - 1; older >= 0; older--) {
        const todo = messages[older].role === 'tool' && !messages[older].isError ? messages[older].todo : undefined
        if (todo) return todo.items.some((item) => item.status !== 'done') ? todo : null
      }
      return null
    }
    const todo = message.role === 'tool' && !message.isError ? message.todo : undefined
    if (todo) {
      if (!todo.items.length) return null
      return running || todo.items.some((item) => item.status !== 'done') ? todo : null
    }
  }
  return null
}

/** Group a transcript into turns: one user message and everything that answers it. */
export function buildTurns(messages: WorkMessage[]): WorkTurn[] {
  const turns: WorkTurn[] = []
  let current: WorkTurn | null = null
  for (const message of messages) {
    if (message.role === 'user') {
      if (message.steering && current?.user) {
        current.additions.push(message)
        current.assistantsBeforeAddition = current.assistants.length
        continue
      }
      current = { key: message.id, user: message, additions: [], assistants: [], results: {}, notices: [] }
      turns.push(current)
      continue
    }
    if (message.role === 'notice' && message.kind === 'command') {
      current = { key: message.id, user: null, command: message, additions: [], assistants: [], results: {}, notices: [] }
      turns.push(current)
      continue
    }
    if (!current) {
      current = { key: `lead-${message.id}`, user: null, additions: [], assistants: [], results: {}, notices: [] }
      turns.push(current)
    }
    if (message.role === 'assistant') current.assistants.push(message)
    else if (message.role === 'tool' && message.toolCallId) current.results[message.toolCallId] = message
    else if (message.role === 'notice') current.notices.push(message)
  }
  return turns
}

export type WorkStep =
  | { type: 'thinking'; key: string; block: WorkBlock }
  | { type: 'text'; key: string; block: WorkBlock }
  | { type: 'tool'; key: string; block: WorkBlock }

/**
 * Split a turn into its process (thinking, tool calls, narration between
 * tools) and the answer: the last assistant message, when it calls no tool.
 */
export function splitTurn(turn: WorkTurn, live: WorkMessage | null): { steps: WorkStep[]; answer: WorkMessage | null } {
  const assistants = live ? [...turn.assistants, live] : turn.assistants
  const last = assistants.at(-1)
  const answer = last && assistants.length > (turn.assistantsBeforeAddition ?? 0) && !last.blocks.some((block) => block.kind === 'toolCall') ? last : null
  const steps: WorkStep[] = []
  for (const message of assistants) {
    message.blocks.forEach((block, index) => {
      const key = `${message.id}:${index}`
      if (block.kind === 'thinking') steps.push({ type: 'thinking', key, block })
      else if (block.kind === 'toolCall') steps.push({ type: 'tool', key, block })
      else if (block.kind === 'text' && message !== answer && block.text.trim()) steps.push({ type: 'text', key, block })
    })
  }
  return { steps, answer }
}

// Failures to reach the model's server, from Node, the provider SDKs and Chromium.
const CONNECTION_ERROR = /UND_ERR_(CONNECT_TIMEOUT|SOCKET|HEADERS_TIMEOUT)|Connect Timeout Error|\bE(CONNREFUSED|CONNRESET|NOTFOUND|TIMEDOUT|AI_AGAIN|NETUNREACH|HOSTUNREACH)\b|\bnet::ERR_|^(fetch failed|Connection error\.?|Request timed out\.?|socket hang up)/i

/** Whether a turn's error says the server could not be reached (rather than what the model or tool reported). */
export function isConnectionError(error: string | null | undefined) {
  return Boolean(error && CONNECTION_ERROR.test(error.trim()))
}

export interface TurnUsage {
  tokens: number
  /** Prompt tokens sent fresh, without the cached part. */
  input: number
  /** Prompt tokens read from and written to the provider's prompt cache. */
  cacheRead: number
  cacheWrite: number
  /** Generated tokens. */
  output: number
  /** Model calls in the turn (a call per tool round). */
  calls: number
  /** Credits charged by the Aivory account (the usage cost of account-model calls). */
  credits: number
  /** Whether any call in the turn used an account model. */
  account: boolean
}

export function turnUsage(
  assistants: WorkMessage[], live: WorkMessage | null, results: Record<string, WorkMessage> = {},
  toolOf?: (block: WorkBlock) => WorkStreamTool | undefined,
): TurnUsage {
  const usage: TurnUsage = { tokens: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 0, credits: 0, account: false }
  const add = (model: string | undefined, recorded: Partial<WorkUsage> = {}, calls: number) => {
    const { input = 0, output = 0, cacheRead = 0, cacheWrite = 0, totalTokens = input + output + cacheRead + cacheWrite, cost = 0 } = recorded
    usage.calls += calls
    usage.tokens += totalTokens
    usage.input += input
    usage.cacheRead += cacheRead
    usage.cacheWrite += cacheWrite
    usage.output += output
    if (isAccountModel(model)) {
      usage.account = true
      usage.credits += cost
    }
  }
  const subagents = new Map<string, WorkSubagentUsage[]>()
  for (const [id, result] of Object.entries(results)) {
    if (result.subagent) subagents.set(id, result.subagent.tasks)
    for (const [childId, tasks] of Object.entries(result.nestedSubagentUsage ?? {})) subagents.set(childId, tasks)
  }
  for (const message of live ? [...assistants, live] : assistants) {
    add(message.model, message.usage, message.usage ? 1 : 0)
    for (const block of message.blocks) {
      if (block.kind !== 'toolCall' || !block.toolCallId) continue
      const tool = toolOf?.(block)
      // A live snapshot can coexist with the stored result for the same call.
      if (tool?.subagent && !subagents.has(block.toolCallId)) subagents.set(block.toolCallId, tool.subagent.tasks)
      if (!results[block.toolCallId]?.nestedSubagentUsage) {
        for (const [id, tasks] of Object.entries(tool?.nestedSubagentUsage ?? {})) subagents.set(id, tasks)
      }
    }
  }
  for (const tasks of subagents.values()) {
    for (const { model, usage: recorded } of tasks) {
      if (recorded.turns > 0) add(model, recorded, recorded.turns)
    }
  }
  return usage
}

/** Commands whose name contains the typed text, those starting with it first (at most eight). */
export function matchCommands(commands: readonly WorkCommand[], query: string): WorkCommand[] {
  const typed = query.toLowerCase()
  return commands
    .filter(({ name }) => name.toLowerCase().includes(typed))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(typed)) - Number(!b.name.toLowerCase().startsWith(typed)))
    .slice(0, 8)
}
