/**
 * Work mode (desktop only): typed access to the local Pi agent host through
 * the preload bridge (window.aivoryDesktop.agent). The shapes mirror
 * desktop/agent/projection.mjs and desktop/agent/host.mjs.
 *
 * Shared code must gate on the `__AIVORY_DESKTOP_AGENT__` literal rather than
 * import this module, so the web build drops work mode entirely.
 */

import type { LanguageCode } from '@/i18n/language'
import { useWorkspaces } from '@/store/workspaces'

/** plan: reads only, then proposes a plan the user approves (see WorkPlan). */
export type WorkPermission = 'ask' | 'read-only' | 'plan' | 'full'
/** Why a guardrail asks even with full access (see desktop/agent/work-guard.mjs). */
export type WorkRisk = 'delete' | 'git' | 'admin' | 'remote-script' | 'system' | 'permissions' | 'credentials' | 'publish'
  | 'database' | 'secrets' | 'git-internals' | 'dependencies' | 'outside'
export interface WorkApproval {
  id: string
  toolName: string
  details: string
  truncated: boolean
  /** What "allow for this task" covers: this command, all edits in the folder, this connector tool, or this exact call. */
  scope?: 'command' | 'edits' | 'tool' | 'exact'
  /** For a connector tool: the service and tool, such as "腾讯文档 · fetch-doc". */
  label?: string
  /** The subagent making the call, such as "scout". */
  agent?: string
  /** A guardrail flagged the call: it asks even with full access. */
  risk?: WorkRisk
  /** Only "allow once": a risky write is confirmed every time. */
  once?: boolean
}

/** A question the agent asked with its ask_user tool; the run waits for the answer. */
export interface WorkQuestionItem {
  question: string
  header: string
  multiSelect: boolean
  options: { label: string; description: string }[]
  /**
   * An extension's dialog (ctx.ui): a choice, yes/no (options "yes" and "no"),
   * a line of text or a multi-line editor. Absent for the agent's questions.
   */
  kind?: 'select' | 'confirm' | 'input' | 'editor' | 'plan'
  /** Body text under the question (confirm). */
  detail?: string
  placeholder?: string
  /** The editor's starting text. */
  prefill?: string
  /** False when only the options can answer. */
  allowText?: boolean
  maxText?: number
}

export interface WorkQuestion {
  id: string
  questions: WorkQuestionItem[]
  /** Asked by an extension, or a plan to approve (options ask / full / refine), rather than the agent's own question. */
  source?: 'extension' | 'plan'
  plan?: { summary: string; steps: string[] }
}

export type WorkTodoStatus = 'pending' | 'in_progress' | 'done'
export interface WorkTodo {
  items: { text: string; status: WorkTodoStatus }[]
}

/** A plan the agent submitted in plan mode, and what the user decided. */
export interface WorkPlan {
  summary: string
  steps: string[]
  decision: 'approved' | 'refine' | 'dismissed' | 'stopped'
  mode?: 'ask' | 'full'
  feedback: string
}

export type WorkFileChange = { path: string; status: 'added' | 'modified' | 'deleted' }

/** Files put back as they were before a message (`undo`: a restore undone). */
export interface WorkRestore {
  total: number
  files: WorkFileChange[]
  undo: boolean
  undone: boolean
}

/** An open issue of the folder's GitHub repository, for "#" in the composer. */
export interface WorkIssue {
  number: number
  title: string
  labels: string[]
}

export interface WorkIssueList {
  available: boolean
  repo?: string
  reason?: 'not_github' | 'gh_missing' | 'gh_auth' | 'gh_failed' | 'not_found'
  issues: WorkIssue[]
}

/** One answer per question: chosen option labels and/or free text. */
export interface WorkQuestionAnswer {
  selected: string[]
  text?: string
}

