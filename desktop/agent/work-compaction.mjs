/**
 * The member's automatic compaction limit for work mode.
 *
 * Pi compacts a task once its context passes `contextWindow - reserveTokens`.
 * A limit below the model's window raises that model's reserve so compaction
 * starts at `limit - reserveTokens`, exactly where it would for a model whose
 * window is the limit. The limit never raises the threshold: a model's own
 * window (for account models, the one the site configured) stays the ceiling.
 */

// Below this, the 20K tokens Pi keeps after compacting plus the summary come
// close to the next threshold, and a task would compact on every turn.
export const MIN_COMPACTION_LIMIT = 64_000
export const MAX_COMPACTION_LIMIT = 10_000_000

/** A saved limit in tokens, or null for "follow the model". */
export function normalizeCompactionLimit(value) {
  return Number.isSafeInteger(value) && value >= MIN_COMPACTION_LIMIT && value <= MAX_COMPACTION_LIMIT ? value : null
}

/** The limit that applies to a model, or null when the model's own window is smaller or unknown. */
export function effectiveCompactionLimit(contextWindow, limit) {
  const window = Number(contextWindow)
  const value = normalizeCompactionLimit(limit)
  if (!value || !Number.isFinite(window) || window <= 0) return null
  return value < window ? value : null
}

/** The reserve that makes Pi compact at the limit; `base` is the ordinary reserve. */
export function compactionReserve(contextWindow, limit, base) {
  const effective = effectiveCompactionLimit(contextWindow, limit)
  return effective ? Number(contextWindow) - effective + base : base
}

/** Context usage measured against the limit, so the meter fills as compaction approaches. */
export function limitedContextUsage(usage, limit) {
  if (!usage) return usage ?? null
  const effective = effectiveCompactionLimit(usage.contextWindow, limit)
  if (!effective) return { ...usage, limit: null }
  return {
    ...usage,
    limit: effective,
    percent: typeof usage.tokens === 'number' ? (usage.tokens / effective) * 100 : usage.percent,
  }
}
