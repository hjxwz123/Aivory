import { api } from '@/api/client'
import { webArtifactsApi } from '@/api/web-artifacts'
import i18n, { normalizeLanguage } from '@/i18n'
import { rewriteRestrictedResources } from '@/lib/html-preview-document'
import { useAuth } from '@/store/auth'
import { agentCall, AgentError, type WorkEvent, type WorkMcpView, type WorkSkillEntry } from '@/lib/desktop-agent'

export interface WorkToolDef {
  name: string
  title: string
  description: string
  input_schema: unknown
}

/** A credential a service takes: its name only; the member enters the value on the desktop. */
export interface WorkServerField {
  kind: 'header' | 'query' | 'path'
  name: string
}

export interface WorkToolServer {
  id: string
  kind: 'mcp' | 'usermcp'
  name: string
  icon: string
  description: string
  connector_id?: string
  tools: WorkToolDef[]
  /** How the desktop reaches the service itself; absent when it cannot. */
  connection?: { url: string; fields: WorkServerField[] }
}

export interface WorkSkill {
  id: string
  source: 'admin' | 'user'
  name: string
  description: string
  icon: string
  instructions: string
  files: number
  version: number
}

/** Server-backed tools work mode can offer (the member's group decides). */
export interface WorkToolFeatures {
  artifacts?: boolean
  image_generation?: boolean
  /** The server takes input images for generate_image (references, edits). */
  image_inputs?: boolean
}

export interface WorkToolCatalog {
  servers: WorkToolServer[]
  skills: WorkSkill[]
  features?: WorkToolFeatures
}

/**
 * Built-ins with their own on/off switch: tools in the tools menu, and the
 * guardrails and file checkpoints in the permission menu. All but artifacts and
 * image generation are local to this computer, so they do not depend on the
 * server's features (and apply when signed out).
 */
export type WorkBuiltin = 'artifacts' | 'image_generation' | 'memory' | 'subagent' | 'todo' | 'codemode' | 'guard' | 'checkpoints'
export const builtinKey = (id: WorkBuiltin) => `builtin:${id}`

const OFF_KEY = 'aivory.work.toolsOff'
const EMPTY: WorkToolCatalog = { servers: [], skills: [], features: {} }

type Bridge = NonNullable<NonNullable<Window['aivoryDesktop']>['agent']>
type Listener = () => void
type CatalogState = 'idle' | 'loading' | 'ready' | 'failed'

let catalog: WorkToolCatalog = EMPTY
let off = readOff()
let catalogState: CatalogState = 'idle'
let catalogOwner: string | null = null
/** Set once work mode opens, so a chat-only session never starts the agent process. */
let active = false
let syncing: Promise<void> | null = null
let again = false
const listeners = new Set<Listener>()

function bridge(): Bridge | null {
  return typeof window === 'undefined' ? null : window.aivoryDesktop?.agent ?? null
}

function readOff(): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(OFF_KEY) ?? '[]')
    return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 500) : [])
  } catch {
    return new Set()
  }
}

let snapshot: { catalog: WorkToolCatalog; off: Set<string>; catalogState: CatalogState } = { catalog, off, catalogState }

function emit() {
  snapshot = { catalog, off, catalogState }
  for (const listener of listeners) listener()
}

/** Stable between changes, for useSyncExternalStore. */
export function workToolsSnapshot() {
  return snapshot
}

