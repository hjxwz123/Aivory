import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const REQUEST_ENTRY = 'aivory.request'
export const OUTCOME_ENTRY = 'aivory.outcome'
export const SELECTION_ENTRY = 'aivory.selection'
export const COMMAND_ENTRY = 'aivory.command'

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

/** Recover which user messages were delivered inside a request, including legacy retries of them. */
export function userMessageGroups(entries, branch) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const hasRequestUser = new Map()
  const groups = new Map()
  for (const entry of entries) {
    let hasUser = hasRequestUser.get(entry.parentId)
    if (entry.type === 'custom') {
      if (entry.customType === REQUEST_ENTRY) hasUser = Boolean(entry.data?.resumeUserId)
      else if (entry.customType === OUTCOME_ENTRY || entry.customType === COMMAND_ENTRY) hasUser = undefined
    }
    if (isUser(entry)) {
      const parent = logicalParent(entry.parentId, byId)
      let group = groups.get(parent)
      if (!group) groups.set(parent, group = { siblings: [], steering: false })
      group.siblings.push(entry.id)
      // Editing or retrying a steering message can put a fresh request entry
      // before its replacement. Its siblings identify it as the same input.
      if (hasUser) group.steering = true
      if (hasUser !== undefined) hasUser = true
    }
    if (hasUser !== undefined) hasRequestUser.set(entry.id, hasUser)
  }
  const branches = []
  const steering = new Set()
  for (const entry of branch) {
    if (!isUser(entry)) continue
    const group = groups.get(logicalParent(entry.parentId, byId))
    if (!group) continue
    if (group.steering) steering.add(entry.id)
    if (group.siblings.length > 1) branches.push([entry.id, { siblings: group.siblings, index: group.siblings.indexOf(entry.id) }])
  }
  return { branches: Object.fromEntries(branches), steering }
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

/**
 * Writes a new session's file now. Pi creates it with the first user message,
 * which a slow start (the checkpoint, Pi's preflight, a connection that times
 * out) delays: until then the task is missing from the list and is lost when
 * the app closes. Later entries append to the file as usual.
 */
export function persistSessionNow(manager) {
  if (manager?.flushed !== false || !manager.persist || !manager.sessionFile || !Array.isArray(manager.fileEntries)) return false
  mkdirSync(path.dirname(manager.sessionFile), { recursive: true })
  writeFileSync(manager.sessionFile, manager.fileEntries.map((entry) => `${JSON.stringify(entry)}\n`).join(''), { flag: 'wx', mode: 0o600 })
  manager.flushed = true
  return true
}

/** The text of the branch's last request, for naming a task whose first turn has not started. */
export function lastRequestText(entries) {
  const request = entries.findLast((entry) => entry.type === 'custom' && entry.customType === REQUEST_ENTRY && !entry.data?.resumeUserId)
  return typeof request?.data?.text === 'string' ? request.data.text : ''
}

/**
 * A turn the app closed before a final reply or an outcome was written.
 * Returns the request and the user message to which the stop belongs.
 */
export function unfinishedTurn(branch) {
  const requestIndex = branch.findLastIndex((entry) => entry.type === 'custom' && entry.customType === REQUEST_ENTRY)
  if (requestIndex < 0) return null
  const request = branch[requestIndex].data ?? {}
  const after = branch.slice(requestIndex + 1)
  const lastUser = after.findLastIndex(isUser)
  const userId = after[lastUser]?.id ?? request.resumeUserId ?? null
  if (!userId && after.some(isVisibleMessage)) return null
  const rest = after.slice(lastUser + 1)
  if (rest.some((entry) => entry.type === 'custom' && entry.customType === OUTCOME_ENTRY && entry.data?.userId === userId)) return null
  const assistant = rest.findLast((entry) => entry.type === 'message' && entry.message.role === 'assistant')
  if (assistant && assistant.message.stopReason !== 'toolUse') return null
  return { request, userId }
}

export function interruptedTurn(branch) {
  const index = branch.findLastIndex(isUser)
  if (index < 0) return null
  const userId = branch[index].id
  const after = branch.slice(index + 1)
  const latest = after.findLast((entry) =>
    (entry.type === 'custom' && entry.customType === OUTCOME_ENTRY && entry.data?.userId === userId)
    || (entry.type === 'message' && entry.message.role === 'assistant'))
  const status = latest?.type === 'custom' ? latest.data.status : latest?.message.stopReason
  if (status !== 'aborted' && status !== 'error') return null

  // A steered message can land after an earlier tool round in the same run.
  // Include progress since the original request, through any previous retries.
  const requestIndex = branch.slice(0, index).findLastIndex((entry) =>
    entry.type === 'custom' && entry.customType === REQUEST_ENTRY && !entry.data?.resumeUserId)
  const progress = branch.slice((requestIndex >= 0 ? requestIndex : index) + 1).some((entry) => {
    if (entry.type !== 'message') return false
    const { role, content, stopReason } = entry.message
    return role === 'toolResult' || (role === 'assistant' && Array.isArray(content)
      && content.some((block) => (block.type === 'text' && block.text?.trim())
        || (block.type === 'toolCall' && stopReason === 'toolUse')))
  })
  const result = latest.type === 'custom' ? latest.data : { userId, status }
  return progress ? { ...result, resumable: true } : result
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
