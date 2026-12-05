import type { WorkBlock, WorkCommand, WorkMessage, WorkModel, WorkTodo } from '@/lib/desktop-agent'
import { ACCOUNT_PROVIDER } from '@/lib/work-account-state'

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
    if (message.role === 'user') {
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
      current = { key: message.id, user: message, assistants: [], results: {}, notices: [] }
      turns.push(current)
      continue
    }
    if (message.role === 'notice' && message.kind === 'command') {
      current = { key: message.id, user: null, command: message, assistants: [], results: {}, notices: [] }
      turns.push(current)
      continue
    }
    if (!current) {
      current = { key: `lead-${message.id}`, user: null, assistants: [], results: {}, notices: [] }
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
  const answer = last && !last.blocks.some((block) => block.kind === 'toolCall') ? last : null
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

export interface TurnUsage {
  tokens: number
  /** Prompt tokens (cache reads and writes included) and generated tokens. */
  input: number
  output: number
  /** Credits charged by the Aivory account (the usage cost of account-model calls). */
  credits: number
  /** Whether any call in the turn used an account model. */
  account: boolean
}

/** Tokens and account credits used by a turn so far, the streaming call included. */
export function turnUsage(assistants: WorkMessage[], live: WorkMessage | null): TurnUsage {
  const usage: TurnUsage = { tokens: 0, input: 0, output: 0, credits: 0, account: false }
  for (const message of live ? [...assistants, live] : assistants) {
    usage.tokens += message.usage?.totalTokens ?? 0
    usage.input += (message.usage?.input ?? 0) + (message.usage?.cacheRead ?? 0) + (message.usage?.cacheWrite ?? 0)
    usage.output += message.usage?.output ?? 0
    if (message.model?.startsWith(`${ACCOUNT_PROVIDER}/`)) {
      usage.account = true
      usage.credits += message.usage?.cost ?? 0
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
