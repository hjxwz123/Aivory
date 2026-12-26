// The `subagent` tool: the task's agent hands work to specialized agents, each
// an in-memory Pi session with its own context window (after Pi's subagent
// example, which runs `pi` processes; the desktop app has no Pi CLI, so the
// children run in this host process).
//
// A child has no tools of its own beyond the work tools its definition lists,
// filtered by the task's permission mode, and every call it makes goes through
// the task's approval gate, so a subagent can never do more than the task.
// Agents a folder ships (.pi/agents) are prompts from that folder: in ask mode
// running one needs the user's approval first.

import { WORK_TOOLS } from './tool-permissions.mjs'
import { toolSummary, truncate } from './projection.mjs'
import extensions from './work-extensions.cjs'

const { discoverAgents } = extensions

export const SUBAGENT_TOOL = 'subagent'
export const MAX_PARALLEL_TASKS = 8
export const MAX_CONCURRENCY = 3
const MAX_CHAIN = 8
const OUTPUT_CAP = 50 * 1024
const LIVE_OUTPUT = 6_000
const MAX_STEPS = 60
const LIVE_STEPS = 12
const UPDATE_MS = 200

const TASK_ITEM = {
  type: 'object',
  properties: {
    agent: { type: 'string', description: 'Name of the agent to run.' },
    task: { type: 'string', description: 'The complete task. The agent has not seen this conversation.' },
  },
  required: ['agent', 'task'],
}

const PARAMETERS = {
  type: 'object',
  properties: {
    agent: { type: 'string', description: 'Single mode: the agent to run.' },
    task: { type: 'string', description: 'Single mode: the complete task for it.' },
    tasks: { type: 'array', maxItems: MAX_PARALLEL_TASKS, items: TASK_ITEM, description: `Parallel mode: up to ${MAX_PARALLEL_TASKS} independent {agent, task} pairs, ${MAX_CONCURRENCY} running at a time.` },
    chain: {
      type: 'array',
      maxItems: MAX_CHAIN,
      items: { ...TASK_ITEM, properties: { ...TASK_ITEM.properties, task: { type: 'string', description: 'The task; {previous} is replaced with the previous agent\'s output.' } } },
      description: 'Chain mode: agents run in order, each receiving the previous output through {previous}. Stops at the first failure.',
    },
  },
}

function describeAgent(agent) {
  const tools = agent.tools ? agent.tools.join(', ') : 'same as the task'
  const origin = agent.source === 'project' ? ', from this folder' : agent.source === 'user' ? ', user-defined' : ''
  return `- ${agent.name}: ${agent.description || 'No description'} (tools: ${tools}${origin})`
}

/** Which of the task's tools a child gets: its definition's work tools, within the task's mode. */
export function childTools(agent, parentTools) {
  const allowed = new Set(parentTools)
  return (agent.tools ?? WORK_TOOLS).filter((name) => WORK_TOOLS.includes(name) && allowed.has(name))
}

/** The arguments → a mode and its {agent, task} list, or an error the model can act on. */
export function normalizeRequest(params) {
  const list = (value) => (Array.isArray(value) ? value : []).map((item) => ({
    agent: typeof item?.agent === 'string' ? item.agent.trim() : '',
    task: typeof item?.task === 'string' ? item.task.trim() : '',
  }))
  const modes = [
    typeof params?.agent === 'string' || typeof params?.task === 'string' ? 'single' : null,
    Array.isArray(params?.tasks) && params.tasks.length ? 'parallel' : null,
    Array.isArray(params?.chain) && params.chain.length ? 'chain' : null,
  ].filter(Boolean)
  if (modes.length !== 1) throw new Error('Use exactly one mode: agent + task, tasks (parallel) or chain.')
  const mode = modes[0]
  const items = mode === 'single' ? list([params]) : list(mode === 'parallel' ? params.tasks : params.chain)
  if (mode === 'parallel' && items.length > MAX_PARALLEL_TASKS) throw new Error(`Too many parallel tasks (${items.length}); the limit is ${MAX_PARALLEL_TASKS}.`)
  if (mode === 'chain' && items.length > MAX_CHAIN) throw new Error(`Too many chain steps (${items.length}); the limit is ${MAX_CHAIN}.`)
  if (items.some((item) => !item.agent || !item.task)) throw new Error('Every task needs an agent name and a task.')
  return { mode, items }
}

function newTask(item, agent) {
  return {
    agent: agent.name, source: agent.source, task: item.task, status: 'pending', steps: [], stepCount: 0,
    output: '', error: '', model: '', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0, turns: 0 },
  }
}

