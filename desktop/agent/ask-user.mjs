import { randomUUID } from 'node:crypto'

export const ASK_USER_TOOL = 'ask_user'
const MAX_QUESTIONS = 3
const MAX_OPTIONS = 6
const MAX_ANSWER_TEXT = 4_000

const clip = (value, max) => {
  const text = typeof value === 'string' ? value.trim() : ''
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** The model's arguments → at most three questions with up to six labelled options. */
export function normalizeQuestions(params) {
  const list = Array.isArray(params?.questions) ? params.questions : []
  return list.slice(0, MAX_QUESTIONS).map((item) => ({
    question: clip(item?.question, 1_000),
    header: clip(item?.header, 24),
    multiSelect: item?.multiSelect === true,
    options: (Array.isArray(item?.options) ? item.options : []).slice(0, MAX_OPTIONS)
      .map((option) => ({ label: clip(option?.label, 120), description: clip(option?.description, 300) }))
      .filter((option, index, all) => option.label && all.findIndex(({ label }) => label === option.label) === index),
  })).filter((item) => item.question)
}

/** Validates the user's answers against the questions; null when they do not fit. */
export function normalizeAnswers(questions, answers) {
  if (!Array.isArray(answers) || answers.length !== questions.length) return null
  const result = []
  for (const [index, question] of questions.entries()) {
    const answer = answers[index]
    if (!answer || typeof answer !== 'object') return null
    const selected = Array.isArray(answer.selected) ? answer.selected : []
    if (selected.some((label) => typeof label !== 'string' || !question.options.some((option) => option.label === label))) return null
    if (!question.multiSelect && selected.length > 1) return null
    if (answer.text !== undefined && typeof answer.text !== 'string') return null
    // An extension's editor keeps its text as written; other answers are trimmed.
    const raw = answer.text ?? ''
    const text = (question.kind === 'editor' ? raw : raw.trim()).slice(0, question.maxText ?? MAX_ANSWER_TEXT)
    if (question.allowText === false && text.trim()) return null
    if (question.kind === 'input' || question.kind === 'editor') {
      if (selected.length) return null
      // An empty input is a valid answer to an extension; cancelling is dismissing.
      result.push({ selected: [], text })
      continue
    }
    if (!selected.length && !text) return null
    result.push({ selected: [...new Set(selected)], text })
  }
  return result
}

export function formatAnswers(questions, answers) {
  if (!answers) {
    return 'The user dismissed the question without answering. Continue with your best judgment, and ask again only if the task is truly blocked.'
  }
  const lines = ['The user answered:']
  questions.forEach((question, index) => {
    const { selected, text } = answers[index]
    const parts = [...selected, ...(text ? [text] : [])]
    lines.push(`${index + 1}. ${question.question}`, `   → ${parts.join('; ')}`)
  })
  return lines.join('\n')
}

/**
 * Questions the agent is waiting on, one runtime each. The tool call stays
 * open until the user answers, dismisses, or the run stops.
 */
export class UserQuestions {
  #pending = new Map()

  constructor(notify) {
    this.notify = notify
  }

  get requests() {
    return [...this.#pending.values()].map(({ request }) => request)
  }

  /** `extra` marks where the question comes from (`source: 'extension'` for an extension's dialog). */
  ask(questions, signal, extra = {}) {
    if (signal?.aborted) return Promise.resolve(null)
    const request = { id: randomUUID(), questions, ...extra }
    return new Promise((resolve) => {
      const finish = (answers) => {
        if (!this.#pending.delete(request.id)) return
        signal?.removeEventListener('abort', onAbort)
        resolve(answers)
        this.notify()
      }
      const onAbort = () => finish(null)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.#pending.set(request.id, { request, finish })
      this.notify()
    })
  }

  /** `answers` null dismisses; otherwise one answer per question. */
  answer(id, answers) {
    const pending = this.#pending.get(id)
    if (!pending) return 'expired'
    if (answers === null) {
      pending.finish(null)
      return 'ok'
    }
    const normalized = normalizeAnswers(pending.request.questions, answers)
    if (!normalized) return 'invalid'
    pending.finish(normalized)
    return 'ok'
  }

  stop() {
    for (const { finish } of [...this.#pending.values()]) finish(null)
  }
}

const QUESTION_SCHEMA = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      minItems: 1,
      maxItems: MAX_QUESTIONS,
      description: 'One to three questions, asked together.',
      items: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The full question, ending with a question mark.' },
          header: { type: 'string', description: 'A very short label for the question, such as "Framework".' },
          options: {
            type: 'array',
            maxItems: MAX_OPTIONS,
            description: 'Two to four distinct choices when possible. The user can always write their own answer instead.',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string', description: 'The choice, in a few words.' },
                description: { type: 'string', description: 'What choosing it means.' },
              },
              required: ['label'],
            },
          },
          multiSelect: { type: 'boolean', description: 'Whether several options may be chosen.' },
        },
        required: ['question'],
      },
    },
  },
  required: ['questions'],
}

/** The `ask_user` tool for one runtime; `questions` is that runtime's UserQuestions. */
export function askUserTool(getQuestions) {
  return {
    name: ASK_USER_TOOL,
    label: 'Ask the user',
    description: 'Ask the user one to three short questions and wait for the answers. Use it only when a decision that belongs to the user blocks the task: unclear requirements, a preference, or a choice between approaches. Offer concrete options when you can. Do not use it to ask permission for a tool call; tool approval is handled separately.',
    promptSnippet: 'Ask the user a question with options and wait for the answer',
    parameters: QUESTION_SCHEMA,
    executionMode: 'sequential',
    async execute(_toolCallId, params, signal) {
      const questions = normalizeQuestions(params)
      if (!questions.length) throw new Error('Ask at least one question.')
      const answers = await getQuestions().ask(questions, signal)
      return { content: [{ type: 'text', text: formatAnswers(questions, answers) }], details: { questions, answers } }
    },
  }
}
