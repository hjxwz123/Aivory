export const REQUEST_ENTRY = 'aivory.request'
export const OUTCOME_ENTRY = 'aivory.outcome'
export const SELECTION_ENTRY = 'aivory.selection'

export function isUser(entry) {
  return entry?.type === 'message' && entry.message.role === 'user'
}

function isVisibleMessage(entry) {
  return entry?.type === 'message' && ['user', 'assistant', 'toolResult'].includes(entry.message.role)
}

function logicalParent(parent, byId) {
  let entry = byId.get(parent)
  while (entry && !isVisibleMessage(entry)) entry = byId.get(entry.parentId)
  return entry?.id ?? null
}

export function userBranches(manager, branch = manager.getBranch()) {
  const entries = manager.getEntries()
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const groups = new Map()
  for (const entry of entries) {
    if (!isUser(entry)) continue
    const parent = logicalParent(entry.parentId, byId)
    let siblings = groups.get(parent)
    if (!siblings) groups.set(parent, siblings = [])
    siblings.push(entry.id)
  }
  return Object.fromEntries(branch.filter(isUser).flatMap((entry) => {
    const siblings = groups.get(logicalParent(entry.parentId, byId))
    return siblings.length > 1 ? [[entry.id, { siblings, index: siblings.indexOf(entry.id) }]] : []
  }))
}

export function latestDescendant(manager, rootId) {
  const descendants = new Set([rootId])
  let latest = rootId
  for (const entry of manager.getEntries()) {
    if (descendants.has(entry.parentId)) {
      descendants.add(entry.id)
      latest = entry.id
    }
  }
  return manager.getEntry(latest)
}

export function requestForUser(manager, user) {
  if (!isUser(user)) return null
  const branch = manager.getBranch(user.id)
  for (let index = branch.length - 2; index >= 0; index--) {
    const entry = branch[index]
    if (entry.type === 'custom' && entry.customType === REQUEST_ENTRY) return entry.data
    if (isVisibleMessage(entry)) break
  }
  const content = user.message.content
  return {
    text: typeof content === 'string' ? content : content.filter(({ type }) => type === 'text').map(({ text }) => text).join('\n'),
    images: typeof content === 'string' ? [] : content.filter(({ type }) => type === 'image'),
  }
}

export function interruptedTurn(branch) {
  const index = branch.findLastIndex(isUser)
  if (index < 0) return null
  const userId = branch[index].id
  for (let i = branch.length - 1; i > index; i--) {
    const entry = branch[i]
    if (entry.type === 'custom' && entry.customType === OUTCOME_ENTRY && entry.data?.userId === userId) return entry.data
  }
  const assistant = branch.slice(index + 1).findLast((entry) => entry.type === 'message' && entry.message.role === 'assistant')?.message
  if (!['aborted', 'error'].includes(assistant?.stopReason)) return null
  return { userId, status: assistant.stopReason }
}

const MAX_RUN_MS = 12 * 60 * 60 * 1000

/**
 * Time the agent spent on the task: each request until the last message (or
 * outcome) it produced, over every branch in the file. `openLast` leaves out
 * the run still in progress, which the caller times live.
 */
export function workTime(entries, { openLast = false } = {}) {
  let end = entries.length
  if (openLast) {
    const last = entries.findLastIndex((entry) => entry.type === 'custom' && entry.customType === REQUEST_ENTRY)
    if (last >= 0) end = last
  }
  let total = 0
  let start = null
  let finished = null
  const close = () => {
    if (start !== null && finished !== null && finished > start) total += Math.min(finished - start, MAX_RUN_MS)
    start = null
    finished = null
  }
  for (let index = 0; index < end; index++) {
    const entry = entries[index]
    if (entry.type === 'custom' && entry.customType === REQUEST_ENTRY) {
      close()
      const at = Date.parse(entry.timestamp)
      start = Number.isFinite(at) ? at : null
    } else if (start !== null && (entry.type === 'message' || (entry.type === 'custom' && entry.customType === OUTCOME_ENTRY))) {
      const at = Date.parse(entry.timestamp)
      if (Number.isFinite(at)) finished = at
    }
  }
  close()
  return total
}