/** How the user answered an approval request. */
export interface WorkApprovalDecision {
  allow: boolean
  /** `session` also allows matching calls until the task closes. */
  scope?: 'once' | 'session'
  /** Instructions for the agent when denying. */
  reason?: string
}

export type WorkThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface WorkBlock {
  kind: 'text' | 'thinking' | 'toolCall' | 'image'
  text: string
  toolCallId?: string
  toolName?: string
  summary?: string
  error?: string
  redacted?: boolean
  mimeType?: string
  /** Base64 image data; only on the optimistic copy of a message just sent. */
  data?: string
}

export interface WorkUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
  cost: number
}

export interface WorkMessage {
  id: string
  role: 'user' | 'assistant' | 'tool' | 'notice'
  timestamp: string
  blocks: WorkBlock[]
  /** This user message was added to a task already running. */
  steering?: boolean
  /** Notices: a compaction, an extension command the user ran, or an extension's message (`source` is its type). */
  kind?: 'compaction' | 'custom' | 'command' | 'restore'
  source?: string
  /** User messages: the folder's files were saved before it, so they can be rewound. */
  checkpoint?: boolean
  restore?: WorkRestore
  /** todo and submit_plan results: the list after the call. */
  todo?: WorkTodo
  plan?: WorkPlan
  model?: string
  stopReason?: string
  usage?: WorkUsage
  error?: string
  toolCallId?: string
  toolName?: string
  isError?: boolean
  patch?: string
  /** publish_artifact: the Artifact the tool created. */
  artifact?: WorkArtifact
  /** generate_image: images saved in the workspace (workspace-relative paths). */
  images?: WorkGeneratedImage[]
  /** memory: what the agent saved, changed or removed. */
  memory?: WorkMemoryChange
  /** subagent: the agents that ran and what each returned. */
  subagent?: WorkSubagentRun
  /** Subagent usage from calls made inside another tool, keyed by nested call ID. */
  nestedSubagentUsage?: Record<string, WorkSubagentUsage[]>
  /** codemode: the calls the script made (the last 40). */
  calls?: WorkScriptCall[]
  /** Some calls were left out or did not finish. */
  callsIncomplete?: boolean
}

export type WorkMcpExposure = 'codemode' | 'deferred' | 'direct' | 'hidden'

/** Where an installed skill or connector came from (ModelScope), kept beside it on this computer. */
export interface WorkCatalogOrigin {
  /** ModelScope, or the MCP Registry (remote connectors). */
  source: 'modelscope' | 'registry'
  id: string
  title: string
  /** An https image, or empty. */
  logo: string
  /** Registry connectors: the service's site. */
  url?: string
}

/** A server from the member's own mcp.json. */
export interface WorkMcpLocal {
  name: string
  transport: 'stdio' | 'http'
  command?: string
  url?: string
  description: string
  exposure: WorkMcpExposure
  enabled: boolean
  catalog?: WorkCatalogOrigin
  /**
   * Remote connectors that sign in with an account (OAuth): whether this
   * computer is signed in. Absent for connectors that need no account.
   */
  auth?: WorkMcpAuth
}

export type WorkMcpAuth = 'signed-in' | 'signed-out' | 'signing-in'

/** How a connector sign-in that `mcp.signIn` started ended. */
export interface WorkMcpSignInResult {
  name: string
  status: 'signed-in' | 'cancelled' | 'timeout' | 'failed'
  message?: string
}

export interface WorkMcpView {
  local: WorkMcpLocal[]
  errors: string[]
  file: string
}

export interface WorkSkillEntry {
  name: string
  title: string
  description: string
  descriptions?: Partial<Record<LanguageCode, string>>
  logo?: string
  enabled: boolean
  catalog?: WorkCatalogOrigin
}

export interface WorkSkillView {
  installed: WorkSkillEntry[]
  external: { name: string; description: string; file: string; cwd: string | null }[]
}