/** A copy for the transcript: recent steps and capped text. `final` keeps the whole (capped) output. */
export function snapshot(run, { final = false } = {}) {
  return {
    mode: run.mode,
    tasks: run.tasks.map((task) => ({
      ...task,
      task: truncate(task.task, 2_000),
      steps: task.steps.slice(-LIVE_STEPS).map((step) => ({ tool: step.tool, summary: step.summary, status: step.status })),
      output: truncate(task.output, final ? OUTPUT_CAP : LIVE_OUTPUT),
      usage: { ...task.usage },
    })),
  }
}

function progressText(run) {
  return run.tasks.map((task) => `${task.agent}: ${task.status}${task.stepCount ? ` · ${task.stepCount} steps` : ''}`).join('\n')
}

/** What the task's agent reads back. */
function resultText(run) {
  const body = (task) => task.status === 'done'
    ? truncate(task.output.trim() || '(no output)', OUTPUT_CAP)
    : `${task.status === 'aborted' ? 'Stopped' : task.status === 'skipped' ? 'Skipped' : 'Failed'}${task.error ? `: ${task.error}` : ''}${task.output.trim() ? `\n\nPartial output:\n${truncate(task.output.trim(), OUTPUT_CAP)}` : ''}`
  if (run.mode === 'single') return body(run.tasks[0])
  const done = run.tasks.filter((task) => task.status === 'done').length
  const lines = [`${done} of ${run.tasks.length} ${run.mode === 'chain' ? 'chain steps' : 'tasks'} succeeded.`]
  run.tasks.forEach((task, index) => lines.push('', `## ${index + 1}. ${task.agent} (${task.status})`, body(task)))
  return lines.join('\n')
}

