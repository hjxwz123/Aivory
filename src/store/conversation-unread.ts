import { create } from 'zustand'

const KEY = 'aivory.chat.unread'
const MAX_UNREAD = 200

interface ConversationUnreadState {
  /** The account the set belongs to (it is stored per account). */
  userId: string | null
  /** Conversations whose reply finished while the member was elsewhere. */
  unread: Record<string, true>
  load: (userId: string | null) => void
  mark: (conversationId: string) => void
  clear: (conversationId: string) => void
}

const storageKey = (userId: string) => `${KEY}:${userId}`

function read(userId: string | null): Record<string, true> {
  if (!userId) return {}
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(storageKey(userId)) ?? '[]')
    if (!Array.isArray(ids)) return {}
    return Object.fromEntries(ids.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 160).map((id) => [id, true as const]))
  } catch {
    return {}
  }
}

function save(userId: string | null, unread: Record<string, true>) {
  if (!userId) return
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(Object.keys(unread).slice(-MAX_UNREAD)))
  } catch {
    /* storage full or unavailable: the dot lasts for this session only */
  }
}

/** Unread replies in chat mode, kept on this device per account. */
export const useConversationUnread = create<ConversationUnreadState>((set, get) => ({
  userId: null,
  unread: {},
  load(userId) {
    if (get().userId === userId) return
    set({ userId, unread: read(userId) })
  },
  mark(conversationId) {
    const { userId, unread } = get()
    if (!userId || unread[conversationId]) return
    const next = { ...unread, [conversationId]: true as const }
    save(userId, next)
    set({ unread: next })
  },
  clear(conversationId) {
    const { userId, unread } = get()
    if (!unread[conversationId]) return
    const next = { ...unread }
    delete next[conversationId]
    save(userId, next)
    set({ unread: next })
  },
}))