export type WorkMarketKind = 'skill' | 'mcp'
/** Where 发现 lists connectors from: every remote connector in the MCP Registry, or ModelScope's community catalog. */
export type WorkMarketSource = 'registry' | 'modelscope'

/** A skill or MCP server in ModelScope's public catalog. */
export interface WorkMarketItem {
  id: string
  name: string
  description: string
  /** An https image, or empty. */
  logo: string
  author: string
  category: string
  /** Skills only. */
  downloads: number
  views: number
  verified?: boolean
  /** Absent: ModelScope. */
  source?: WorkMarketSource
  /** Registry connectors that ask for values (API keys) before they can be added. */
  needsValues?: boolean
  /** The item's page on ModelScope, or a registry connector's site. */
  url: string
}

export interface WorkMarketPage {
  kind: WorkMarketKind
  items: WorkMarketItem[]
  total: number
  page: number
  more: boolean
  /** MCP: ModelScope lists only the first 100 servers; search finds the rest. */
  capped: boolean
  /** Registry: where the next page starts. */
  cursor?: string
  /** Registry: it could not be reached, so only the connectors shipped with the app are listed. */
  partial?: boolean
}

/** A value an MCP server's published config leaves to the member (an environment variable or `${NAME}`). */
export interface WorkMcpDraftField {
  key: string
  description: string
  required: boolean
  secret: boolean
  value: string
}

/** What installing a ModelScope MCP server would write to mcp.json. */
export interface WorkMcpDraft {
  item: WorkMarketItem | null
  name: string
  /** Null when ModelScope has no config this computer can run (hosted only). */
  config: Record<string, unknown> | null
  fields: WorkMcpDraftField[]
}

/** One tool call a codemode script made. Its result stays inside the script. */
export interface WorkScriptCall {
  id: string
  toolName: string
  status: 'running' | 'done' | 'error'
  summary: string
  error?: string
}

export type WorkSubagentStatus = 'pending' | 'running' | 'done' | 'error' | 'aborted' | 'skipped'

export interface WorkSubagentUsage {
  model: string
  usage: Pick<WorkUsage, 'input' | 'output' | 'cost'>
    & Partial<Pick<WorkUsage, 'cacheRead' | 'cacheWrite' | 'totalTokens'>>
    & { turns: number }
}

export interface WorkSubagentTask extends WorkSubagentUsage {
  agent: string
  source: 'builtin' | 'user' | 'project'
  task: string
  status: WorkSubagentStatus
  /** The latest tool calls (up to 12); `stepCount` counts them all. */
  steps: { tool: string; summary: string; status: 'running' | 'done' | 'error' }[]
  stepCount: number
  output: string
  error: string
}

export interface WorkSubagentRun {
  mode: 'single' | 'parallel' | 'chain'
  tasks: WorkSubagentTask[]
}

export interface WorkMemoryChange {
  scope: 'global' | 'project'
  action: 'add' | 'replace' | 'remove'
  /** ~/.aivory/AGENTS.md, or the folder's file name (AGENTS.md / CLAUDE.md). */
  file: string
  text: string
  previous: string
}

/** A memory file as the settings page edits it (memory.get / memory.put). */
export interface WorkMemoryFile {
  scope: 'global' | 'project'
  path: string
  display: string
  name: string
  text: string
  exists: boolean
  version: string
  size: number
  limit: number
}

/** A folder the user chose, and whether it has project memory (memory.projects). */
export interface WorkMemoryProject {
  path: string
  name: string
  exists: boolean
  file: string
  size: number
  hasMemory: boolean
}

export interface WorkArtifact {
  url: string
  title: string
  entry: string
  files: number
  size: number
  folder: string
}

export interface WorkGeneratedImage {
  path: string
  mimeType: string
  size: number
}

export interface WorkStreamTool {
  toolCallId: string
  toolName: string
  status: 'running' | 'done' | 'error'
  output: string
  summary: string
  durationMs?: number
  /** A subagent run in progress. */
  subagent?: WorkSubagentRun
  nestedSubagentUsage?: WorkMessage['nestedSubagentUsage']
  /** A codemode script's calls so far. */
  calls?: WorkScriptCall[]
}

