// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chatConversationIdFromPath, conversationRunning, setViewingConversation, startConversationUnreadTracker } from '@/lib/conversation-activity'
import { useAuth } from '@/store/auth'
import { useConversationUnread } from '@/store/conversation-unread'
import { useConversations } from '@/store/conversations'
import type { Conversation, Message } from '@/types/chat'

const conversation = (id: string, overrides: Partial<Conversation> = {}): Conversation => ({
  id, title: id, createdAt: 1, updatedAt: 1, modelId: 'm', messages: [], ...overrides,
})
const reply = (streaming: boolean): Message => ({ id: 'a1', role: 'assistant', content: 'hi', createdAt: 1, streaming } as Message)

let stop: (() => void) | undefined
beforeEach(() => {
  localStorage.clear()
  useAuth.setState({ user: { id: 'u1', email: 'a@example.test' } as never })
  useConversationUnread.setState({ userId: null, unread: {} })
  useConversations.setState({ conversations: [] })
  setViewingConversation(null)
  stop = startConversationUnreadTracker()
})
afterEach(() => {
  stop?.()
  useConversations.setState({ conversations: [] })
})

describe('conversation activity', () => {
  it('reads running state from the live transcript first, then the server listing', () => {
    expect(conversationRunning(conversation('a', { messages: [reply(true)], generating: false }))).toBe(true)
    expect(conversationRunning(conversation('a', { messages: [reply(false)], generating: true }))).toBe(false)
    expect(conversationRunning(conversation('a', { generating: true }))).toBe(true)
    expect(conversationRunning(conversation('a'))).toBeUndefined()
  })

  it('parses the chat thread path only', () => {
    expect(chatConversationIdFromPath('/chat/c%201')).toBe('c 1')
    expect(chatConversationIdFromPath('/chat')).toBeNull()
    expect(chatConversationIdFromPath('/work/s1')).toBeNull()
  })

  it('marks a reply that finishes off screen and clears it when opened', () => {
    useConversations.setState({ conversations: [conversation('a', { generating: true }), conversation('b', { messages: [reply(true)] })] })
    useConversations.setState({ conversations: [conversation('a', { generating: false }), conversation('b', { messages: [reply(false)] })] })
    expect(useConversationUnread.getState().unread).toEqual({ a: true, b: true })
    expect(JSON.parse(localStorage.getItem('aivory.chat.unread:u1') ?? '[]')).toEqual(['a', 'b'])

    setViewingConversation('a')
    expect(useConversationUnread.getState().unread).toEqual({ b: true })
  })

  it('leaves the conversation on screen, first sightings and unknown states unmarked', () => {
    setViewingConversation('a')
    useConversations.setState({ conversations: [conversation('a', { generating: true }), conversation('c', { generating: false })] })
    useConversations.setState({ conversations: [conversation('a', { generating: false }), conversation('c', { generating: false }), conversation('d')] })
    // Loading a transcript (state unknown → known) and losing a row are not finishes either.
    useConversations.setState({ conversations: [conversation('d', { generating: true })] })
    useConversations.setState({ conversations: [] })
    expect(useConversationUnread.getState().unread).toEqual({})
  })

  it('keeps each account separate', () => {
    useConversations.setState({ conversations: [conversation('a', { generating: true })] })
    useConversations.setState({ conversations: [conversation('a', { generating: false })] })
    useAuth.setState({ user: { id: 'u2', email: 'b@example.test' } as never })
    expect(useConversationUnread.getState().unread).toEqual({})
    useAuth.setState({ user: { id: 'u1', email: 'a@example.test' } as never })
    expect(useConversationUnread.getState().unread).toEqual({ a: true })
  })
})
