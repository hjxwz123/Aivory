/**
 * Unsent composer text per task, kept across task switches and restarts.
 * Text only (attachments are not stored), capped in count and length.
 */
const STORAGE_KEY = 'aivory.work.drafts'
const MAX_DRAFTS = 50
const MAX_LENGTH = 20_000

type Drafts = Record<string, { text: string; at: number }>

function readAll(): Drafts {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Drafts : {}
  } catch {
    return {}
  }
}

function writeAll(drafts: Drafts) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(drafts)) } catch { /* storage full or unavailable */ }
}

export function readDraft(key: string | undefined): string {
  if (!key) return ''
  const entry = readAll()[key]
  return typeof entry?.text === 'string' ? entry.text : ''
}

export function saveDraft(key: string | undefined, text: string, now = Date.now()) {
  if (!key) return
  const drafts = readAll()
  if (!text.trim()) {
    if (!(key in drafts)) return
    delete drafts[key]
  } else {
    drafts[key] = { text: text.slice(0, MAX_LENGTH), at: now }
    const keys = Object.keys(drafts)
    if (keys.length > MAX_DRAFTS) {
      for (const old of keys.sort((a, b) => (drafts[a].at ?? 0) - (drafts[b].at ?? 0)).slice(0, keys.length - MAX_DRAFTS)) delete drafts[old]
    }
  }
  writeAll(drafts)
}