export interface WorkStream {
  message: WorkMessage | null
  tools: WorkStreamTool[]
}

export interface WorkModel {
  provider: string
  id: string
  name: string
  reasoning: boolean
  thinkingLevels?: WorkThinkingLevel[]
  contextWindow: number
}

export interface WorkContextUsage {
  tokens: number | null
  /** The model's own context window. */
  contextWindow: number
  /** Percent of `limit` when one applies, else of the context window. */
  percent: number | null
  /** The member's automatic compaction limit when it is below the model's window. */
  limit?: number | null
}

export interface WorkSessionState {
  sessionId: string
  name: string | null
  model: WorkModel | null
  thinkingLevel: WorkThinkingLevel | null
  thinkingLevels: WorkThinkingLevel[]
  running: boolean
  permission?: WorkPermission
  /** The preset the task uses, if any. */
  preset?: string | null
  approvals?: WorkApproval[]
  questions?: WorkQuestion[]
  contextUsage: WorkContextUsage | null
  /** Time the agent has spent on this task, not counting the run in progress. */
  workMs?: number
  /** When the run in progress started (epoch ms), or null when idle. */
  runStartedAt?: number | null
  /** Messages sent while the agent works, waiting for the next model call. */
  queue?: WorkQueue
  /** Pi extensions in this task: what loaded, what waits for review, and what they show. */
  extensions?: WorkTaskExtensions
  /** Why the last request could not save the folder's files (no Git, too many files). */
  checkpointError?: string | null
}

/** A Pi package (npm or git) installed into the agent folder, and what it provides. */
export interface WorkPackage {
  source: string
  installed: boolean
  extensions: number
  skills: number
  prompts: number
  themes: number
}

export type WorkPackageAction = 'install' | 'update' | 'remove'

/** packages.list; busy lists operations started and not finished, the running one first. */
export interface WorkPackagesView {
  packages: WorkPackage[]
  busy: { action: WorkPackageAction; source: string | null }[]
}

/** How a package install, update or removal ended. */
export interface WorkPackagesChange extends WorkPackagesView {
  action: WorkPackageAction
  source: string | null
  ok: boolean
  error?: string
}

/** An extension as the settings page and review dialog list it. */
export interface WorkExtension {
  id: string
  scope: 'global' | 'project' | 'package'
  kind: 'file' | 'directory' | 'package'
  name: string
  path: string
  files: { path: string; size: number }[]
  fileCount: number
  size: number
  hash: string
  /** Has node_modules, which the review does not cover. */
  dependencies: boolean
  error: string | null
  /** trusted: approved and unchanged; changed: approved, then its files changed. */
  status: 'trusted' | 'changed' | 'new' | 'invalid'
}

export interface WorkTaskExtensions {
  enabled: boolean
  loaded: { name: string; scope: 'global' | 'project' | 'package'; tools: string[]; commands: number; terminalOnly: boolean }[]
  pending: WorkExtension[]
  errors: { name: string; message: string }[]
  statuses: { key: string; text: string }[]
  widgets: { key: string; lines: string[]; placement: 'aboveEditor' | 'belowEditor' }[]
}

/** Extension commands, prompt templates and skills offered in the composer. */
export interface WorkCommand {
  name: string
  description: string
  kind: 'extension' | 'prompt' | 'skill'
}

export interface WorkAgentDefinition {
  name: string
  description: string
  tools: string[] | null
  model: string
  source: 'builtin' | 'user' | 'project'
  file: string
}

/** extensions.list: the switch, global extensions and agents, and each chosen folder's own. */
export interface WorkExtensionsCatalog {
  enabled: boolean
  extensionsDir: string
  agentsDir: string
  global: WorkExtension[]
  /** Extensions from installed Pi packages, one review per package. */
  packages?: WorkExtension[]
  agents: WorkAgentDefinition[]
  folders: { path: string; name: string; extensions: WorkExtension[]; agents: WorkAgentDefinition[] }[]
}

