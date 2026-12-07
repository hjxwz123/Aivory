import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkMarketItem, WorkMarketKind, WorkMarketSource } from '@/lib/desktop-agent'
import { listMarket } from '@/lib/work-market'

const SEARCH_DELAY_MS = 350
const FRESH_MS = 5 * 60_000

interface Loaded {
  items: WorkMarketItem[]
  total: number
  page: number
  more: boolean
  capped: boolean
  /** Registry: where the next page starts. */
  cursor: string
  /** Registry: unreachable, only the connectors shipped with the app are listed. */
  partial: boolean
}

export interface WorkMarketState extends Loaded {
  status: 'loading' | 'ready' | 'failed'
  /** The search the shown items answer (empty: the discovery list). */
  search: string
  loadingMore: boolean
  moreFailed: boolean
  loadMore: () => void
  retry: () => void
}

/** Pages already shown this session, so returning to 发现 does not ask the catalog again. */
const cache = new Map<string, Loaded & { at: number }>()
const EMPTY: Loaded = { items: [], total: 0, page: 0, more: false, capped: false, cursor: '', partial: false }

/** Forgets the pages shown so far (tests, and a fresh start after an install elsewhere). */
export function clearWorkMarketCache() {
  cache.clear()
}

function useDebounced(value: string, delay: number) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    if (!value) {
      setDebounced('')
      return
    }
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

/**
 * A catalog's skills or connectors in its own order (ModelScope, or the MCP
 * Registry for connectors), or the matches for a search from the first page;
 * clearing the search returns to the list.
 */
export function useWorkMarket(kind: WorkMarketKind, query: string, source: WorkMarketSource = 'modelscope'): WorkMarketState {
  const { i18n } = useTranslation()
  const language = i18n.resolvedLanguage ?? i18n.language
  const input = query.trim().slice(0, 100)
  const search = useDebounced(input, SEARCH_DELAY_MS)
  const key = `${kind}\n${source}\n${language}\n${search}`
  const [state, setState] = useState<Loaded & { key: string; status: WorkMarketState['status']; loadingMore: boolean; moreFailed: boolean }>(
    () => ({ ...EMPTY, key: '', status: 'loading', loadingMore: false, moreFailed: false }))
  const request = useRef<{ key: string } | null>(null)

  const load = useCallback(async (page: number, previous: Loaded) => {
    if (request.current?.key === key) return
    const pending = { key }
    request.current = pending
    setState((current) => page === 1
      ? { ...EMPTY, key, status: 'loading', loadingMore: false, moreFailed: false }
      : { ...current, loadingMore: true, moreFailed: false })
    try {
      const result = await listMarket(kind, { search, page, language, source, cursor: page === 1 ? '' : previous.cursor })
      if (request.current !== pending) return
      const seen = new Set(previous.items.map((item) => item.id))
      const loaded: Loaded = {
        items: page === 1 ? result.items : [...previous.items, ...result.items.filter((item) => !seen.has(item.id))],
        total: result.total, page, capped: result.capped, cursor: result.cursor ?? '', partial: Boolean(result.partial),
        // A registry page can come back empty (only local packages) and still have more after it.
        more: result.more && (result.items.length > 0 || Boolean(result.cursor)),
      }
      // A list cut short by an unreachable catalog is asked for again next time.
      if (loaded.partial) cache.delete(key)
      else cache.set(key, { ...loaded, at: Date.now() })
      setState({ ...loaded, key, status: 'ready', loadingMore: false, moreFailed: false })
    } catch {
      if (request.current !== pending) return
      setState((current) => page === 1
        ? { ...EMPTY, key, status: 'failed', loadingMore: false, moreFailed: false }
        : { ...current, loadingMore: false, moreFailed: true })
    } finally {
      if (request.current === pending) request.current = null
    }
  }, [kind, search, language, source, key])

  useEffect(() => {
    const cached = cache.get(key)
    if (cached && Date.now() - cached.at < FRESH_MS) {
      setState({ ...cached, key, status: 'ready', loadingMore: false, moreFailed: false })
    } else {
      void load(1, EMPTY)
    }
    return () => { request.current = null }
  }, [key, load])

  const matchesInput = state.key === key && search === input
  const current = matchesInput
    ? state
    : { ...EMPTY, status: 'loading' as const, loadingMore: false, moreFailed: false }
  const loadMore = useCallback(() => {
    if (matchesInput && state.status === 'ready' && state.more && !state.loadingMore) void load(state.page + 1, state)
  }, [matchesInput, state, load])
  return {
    ...current, search: input, loadMore,
    retry: () => { cache.delete(key); void load(1, EMPTY) },
  }
}
