// The todo list and plan mode (after Pi's todo and plan-mode examples).
//
// todo: the agent keeps a short checklist for multi-step work. Each call sends
// the whole list; the latest result on the task's branch is the current list, so
// branching and going back keep the right list without any other state.
//
// submit_plan: in plan mode the agent can only read. When it has a plan it calls
// this tool; the user approves it (choosing how much the agent may then do
// without asking) or asks for changes. Approving leaves plan mode in the same
// run, and the plan's steps become the todo list.

export const TODO_TOOL = 'todo'
export const PLAN_TOOL = 'submit_plan'
export const TODO_STATUSES = ['pending', 'in_progress', 'done']
/** What the user can choose on a plan: how to carry it out, or what to change. */
export const PLAN_CHOICES = ['ask', 'full', 'refine']

const MAX_ITEMS = 30
const MAX_ITEM = 200
const MAX_SUMMARY = 8_000
const MAX_STEPS = 20
const MAX_FEEDBACK = 4_000

const clip = (value, max) => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export class PlanError extends Error {
  constructor(message) {
    super(message)
    this.code = 'invalid_input'
  }
}

/** A todo list from a tool call or a stored result: at most 30 short items. */
export function normalizeTodos(items) {
  if (!Array.isArray(items)) return null
  const todos = []
  for (const item of items.slice(0, MAX_ITEMS)) {
    const text = clip(typeof item === 'string' ? item : item?.text, MAX_ITEM)
    if (!text) continue
    const status = TODO_STATUSES.includes(item?.status) ? item.status : 'pending'
    todos.push({ text, status })
  }
  return todos
}

const SYMBOL = { pending: '[ ]', in_progress: '[~]', done: '[x]' }

function todoText(items) {
  if (!items.length) return 'Todo list cleared.'
  const done = items.filter((item) => item.status === 'done').length
  const lines = items.map((item, index) => `${SYMBOL[item.status]} ${index + 1}. ${item.text}`)
  return `Todo list updated (${done}/${items.length} done):\n${lines.join('\n')}`
}

export function todoToolDefinition() {
  return {
    name: TODO_TOOL,
    label: 'Todo',
    description: 'Keep a short todo list the user can see while you work. Send the whole list each time: every item with its status. Send an empty list to clear it.',
    promptSnippet: 'Track multi-step work in a todo list the user sees',
    promptGuidelines: [
      'For work with three or more steps, write a todo list with the todo tool first, then keep it current: mark an item in_progress when you start it and done as soon as it is finished. Skip the list for quick, single-step requests.',
    ],
    parameters: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          maxItems: MAX_ITEMS,
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'The step, in a few words.' },
              status: { type: 'string', enum: TODO_STATUSES },
            },
            required: ['text', 'status'],
          },
        },
      },
      required: ['items'],
    },
    executionMode: 'sequential',
    execute: async (_toolCallId, params) => {
      const items = normalizeTodos(params?.items)
      if (!items) throw new PlanError('items must be a list of { text, status }')
      return { content: [{ type: 'text', text: todoText(items) }], details: { todo: { items } } }
    },
  }
}

/** The plan as the user sees it on the approval card. */
export function normalizePlan(params) {
  const summary = typeof params?.summary === 'string' ? params.summary.trim().slice(0, MAX_SUMMARY) : ''
  const steps = (Array.isArray(params?.steps) ? params.steps : []).slice(0, MAX_STEPS).map((step) => clip(step, MAX_ITEM)).filter(Boolean)
  return { summary, steps }
}

/**
 * `beginReview` enforces plan mode before `questions` shows the approval card.
 * `approve(mode)` switches to the selected execution mode and reports success.
 */
export function planToolDefinition({ questions, beginReview, approve }) {
  return {
    name: PLAN_TOOL,
    label: 'Plan',
    description: 'Present your plan to the user for approval. Call it once you understand the task well enough to plan it; the user approves it or asks for changes.',
    promptSnippet: 'Submit your plan for the user to approve (plan mode)',
    promptGuidelines: [
      'You are in plan mode: you can read and search files but not change anything. Investigate first, then call submit_plan with a short summary and the concrete steps. Do not ask for permission to edit files or try to work around plan mode.',
      'After the user approves a plan you can make changes: follow its steps in order and keep the todo list current.',
    ],
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'The plan in Markdown: the approach, the files involved and anything the user should know. Keep it short.' },
        steps: { type: 'array', maxItems: MAX_STEPS, items: { type: 'string' }, description: 'The steps to carry out, in order, a few words each.' },
      },
      required: ['summary', 'steps'],
    },
    executionMode: 'sequential',
    execute: async (_toolCallId, params, signal) => {
      const plan = normalizePlan(params)
      if (!plan.steps.length) throw new PlanError('A plan needs at least one step.')
      if (!signal?.aborted) beginReview()
      const [answer] = await questions.ask([{
        kind: 'plan', question: plan.steps[0], header: '', multiSelect: false, allowText: true, maxText: MAX_FEEDBACK,
        options: PLAN_CHOICES.map((label) => ({ label, description: '' })),
      }], signal, { source: 'plan', plan }) ?? []
      if (signal?.aborted) {
        return { content: [{ type: 'text', text: 'The plan was not reviewed because the task was stopped.' }], details: { plan: { ...plan, decision: 'stopped', feedback: '' } } }
      }
      const choice = answer?.selected?.[0]
      const feedback = (answer?.text ?? '').trim()
      if (choice === 'ask' || choice === 'full') {
        if (!approve(choice)) throw new Error('The plan was approved, but the session could not switch to the selected execution mode.')
        const items = plan.steps.map((text, index) => ({ text, status: index === 0 ? 'in_progress' : 'pending' }))
        const note = feedback ? `\n\nThe user added:\n${feedback}` : ''
        return {
          content: [{ type: 'text', text: `The user approved the plan. Plan mode is off (${choice === 'full' ? 'full access' : 'changes ask for approval'}), so you can now make changes. Carry out the steps in order, starting with step 1, and keep the todo list current — it now holds the plan's steps.${note}` }],
          details: { plan: { ...plan, decision: 'approved', mode: choice, feedback }, todo: { items } },
        }
      }
      if (choice === 'refine' || feedback) {
        return {
          content: [{ type: 'text', text: `The user wants changes before you start. Stay in plan mode, look into anything you need, and submit a revised plan.\n\nThe user said:\n${feedback || '(no details — ask what to change)'}` }],
          details: { plan: { ...plan, decision: 'refine', feedback } },
        }
      }
      return {
        content: [{ type: 'text', text: 'The user closed the plan without approving it. Stay in plan mode and wait for their next message.' }],
        details: { plan: { ...plan, decision: 'dismissed', feedback: '' } },
      }
    },
  }
}