/** An extension's ctx.ui.notify, or a note that it needs Pi's terminal UI (`unsupported`). */
export interface WorkExtensionNotice {
  sessionId: string
  level: 'info' | 'warning' | 'error'
  message: string
  extension?: string
  unsupported?: 'custom' | 'widget'
  reload?: boolean
}

export interface WorkQueue {
  steering: string[]
  followUp: string[]
}

/** Local clear/abort response. Only the text queue is shared in live views. */
export interface WithdrawnWorkQueue extends WorkQueue {
  images?: WorkImage[]
}

export interface WorkMessageBranches {
  siblings: string[]
  index: number
}
export interface WorkInterruptedTurn {
  userId: string
  status: 'aborted' | 'error'
  resumable?: boolean
  error?: string | null
  tools?: WorkStreamTool[]
}

export interface WorkSessionView extends WorkSessionState {
  name: string
  path: string
  cwd: string
  scratch?: boolean
  /** The folder's GitHub repository: "#" lists its issues. */
  github?: { repo: string } | null
  messages: WorkMessage[]
  branches?: Record<string, WorkMessageBranches>
  retry?: WorkInterruptedTurn | null
  stream: WorkStream
  readOnly: boolean
  notice: string | null
  commands?: WorkCommand[]
}

/** A named model, thinking level, tool permission and instructions (presets.json, Pi's format). */
export interface WorkPreset {
  name: string
  provider?: string
  model?: string
  thinkingLevel?: WorkThinkingLevel
  permission?: WorkPermission
  instructions?: string
  /** A tool list written by hand for Pi; kept, not applied. */
  tools?: string[]
}

export interface WorkPresetList {
  file: string
  presets: WorkPreset[]
}

/** sessions.fork and sessions.handoff: the new task, and the text to put in its composer. */
export type WorkStartedSession = WorkSessionView & { draft: string }

export interface WorkSessionRow {
  id: string
  path: string
  cwd: string
  scratch?: boolean
  title: string
  created: string
  modified: string
  messageCount: number
  open: boolean
  running: boolean
}

export interface WorkProvider {
  id: string
  name: string
  apiKey: boolean
  oauth: boolean
  methods: WorkLoginMethod[]
  storedCredential: boolean
  configured: boolean
  source: string | null
  custom: boolean
  /** The signed-in Aivory account's models (managed by the app, not a key). */
  account?: boolean
}

export type WorkLoginMethod = 'api_key' | 'oauth'
export type WorkLoginPrompt =
  | { type: 'text' | 'secret' | 'manual_code'; message: string; placeholder?: string }
  | { type: 'select'; message: string; options: readonly { id: string; label: string; description?: string }[] }
export type WorkLoginAuthorization =
  | { type: 'auth_url'; url: string; instructions?: string }
  | { type: 'device_code'; userCode: string; verificationUri: string }
export interface WorkLoginView {
  id: string
  providerId: string
  method: WorkLoginMethod
  status: 'running' | 'waiting' | 'done' | 'error' | 'cancelled'
  prompt?: WorkLoginPrompt
  authorization?: WorkLoginAuthorization
  event?: WorkLoginAuthorization | { type: 'info' | 'progress'; message: string }
}
export interface WorkImage {
  data: string
  mimeType: string
}

export type WorkCustomApi = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai' | 'deepseek'

export interface WorkCustomModel {
  id: string
  contextWindow?: number
  reasoning?: boolean
  thinkingLevels?: WorkThinkingLevel[]
}

export interface WorkCustomProvider {
  id: string
  name: string
  baseUrl: string
  api: WorkCustomApi
  models: WorkCustomModel[]
  hasKey: boolean
}

