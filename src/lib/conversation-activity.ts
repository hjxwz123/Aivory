import { useAuth } from '@/store/auth'
import { useConversationUnread } from '@/store/conversation-unread'
import { useConversations } from '@/store/conversations'
import type { Conversation } from '@/types/chat'

/**
 * Whether a reply is being generated in this conversation: the live transcript
 * when it is loaded here, otherwise the server's listing flag. Undefined when
 * neither is known (the row came from somewhere that does not report it).
 */
export function conversationRunning(conversation: Conversation): boolean | undefined {
  if (conversation.messages.length > 0) return conversation.messages.some((message) => message.streaming)
  return conversation.generating
}

/** The conversation id in a chat thread path (`/chat/:id`), else null. */
export function chatConversationIdFromPath(pathname: string): string | null {
  const match = /^\/chat\/([^/?#]+)\/?$/.exec(pathname)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return null
  }
}

let viewing: string | null = null

/** The conversation on screen; opening one reads it. */
export function setViewingConversation(conversationId: string | null) {
  viewing = conversationId
  if (conversationId) useConversationUnread.getState().clear(conversationId)
}

/**
 * Marks a conversation unread when its reply finishes while the member is
 * looking at something else (another conversation, work mode, settings…).
 * A finish is a known "running" turning into a known "not running"; rows that
 * vanish (deleted, account switched) or lose their state are not finishes.
 */
export function startConversationUnreadTracker(): () => void {
  let running = new Map<string, boolean>()
  const syncAccount = (userId: string | null) => {
    useConversationUnread.getState().load(userId)
    running = new Map()
  }
  syncAccount(useAuth.getState().user?.id ?? null)
  const unsubscribeAuth = useAuth.subscribe((state, previous) => {
    const next = state.user?.id ?? null
    if (next !== (previous.user?.id ?? null)) syncAccount(next)
  })
  const observe = (conversations: Conversation[]) => {
    const next = new Map<string, boolean>()
    for (const conversation of conversations) {
      const state = conversationRunning(conversation)
      if (state === undefined) continue
      next.set(conversation.id, state)
      if (!state && running.get(conversation.id) === true && conversation.id !== viewing && !conversation.inline) {
        useConversationUnread.getState().mark(conversation.id)
      }
    }
    running = next
  }
  observe(useConversations.getState().conversations)
  const unsubscribeConversations = useConversations.subscribe((state, previous) => {
    if (state.conversations !== previous.conversations) observe(state.conversations)
  })
  return () => {
    unsubscribeAuth()
    unsubscribeConversations()
  }
}
