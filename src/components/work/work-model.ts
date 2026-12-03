import type { WorkBlock, WorkMessage, WorkModel, WorkThinkingLevel } from '@/lib/desktop-agent'

// Pure helpers shared by the work-mode components (kept apart so the
// component modules export components only).

export function modelKey(model: Pick<WorkModel, 'provider' | 'id'> | null | undefined): string {
  return model ? `${model.provider}/${model.id}` : ''
}

export const DEFAULT_THINKING_LEVELS: WorkThinkingLevel[] = ['off', 'low', 'medium', 'high']

export interface WorkTurn {
  key: string
  user: WorkMessage | null
  assistants: WorkMessage[]
  results: Record<string, WorkMessage>
  notices: WorkMessage[]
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
