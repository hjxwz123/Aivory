/**
 * Work mode's default models come from the signed-in Aivory account. This
 * module (desktop only) syncs the model catalog and authorizes the native
 * bridge to renew its private, key-bound relay credential.
 */
import { authenticatedRequestHeaders, captureAccountRequestGuard, isNetworkOnline } from '@/api/client'
import { listWorkCatalog, type ApiWorkCatalog, type ApiWorkCatalogModel } from '@/api/work-models'
import { useAuth } from '@/store/auth'
import { EMPTY_WORK_ACCOUNT, resetWorkAccountStateForTests, setWorkAccountSnapshot, workAccountSnapshot } from './work-account-state'

export {
  ACCOUNT_PROVIDER, formatContextWindow, formatWorkCredits, isAccountModel, subscribeWorkAccount, useWorkAccount, workAccountSnapshot,
  type WorkAccountSnapshot,
} from './work-account-state'

const RESYNC_MS = 6 * 60 * 60 * 1000
const RENEW_MARGIN_MS = 60_000
const RETRY_MS = 30_000

type Bridge = NonNullable<NonNullable<Window['aivoryDesktop']>['agent']>
type Listener = () => void

let active = false
let started = false
let syncing: Promise<void> | null = null
let again = false
let timer: ReturnType<typeof setTimeout> | null = null
let unsubscribe: (() => void) | undefined
const changeListeners = new Set<Listener>()

function bridge(): Bridge | null {
  return typeof window === 'undefined' ? null : window.aivoryDesktop?.agent ?? null
}

/** Called after the agent's account models change, so the model list reloads. */
export function onWorkAccountModelsChanged(listener: Listener): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

/** What the agent needs to price and run one model. */
function agentModel(model: ApiWorkCatalogModel) {
  const price = model.free ? { input: 0, output: 0, cache_read: 0, cache_write: 0 } : model.price
  return {
    id: model.id,
    name: model.label,
    api: model.api,
    ...(model.gemini_model ? { geminiModel: model.gemini_model } : {}),
    reasoning: model.reasoning,
    thinkingLevels: model.thinking_levels,
    vision: model.vision,
    contextWindow: model.context_window,
    maxTokens: model.max_output_tokens,
    cost: { input: price.input, output: price.output, cacheRead: price.cache_read, cacheWrite: price.cache_write },
  }
}

function schedule(catalog: ApiWorkCatalog | null, expiresInMs?: number) {
  if (timer) clearTimeout(timer)
  timer = null
  if (!catalog) return
  const now = Date.now()
  const changes = catalog.models.map((model) => (model.next_change_at ?? 0) * 1000).filter((at) => at > now)
  // A second after the period boundary, so the server already applies the new price.
  const renewAt = expiresInMs == null ? Infinity : now + expiresInMs - RENEW_MARGIN_MS
  const at = Math.min(now + RESYNC_MS, renewAt, ...changes.map((change) => change + 1000))
  timer = setTimeout(() => void syncWorkAccount(), Math.max(at - now, 5_000))
}

async function runSync() {
  const agent = bridge()
  if (!agent) return
  const user = useAuth.getState().user
  if (!user) {
    schedule(null)
    setWorkAccountSnapshot(EMPTY_WORK_ACCOUNT)
    await agent.call('account.clear', {})
    for (const listener of changeListeners) listener()
    return
  }
  const stillCurrent = captureAccountRequestGuard()
  const catalog = await listWorkCatalog()
  if (!stillCurrent()) return
  if (!Array.isArray(catalog?.models)) throw new Error('Unexpected work model catalog')
  let expiresInMs: number | undefined
  if (catalog.models.length) {
    const binding = await agent.call('account.binding', {})
    const publicKey = binding.ok && (binding.result as { publicKey?: string })?.publicKey
    if (!publicKey) throw new Error('The desktop work binding is unavailable')
    const headers = await authenticatedRequestHeaders('/work/key', 'POST', JSON.stringify({ public_key: publicKey }))
    if (!stillCurrent()) return
    const registered = await agent.call('account.sync', { headers, models: catalog.models.map(agentModel) })
    if (!registered.ok) throw new Error('The desktop work credential could not be authorized')
    const credential = registered.result as { expiresAt?: number; expiresInMs?: number } | undefined
    expiresInMs = credential?.expiresInMs ?? (credential?.expiresAt ? credential.expiresAt * 1000 - Date.now() : undefined)
  } else {
    await agent.call('account.clear', {})
  }
  if (!stillCurrent()) return
  setWorkAccountSnapshot({ catalog, byId: new Map(catalog.models.map((model) => [model.id, model])), loaded: true })
  schedule(catalog, expiresInMs)
  for (const listener of changeListeners) listener()
}

/** Fetches the account catalog and syncs it into the agent; concurrent calls coalesce. */
export function syncWorkAccount(): Promise<void> {
  if (!active) return Promise.resolve()
  if (syncing) {
    again = true
    return syncing
  }
  syncing = runSync().catch(() => {
    // Without this, a server that is down (or too old for work models) would
    // leave the models panel "loading" for good. A loaded catalog is kept.
    const current = workAccountSnapshot()
    if (!current.loaded && !current.failed) setWorkAccountSnapshot({ ...current, failed: true })
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void syncWorkAccount(), RETRY_MS)
  }).finally(() => {
    syncing = null
    if (again) {
      again = false
      void syncWorkAccount()
    }
  })
  return syncing
}

/** Work mode opened: keep the account's models in step with the signed-in user. */
export function activateWorkAccount(): Promise<void> {
  active = true
  const agent = bridge()
  if (!started && agent) {
    started = true
    const unsubscribeAgent = agent.subscribe(({ event, data }) => {
      if (event !== 'account.renew') return
      const id = (data as { id?: unknown } | null)?.id
      if (typeof id !== 'string') return
      void (syncing ?? syncWorkAccount()).finally(() => agent.call('account.renewFinished', { id })).catch(() => {})
    })
    const recover = async () => {
      if (!useAuth.getState().user || !isNetworkOnline()) return
      const result = await agent.call('account.refresh', {})
      if (!result.ok || !(result.result as { requested?: boolean } | undefined)?.requested) await (syncing ?? syncWorkAccount())
    }
    const refreshAfterReconnect = () => { void recover().catch(() => {}) }
    window.addEventListener('online', refreshAfterReconnect)
    window.addEventListener('aivory:desktop-resumed', refreshAfterReconnect)
    let userId = useAuth.getState().user?.id ?? null
    const unsubscribeAuth = useAuth.subscribe((state) => {
      const next = state.user?.id ?? null
      if (next === userId) return
      userId = next
      void bridge()?.call('account.clear', {}).catch(() => {})
      setWorkAccountSnapshot(EMPTY_WORK_ACCOUNT)
      void syncWorkAccount()
    })
    unsubscribe = () => {
      unsubscribeAgent()
      unsubscribeAuth()
      window.removeEventListener('online', refreshAfterReconnect)
      window.removeEventListener('aivory:desktop-resumed', refreshAfterReconnect)
    }
  }
  return syncWorkAccount()
}

/** Test hook: forget all state. */
export function resetWorkAccountForTests() {
  if (timer) clearTimeout(timer)
  unsubscribe?.()
  unsubscribe = undefined
  timer = null
  active = false
  started = false
  syncing = null
  again = false
  changeListeners.clear()
  resetWorkAccountStateForTests()
}
