import { useMemo, useSyncExternalStore } from 'react'
import { subscribeWorkTools, workToolsSnapshot } from '@/lib/work-tools'
import { useAuth } from '@/store/auth'

/** A connector or skill the Aivory administrators provide, as the work library lists it. */
export interface WorkOfficialItem {
  id: string
  name: string
  description: string
  /** A Lucide icon name chosen by the administrators (connectors). */
  icon: string
  /** False for a connector the desktop cannot reach itself (no http(s) address). */
  available: boolean
}

export interface WorkOfficial {
  signedIn: boolean
  state: 'idle' | 'loading' | 'ready' | 'failed'
  items: WorkOfficialItem[]
}

/**
 * The administrators' connectors or skills from the account catalog. The
 * member's own account items (`usermcp`, `source: 'user'`) are left to the
 * import dialog, so the official list only holds what the admins provide.
 */
export function useWorkOfficial(kind: 'mcp' | 'skill'): WorkOfficial {
  const signedIn = useAuth((state) => Boolean(state.user))
  const { catalog, catalogState } = useSyncExternalStore(subscribeWorkTools, workToolsSnapshot)
  const items = useMemo<WorkOfficialItem[]>(() => kind === 'skill'
    ? catalog.skills.filter((skill) => skill.source !== 'user')
      .map((skill) => ({ id: skill.id, name: skill.name, description: skill.description, icon: '', available: true }))
    : catalog.servers.filter((server) => server.kind !== 'usermcp')
      .map((server) => ({ id: server.id, name: server.name, description: server.description, icon: server.icon ?? '', available: Boolean(server.connection) })),
  [catalog, kind])
  return { signedIn, state: signedIn ? catalogState : 'idle', items }
}

/** The member's own account items, which the import dialog offers. */
export function isPersonalCatalogItem(item: { kind?: string; source?: string }): boolean {
  return item.kind === 'usermcp' || item.source === 'user'
}