export function subscribeWorkTools(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setWorkToolEnabled(key: string, enabled: boolean) {
  const next = new Set(off)
  if (enabled) next.delete(key)
  else next.add(key)
  off = next
  try { localStorage.setItem(OFF_KEY, JSON.stringify([...next])) } catch { /* storage unavailable */ }
  emit()
  void syncWorkTools()
}

function localFeatures() {
  return {
    memory: !off.has(builtinKey('memory')),
    subagent: !off.has(builtinKey('subagent')),
    todo: !off.has(builtinKey('todo')),
    codemode: !off.has(builtinKey('codemode')),
    guard: !off.has(builtinKey('guard')),
    checkpoints: !off.has(builtinKey('checkpoints')),
  }
}

async function runSync() {
  const agent = bridge()
  if (!agent) return
  const userId = useAuth.getState().user?.id ?? null
  if (!userId) {
    await agent.call('tools.sync', { features: localFeatures() })
    return
  }
  if (catalogState !== 'ready') {
    catalogState = 'loading'
    emit()
  }
  try {
    const value = await api<Partial<WorkToolCatalog> | null>('/work/tools')
    if (useAuth.getState().user?.id !== userId) return
    catalogOwner = userId
    catalog = {
      servers: Array.isArray(value?.servers) ? value.servers : [],
      skills: Array.isArray(value?.skills) ? value.skills : [],
      features: value?.features && typeof value.features === 'object' ? value.features : {},
    }
    catalogState = 'ready'
    emit()
  } catch {
    if (useAuth.getState().user?.id !== userId) return
    catalogState = 'failed'
    emit()
  }
  await agent.call('tools.sync', { features: {
    artifacts: catalog.features?.artifacts === true && !off.has(builtinKey('artifacts')),
    imageGeneration: catalog.features?.image_generation === true && !off.has(builtinKey('image_generation')),
    imageInputs: catalog.features?.image_inputs === true,
    ...localFeatures(),
  } })
}

function requireCatalogOwner() {
  if (!catalogOwner || catalogOwner !== useAuth.getState().user?.id) throw new AgentError('account_changed', 'The account changed')
  return catalogOwner
}

/** Import an account connector's connection template and allowed tools into local storage. */
export function importWorkConnector(id: string) {
  requireCatalogOwner()
  const server = catalog.servers.find((item) => item.id === id)
  if (!server?.connection) throw new AgentError('invalid_mcp_file', 'The connector has no desktop connection')
  return agentCall<WorkMcpView>('mcp.importAccount', { server: {
    id: server.id, name: server.name, icon: server.icon, description: server.description,
    connectorId: server.connector_id ?? '', connection: server.connection,
    tools: server.tools.map((tool) => tool.title || tool.name),
  } })
}

/** Download a skill's files for a user-initiated import. */
export async function importWorkSkill(id: string) {
  const owner = requireCatalogOwner()
  const skill = catalog.skills.find((item) => item.id === id)
  if (!skill) throw new AgentError('not_found', 'The skill is no longer available')
  const pack = skill.files > 0
    ? await api<{ files: { path: string; data: string }[]; truncated?: boolean }>(`/work/skills/${encodeURIComponent(id)}/files`)
    : { files: [], truncated: false }
  if (requireCatalogOwner() !== owner) throw new AgentError('account_changed', 'The account changed')
  const installed = await agentCall<WorkSkillEntry[]>('skills.import', { source: 'account', skill, files: pack.files })
  return { installed, partial: pack.truncated === true || pack.files.length < skill.files }
}

/** Refreshes the import catalog and built-in feature preferences. */
export function syncWorkTools(): Promise<void> {
  if (!active) return Promise.resolve()
  if (syncing) {
    again = true
    return syncing
  }
  syncing = runSync().catch(() => {}).finally(() => {
    syncing = null
    if (again) {
      again = false
      void syncWorkTools()
    }
  })
  return syncing
}

function base64Blob(data: string): Blob {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return new Blob([bytes])
}

const TEXT_ASSET = /\.(?:html?|css)$/i

/** publish_artifact: the host read the page's files; upload them as one Artifact. */
async function publishArtifact(input: { title?: unknown; entry?: unknown; files?: unknown }) {
  const files = Array.isArray(input.files) ? input.files.filter((file): file is { path: string; data: string } =>
    typeof file?.path === 'string' && typeof file?.data === 'string') : []
  const prepared = await Promise.all(files.map(async (file) => {
    const blob = base64Blob(file.data)
    if (!TEXT_ASSET.test(file.path)) return { path: file.path, data: blob }
    // Google Fonts are unreachable for some visitors; use the same mirror as chat previews.
    const text = await blob.text()
    const rewritten = rewriteRestrictedResources(text)
    return { path: file.path, data: rewritten === text ? blob : rewritten }
  }))
  const created = await webArtifactsApi.publish({
    title: typeof input.title === 'string' ? input.title : '',
    entry: typeof input.entry === 'string' ? input.entry : '',
    source: 'work',
    files: prepared,
  })
  return { id: created.id, url: created.absoluteUrl, title: created.title, entry: created.entry, folder: created.folder }
}

async function relay(agent: Bridge, data: { requestId: string; name: string; arguments: unknown }) {
  try {
    const args = (data.arguments ?? {}) as Record<string, unknown>
    if (data.name === 'aivory:generate_title') {
      const result = await api<{ title: string }>('/work/title', {
        method: 'POST',
        body: { text: args.text, locale: normalizeLanguage(i18n.resolvedLanguage ?? i18n.language) },
        signal: AbortSignal.timeout(32_000),
      })
      await agent.call('tools.respond', { requestId: data.requestId, ok: true, result })
      return
    }
    if (data.name === 'aivory:publish_artifact') {
      const result = await publishArtifact(args)
      await agent.call('tools.respond', { requestId: data.requestId, ok: true, result })
      return
    }
    if (data.name === 'aivory:generate_image') {
      // Input images arrive from the agent as { data, mimeType } (already checked
      // on the desktop); the server's JSON uses snake_case.
      const inputs = Array.isArray(args.images)
        ? (args.images as { data?: unknown; mimeType?: unknown }[]).map((image) => ({ data: image?.data, mime_type: image?.mimeType }))
        : undefined
      const reply = await api<{
        ok: boolean; error?: string; images?: { name: string; mime_type: string; data: string }[]; credits?: number
        action?: string; inputs?: number
      }>('/work/images', {
        method: 'POST', body: { prompt: args.prompt, n: args.n, size: args.size, action: args.action, images: inputs },
      })
      if (!reply.ok) {
        await agent.call('tools.respond', { requestId: data.requestId, ok: false, error: reply.error ?? '' })
        return
      }
      const images = (reply.images ?? []).map((image) => ({ name: image.name, mimeType: image.mime_type, data: image.data }))
      await agent.call('tools.respond', {
        requestId: data.requestId, ok: true,
        result: { images, credits: reply.credits ?? 0, action: reply.action, inputs: reply.inputs ?? 0 },
      })
      return
    }
    // MCP services run on this computer; nothing else is relayed.
    await agent.call('tools.respond', { requestId: data.requestId, ok: false, error: 'Unknown request' })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await agent.call('tools.respond', { requestId: data.requestId, ok: false, error: message })
  }
}

let started = false

/** Work mode opened: start syncing (once) and refresh the catalog. */
export function activateWorkTools(): Promise<void> {
  startWorkTools()
  active = true
  return syncWorkTools()
}

/** Installs the call relay and keeps the catalog in step with the signed-in account. */
export function startWorkTools(): void {
  const agent = bridge()
  if (started || !agent) return
  started = true
  agent.subscribe((message) => {
    const event = message as WorkEvent | { event: 'tool.call'; data: { requestId: string; name: string; arguments: unknown } }
    if (event.event === 'tool.call') void relay(agent, event.data)
  })
  let userId = useAuth.getState().user?.id ?? null
  useAuth.subscribe((state) => {
    const next = state.user?.id ?? null
    if (next === userId) return
    userId = next
    catalog = EMPTY
    catalogOwner = null
    catalogState = 'idle'
    emit()
    void syncWorkTools()
  })
}
