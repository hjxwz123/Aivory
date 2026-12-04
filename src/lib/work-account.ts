/**
 * Work mode's default models come from the signed-in Aivory account. This
 * module (desktop only) fetches the account's catalog and a relay key and
 * hands both to the local agent, which then calls the server's work-mode relay
 * like any other provider. The relay forwards the request upstream and charges
 * credits. Prices change by time of day, so the catalog is synced again when
 * the current price period ends.
 */
import { issueWorkKey, listWorkCatalog, type ApiWorkCatalog, type ApiWorkCatalogModel } from '@/api/work-models'
import { useAuth } from '@/store/auth'
import { EMPTY_WORK_ACCOUNT, resetWorkAccountStateForTests, setWorkAccountSnapshot } from './work-account-state'

export {
  ACCOUNT_PROVIDER, formatContextWindow, formatWorkCredits, isAccountModel, subscribeWorkAccount, useWorkAccount, workAccountSnapshot,
  type WorkAccountSnapshot,
} from './work-account-state'

const RESYNC_MS = 6 * 60 * 60 * 1000
const KEY_MARGIN_S = 24 * 60 * 60

type Bridge = NonNullable<NonNullable<Window['aivoryDesktop']>['agent']>
type Listener = () => void

let key: { value: string; expiresAt: number; userId: string } | null = null
let active = false
let started = false
let syncing: Promise<void> | null = null
let again = false
let timer: ReturnType<typeof setTimeout> | null = null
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
    reasoning: model.reasoning,
    thinkingLevels: model.thinking_levels,
    vision: model.vision,
    contextWindow: model.context_window,
    maxTokens: model.max_output_tokens,
    cost: { input: price.input, output: price.output, cacheRead: price.cache_read, cacheWrite: price.cache_write },
  }
}

function schedule(catalog: ApiWorkCatalog | null) {
  if (timer) clearTimeout(timer)
  timer = null
  if (!catalog) return
  const now = Date.now()
  const changes = catalog.models.map((model) => (model.next_change_at ?? 0) * 1000).filter((at) => at > now)
  // A second after the period boundary, so the server already applies the new price.
  const at = Math.min(now + RESYNC_MS, ...changes.map((change) => change + 1000))
  timer = setTimeout(() => void syncWorkAccount(), Math.max(at - now, 5_000))
}

async function relayKey(userId: string): Promise<string> {
  const now = Date.now() / 1000
  if (key && key.userId === userId && key.expiresAt - KEY_MARGIN_S > now) return key.value
  const issued = await issueWorkKey()
  key = { value: issued.key, expiresAt: issued.expires_at, userId }
  return issued.key
}

async function runSync() {
  const agent = bridge()
  if (!agent) return
  const user = useAuth.getState().user
  if (!user) {
    key = null
    schedule(null)
    setWorkAccountSnapshot(EMPTY_WORK_ACCOUNT)
    await agent.call('account.clear', {})
    for (const listener of changeListeners) listener()
    return
  }
  let catalog: ApiWorkCatalog
  let relay: string
  try {
    catalog = await listWorkCatalog()
    relay = catalog.models.length ? await relayKey(user.id) : ''
  } catch {
    // Offline or signed out mid-way: keep what the agent has and try again later.
    schedule({ models: [], time_zone: '', credits_enabled: false })
    return
  }
  setWorkAccountSnapshot({ catalog, byId: new Map(catalog.models.map((model) => [model.id, model])), loaded: true })
  schedule(catalog)
  const reply = catalog.models.length
    ? await agent.call('account.sync', { key: relay, models: catalog.models.map(agentModel) })
    : await agent.call('account.clear', {})
  if (reply.ok) for (const listener of changeListeners) listener()
}

/** Fetches the account catalog and syncs it into the agent; concurrent calls coalesce. */
export function syncWorkAccount(): Promise<void> {
  if (!active) return Promise.resolve()
  if (syncing) {
    again = true
    return syncing
  }
  syncing = runSync().catch(() => {}).finally(() => {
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
  if (!started && bridge()) {
    started = true
    let userId = useAuth.getState().user?.id ?? null
    useAuth.subscribe((state) => {
      const next = state.user?.id ?? null
      if (next === userId) return
      userId = next
      key = null
      void syncWorkAccount()
    })
  }
  return syncWorkAccount()
}

/** Test hook: forget all state. */
export function resetWorkAccountForTests() {
  if (timer) clearTimeout(timer)
  timer = null
  key = null
  active = false
  started = false
  syncing = null
  again = false
  changeListeners.clear()
  resetWorkAccountStateForTests()
}
