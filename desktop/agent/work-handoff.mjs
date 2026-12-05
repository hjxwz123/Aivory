/**
 * Handoff: a new task that starts from a summary of this one, written by the
 * model for a goal the user gives, instead of the whole (or a compacted)
 * conversation. Follows Pi's handoff example: the summary becomes the new
 * task's draft for the user to review before sending.
 */

export const HANDOFF_PROMPT = `You are a context transfer assistant. Given a conversation history and the user's goal for a new thread, generate a focused prompt that:

1. Summarizes relevant context from the conversation (decisions made, approaches taken, key findings)
2. Lists any relevant files that were discussed or modified
3. Clearly states the next task based on the user's goal
4. Is self-contained - the new thread should be able to proceed without the old conversation

Format your response as a prompt the user can send to start the new thread. Be concise but include all necessary context. Do not include any preamble like "Here's the prompt" - just output the prompt itself. Write in the language the user used in the conversation.

Example output format:
## Context
We've been working on X. Key decisions:
- Decision 1
- Decision 2

Files involved:
- path/to/file1.ts
- path/to/file2.ts

## Task
[Clear description of what to do next based on user's goal]`

/** Keeps the newest part of a long conversation. */
const MAX_CONVERSATION = 240_000

function entryMessage(entry) {
  if (entry.type === 'message') return entry.message
  if (entry.type === 'compaction') {
    return { role: 'compactionSummary', summary: entry.summary, tokensBefore: entry.tokensBefore, timestamp: Date.parse(entry.timestamp) || 0 }
  }
  return undefined
}

/** The branch as the model last saw it: after the latest compaction, its summary and the entries it kept. */
export function handoffMessages(branch) {
  let index = -1
  for (let i = branch.length - 1; i >= 0; i--) {
    if (branch[i].type === 'compaction') { index = i; break }
  }
  if (index < 0) return branch.map(entryMessage).filter(Boolean)
  const compaction = branch[index]
  const kept = branch.findIndex((entry) => entry.id === compaction.firstKeptEntryId)
  return [compaction, ...(kept >= 0 ? branch.slice(kept, index) : []), ...branch.slice(index + 1)].map(entryMessage).filter(Boolean)
}

/** The request that asks the model for the handoff prompt, or null when there is nothing to hand off. */
export function handoffRequest(sdk, branch, goal) {
  const messages = handoffMessages(branch)
  if (!messages.length) return null
  let conversation = sdk.serializeConversation(sdk.convertToLlm(messages))
  if (conversation.length > MAX_CONVERSATION) conversation = `[Earlier conversation omitted]\n\n${conversation.slice(-MAX_CONVERSATION)}`
  return {
    systemPrompt: HANDOFF_PROMPT,
    messages: [{
      role: 'user',
      content: [{ type: 'text', text: `## Conversation History\n\n${conversation}\n\n## User's Goal for New Thread\n\n${goal}` }],
      timestamp: Date.now(),
    }],
  }
}

/** The text of a completed response. */
export function responseText(response) {
  return (response?.content ?? []).filter((block) => block?.type === 'text').map((block) => block.text).join('\n').trim()
}