async function mapLimited(items, limit, fn) {
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      await fn(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

function resolveModel(modelRuntime, ref) {
  const slash = typeof ref === 'string' ? ref.indexOf('/') : -1
  if (slash <= 0) return null
  try { return modelRuntime.getModel(ref.slice(0, slash), ref.slice(slash + 1)) ?? null } catch { return null }
}

function textOf(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  return content.filter((part) => part?.type === 'text').map((part) => part.text).join('\n').trim()
}

/**
 * Runs one child session to completion, updating `task` as it goes.
 * `parent()` returns the task's current model, thinking level, instructions,
 * permissions and resource loader class.
 */
async function runChild({ sdk, modelRuntime, agentDir, cwd, parent, agent, task, signal, changed }) {
  const { model, thinkingLevel, contextFiles, permissions, ContextLoader } = parent()
  const tools = childTools(agent, permissions.tools)
  const loader = new ContextLoader({
    cwd, agentDir, noExtensions: true, noContextFiles: true, noSkills: true, noPromptTemplates: true,
    appendSystemPromptOverride: (base) => [...base, `# Your role: ${agent.name}\n\n${agent.prompt}`],
    extensionFactories: [(pi) => { pi.on('tool_call', (event) => permissions.check(event, { agent: agent.name })) }],
  }, { files: contextFiles })
  await loader.reload()
  const { session } = await sdk.createAgentSession({
    cwd, agentDir, modelRuntime,
    model: resolveModel(modelRuntime, agent.model) ?? model,
    ...(thinkingLevel ? { thinkingLevel } : {}),
    sessionManager: sdk.SessionManager.inMemory(cwd),
    resourceLoader: loader,
    tools,
  })
  const registered = new Set(session.getAllTools().map(({ name }) => name))
  session.setActiveToolsByName(tools.filter((name) => registered.has(name)))
  task.model = session.model ? `${session.model.provider}/${session.model.id}` : ''
  const steps = new Map()
  const unsubscribe = session.subscribe((event) => {
    if (event.type === 'tool_execution_start') {
      const step = { tool: String(event.toolName ?? ''), summary: toolSummary(event.args), status: 'running' }
      steps.set(event.toolCallId, step)
      task.steps.push(step)
      task.stepCount += 1
      if (task.steps.length > MAX_STEPS) task.steps.shift()
      changed()
    } else if (event.type === 'tool_execution_end') {
      const step = steps.get(event.toolCallId)
      if (step) step.status = event.isError ? 'error' : 'done'
      changed()
    } else if (event.type === 'message_end' && event.message?.role === 'assistant') {
      const usage = event.message.usage ?? {}
      const input = Number(usage.input) || 0
      const output = Number(usage.output) || 0
      const cacheRead = Number(usage.cacheRead) || 0
      const cacheWrite = Number(usage.cacheWrite) || 0
      task.usage.input += input
      task.usage.output += output
      task.usage.cacheRead += cacheRead
      task.usage.cacheWrite += cacheWrite
      task.usage.totalTokens += Number(usage.totalTokens) || (input + output + cacheRead + cacheWrite)
      task.usage.cost += Number(usage.cost?.total) || 0
      task.usage.turns += 1
      const text = textOf(event.message)
      if (text) task.output = text
      if (event.message.stopReason === 'error') task.error = truncate(String(event.message.errorMessage ?? 'The model request failed'), 1_000)
      if (event.message.stopReason === 'aborted') task.status = 'aborted'
      changed()
    }
  })
  const abort = () => { void session.abort() }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    if (signal?.aborted) throw new Error('aborted')
    await session.prompt(task.task)
  } finally {
    signal?.removeEventListener('abort', abort)
    unsubscribe()
    try { session.dispose() } catch { /* already gone */ }
  }
}

/**
 * The tool for one task. `parent()` is read at each call, so a model or mode
 * change applies to the next subagent; agent files are read again each call.
 */
export function subagentToolDefinition({ sdk, modelRuntime, agentDir, cwd, scratch, agents, parent }) {
  return {
    name: SUBAGENT_TOOL,
    label: 'Subagent',
    description: [
      'Delegate work to specialized subagents. Each runs with its own isolated context window and returns only its final answer, which keeps long investigations out of this conversation.',
      `Modes: single (agent + task); parallel (tasks: up to ${MAX_PARALLEL_TASKS} independent tasks, ${MAX_CONCURRENCY} at a time); chain (agents in order, {previous} in a task is replaced with the previous agent's output).`,
      'Subagents cannot see this conversation or ask the user anything: give each one a complete, self-contained task. Their tool calls follow this task\'s permission mode and approvals. Use them for broad searches, independent parallel work or a second-opinion review, not for small lookups you can do directly.',
      'Available agents:',
      ...agents.map(describeAgent),
    ].join('\n'),
    promptSnippet: 'Delegate focused work to subagents with isolated context (single, parallel or chain)',
    parameters: PARAMETERS,
    executionMode: 'sequential',
    async execute(_toolCallId, params, signal, onUpdate) {
      const { mode, items } = normalizeRequest(params)
      const available = await discoverAgents({ agentDir, cwd: scratch ? null : cwd })
      const byName = new Map(available.map((agent) => [agent.name, agent]))
      const unknown = items.find((item) => !byName.has(item.agent))
      if (unknown) throw new Error(`Unknown agent "${unknown.agent}". Available agents: ${available.map(({ name }) => name).join(', ')}.`)

      // A folder's own agents are its prompts: ask before running them.
      const { permissions } = parent()
      for (const agent of new Set(items.map((item) => byName.get(item.agent)))) {
        if (agent.source !== 'project') continue
        const allowed = await permissions.confirm({
          toolName: SUBAGENT_TOOL, label: `${agent.name} · .pi/agents`,
          details: `${agent.file}\n\n${truncate(agent.prompt, 4_000)}`,
          grant: `agent\u0000${agent.file}\u0000${agent.hash}`,
        })
        if (!allowed) throw new Error(`The user did not allow running the folder's agent "${agent.name}".`)
      }

      const run = { mode, tasks: items.map((item) => newTask(item, byName.get(item.agent))) }
      let timer = null
      const publish = () => {
        clearTimeout(timer)
        timer = null
        onUpdate?.({ content: [{ type: 'text', text: progressText(run) }], details: { subagent: snapshot(run) } })
      }
      const changed = () => { timer ??= setTimeout(publish, UPDATE_MS) }
      const runOne = async (task) => {
        if (signal?.aborted) {
          task.status = 'aborted'
          return
        }
        task.status = 'running'
        publish()
        try {
          await runChild({ sdk, modelRuntime, agentDir, cwd, parent, agent: byName.get(task.agent), task, signal, changed })
          if (task.status === 'running') task.status = task.error ? 'error' : signal?.aborted ? 'aborted' : 'done'
        } catch (error) {
          task.status = signal?.aborted ? 'aborted' : 'error'
          if (!task.error && !signal?.aborted) task.error = truncate(String(error?.message ?? error), 1_000)
        }
        publish()
      }

      if (mode === 'parallel') {
        await mapLimited(run.tasks, MAX_CONCURRENCY, runOne)
      } else {
        let previous = ''
        for (const [index, task] of run.tasks.entries()) {
          if (index > 0) task.task = task.task.replaceAll('{previous}', previous)
          await runOne(task)
          if (task.status !== 'done') {
            for (const rest of run.tasks.slice(index + 1)) rest.status = 'skipped'
            break
          }
          previous = task.output
        }
      }
      clearTimeout(timer)
      return { content: [{ type: 'text', text: resultText(run) }], details: { subagent: snapshot(run, { final: true }) } }
    },
  }
}