export interface WorkWorkspace {
  path: string
  name: string
  exists: boolean
}

export type WorkNotice =
  | { kind: 'retry'; attempt: number; maxAttempts: number; message: string }
  | { kind: 'compacting' }
  | { kind: 'compaction_failed'; message: string }

export type WorkEvent =
  | { event: 'session.view'; data: WorkSessionView }
  | { event: 'session.state'; data: WorkSessionState }
  | { event: 'session.append'; data: { sessionId: string; message: WorkMessage } }
  | { event: 'session.stream'; data: WorkStream & { sessionId: string } }
  | { event: 'session.error'; data: { sessionId: string; message: string } }
  | { event: 'session.notice'; data: WorkNotice & { sessionId: string } }
  | { event: 'session.noticeCleared'; data: { sessionId: string; kind: 'retry' | 'compacting' } }
  | { event: 'session.extensionNotice'; data: WorkExtensionNotice }
  | { event: 'session.editorText'; data: { sessionId: string; text: string } }
  | { event: 'session.finished'; data: { sessionId: string; runId: string; status: 'done' | 'error' | 'aborted' } }
  | { event: 'sessions.changed'; data: Record<string, never> }
  | { event: 'workspace.changed'; data: { sessionId: string } }
  | { event: 'auth.update'; data: WorkLoginView }
  | { event: 'terminal.output'; data: { sessionId: string; terminalId: string; seq: number; data: string } }
  | { event: 'terminal.exit'; data: { sessionId: string; terminalId: string; exitCode: number; signal?: number } }
  | { event: 'host.exit'; data: { code: number | null } }
  | { event: 'packages.changed'; data: WorkPackagesChange }
  | { event: 'resources.changed'; data: { skills: boolean; mcp: boolean } }
  | { event: 'mcp.signIn'; data: WorkMcpSignInResult }

export class AgentError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

type AgentBridge = NonNullable<NonNullable<Window['aivoryDesktop']>['agent']>

export function agentBridge(): AgentBridge | null {
  if (!__AIVORY_DESKTOP_AGENT__ || typeof window === 'undefined') return null
  const { activeId, lockedWorkspaceId } = useWorkspaces.getState()
  return activeId || lockedWorkspaceId ? null : window.aivoryDesktop?.agent ?? null
}

/** Work mode is usable: desktop build running inside the desktop shell. */
export function workModeAvailable(): boolean {
  return agentBridge() !== null
}

export async function agentCall<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const bridge = agentBridge()
  if (!bridge) throw new AgentError('unavailable', 'Work mode is only available in the desktop app')
  const reply = await bridge.call(method, params)
  if (!reply.ok) throw new AgentError(reply.error.code, reply.error.message)
  return reply.result as T
}

export function subscribeAgent(listener: (event: WorkEvent) => void): () => void {
  const bridge = agentBridge()
  if (!bridge) return () => {}
  return bridge.subscribe((message) => listener(message as WorkEvent))
}

// ---- Mode memory -------------------------------------------------------------

export type AppMode = 'chat' | 'work'
const MODE_KEY = 'aivory.desktop.mode'

export function storedMode(): AppMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'work' ? 'work' : 'chat'
  } catch {
    return 'chat'
  }
}

export function rememberMode(mode: AppMode): void {
  try {
    localStorage.setItem(MODE_KEY, mode)
  } catch {
    /* Storage may be unavailable; the mode then resets to chat on restart. */
  }
}

/** Router state that marks a navigation as an explicit mode switch. */
export const MODE_SWITCH_STATE = { modeSwitch: true } as const

export function isModeSwitch(state: unknown): boolean {
  return Boolean(state && typeof state === 'object' && (state as { modeSwitch?: unknown }).modeSwitch)
}

export function workspaceName(cwd: string): string {
  const parts = cwd.split(/[\\/]+/).filter(Boolean)
  return parts.at(-1) ?? cwd
}
