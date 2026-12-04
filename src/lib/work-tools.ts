/**
 * Work mode shares chat mode's MCP services, connectors and skills. This
 * module (desktop only) syncs the member's catalog into the local agent host
 * and runs the host's MCP calls through the server, which keeps every
 * credential and re-checks access on each call.
 */
import { api } from '@/api/client'
import { useAuth } from '@/store/auth'
import type { WorkEvent } from '@/lib/desktop-agent'

export interface WorkToolDef {
  name: string
  title: string
  description: string
  input_schema: unknown
}

export interface WorkToolServer {
  id: string
  kind: 'mcp' | 'usermcp'
  name: string
  icon: string
  description: string
  connector_id?: string
  tools: WorkToolDef[]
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

export interface WorkToolCatalog {
  servers: WorkToolServer[]
  skills: WorkSkill[]
}

const OFF_KEY = 'aivory.work.toolsOff'
const EMPTY: WorkToolCatalog = { servers: [], skills: [] }

type Bridge = NonNullable<NonNullable<Window['aivoryDesktop']>['agent']>
type Listener = () => void

let catalog: WorkToolCatalog = EMPTY
let off = readOff()
let loaded = false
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

let snapshot = { catalog, off, loaded }

function emit() {
  snapshot = { catalog, off, loaded }
  for (const listener of listeners) listener()
}

/** Toggle key for a service or skill, as stored in the off list. */
export const serverKey = (id: string) => `server:${id}`
export const skillKey = (id: string) => `skill:${id}`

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

async function push(agent: Bridge, value: WorkToolCatalog) {
  const servers = value.servers.filter((server) => !off.has(serverKey(server.id))).map((server) => ({
    id: server.id, kind: server.kind, name: server.name, icon: server.icon, description: server.description,
    connectorId: server.connector_id ?? '',
    tools: server.tools.map((tool) => ({ name: tool.name, title: tool.title, description: tool.description, inputSchema: tool.input_schema })),
  }))
  const skills = value.skills.filter((skill) => !off.has(skillKey(skill.id)))
  const reply = await agent.call('tools.sync', { servers, skills })
  if (!reply.ok) return
  const needFiles = (reply.result as { needFiles?: unknown }).needFiles
  // Packaged skill files are fetched one skill at a time to keep memory flat.
  for (const id of Array.isArray(needFiles) ? needFiles.filter((item): item is string => typeof item === 'string') : []) {
    try {
      const { files } = await api<{ files: { path: string; data: string }[] }>(`/work/skills/${encodeURIComponent(id)}/files`)
      await agent.call('tools.putSkillFiles', { id, files })
    } catch { /* retried on the next sync */ }
  }
}

async function runSync() {
  const agent = bridge()
  if (!agent) return
  if (!useAuth.getState().user) {
    catalog = EMPTY
    loaded = false
    emit()
    await agent.call('tools.sync', { servers: [], skills: [] })
    return
  }
  try {
    catalog = await api<WorkToolCatalog>('/work/tools')
  } catch {
    return
  }
  loaded = true
  emit()
  await push(agent, catalog)
}

/** Fetches the catalog and syncs it into the host; concurrent calls coalesce. */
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

async function relay(agent: Bridge, data: { requestId: string; name: string; arguments: unknown }) {
  try {
    const result = await api<{ ok: boolean; output?: string; error?: string }>('/work/tools/call', {
      method: 'POST', body: { name: data.name, arguments: data.arguments ?? {} },
    })
    await agent.call('tools.respond', { requestId: data.requestId, ok: result.ok, output: result.output ?? '', error: result.error ?? '' })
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
    void syncWorkTools()
  })
}
