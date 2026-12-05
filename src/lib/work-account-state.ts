/**
 * The Aivory account's work-mode catalog as components see it, and the
 * formatters they share. Kept free of the API client and auth store so the
 * composer and transcript stay light; the sync itself lives in work-account.ts.
 */
import { useSyncExternalStore } from 'react'
import type { ApiWorkCatalog, ApiWorkCatalogModel } from '@/api/work-models'

/** The agent provider id for account models. */
export const ACCOUNT_PROVIDER = 'aivory'

type Listener = () => void

export interface WorkAccountSnapshot {
  catalog: ApiWorkCatalog | null
  /** By model id. */
  byId: ReadonlyMap<string, ApiWorkCatalogModel>
  loaded: boolean
  /** The last attempt failed before any catalog loaded (a retry is scheduled). */
  failed?: boolean
}

export const EMPTY_WORK_ACCOUNT: WorkAccountSnapshot = { catalog: null, byId: new Map(), loaded: false }
let snapshot = EMPTY_WORK_ACCOUNT
const listeners = new Set<Listener>()

export function setWorkAccountSnapshot(next: WorkAccountSnapshot) {
  snapshot = next
  for (const listener of listeners) listener()
}

export function workAccountSnapshot(): WorkAccountSnapshot {
  return snapshot
}

export function subscribeWorkAccount(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The account catalog (prices in credits, context windows) for components. */
export function useWorkAccount(): WorkAccountSnapshot {
  return useSyncExternalStore(subscribeWorkAccount, workAccountSnapshot, workAccountSnapshot)
}

export function isAccountModel(model: { provider: string } | string | null | undefined): boolean {
  if (!model) return false
  return typeof model === 'string' ? model.startsWith(`${ACCOUNT_PROVIDER}/`) : model.provider === ACCOUNT_PROVIDER
}

/** Compact context size: 128000 → "128K", 1048576 → "1M". */
export function formatContextWindow(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return ''
  // Round decimal sizes (128000) read as-is; binary ones (131072, 1048576)
  // read as 128K and 1M, like model cards do.
  const scaled = (unit: number, binary: number) => {
    const value = tokens % unit !== 0 && tokens % binary === 0 ? tokens / binary : tokens / unit
    return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '')
  }
  if (tokens >= 1_000_000) return `${scaled(1_000_000, 1_048_576)}M`
  if (tokens >= 1_000) return `${scaled(1_000, 1_024)}K`
  return String(tokens)
}

/** Credits with up to four significant decimals, trimming zeros: 0.0123, 1.5, 12. */
export function formatWorkCredits(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '0'
  const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 1 ? 2 : 4
  return value.toLocaleString(undefined, { maximumFractionDigits: digits })
}

/** Test hook. */
export function resetWorkAccountStateForTests() {
  snapshot = EMPTY_WORK_ACCOUNT
  listeners.clear()
}
