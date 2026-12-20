import { create } from 'zustand'
import type { Citation } from '@/types/chat'
import { useArtifactPanel } from './artifact-panel'
import { useConversationFiles } from './conversation-files'
import { useInlineThreadDrawer } from './inline-thread'
import { useSandboxFiles } from './sandbox-files'
import { useAuth } from './auth'

/**
 * sources-drawer — drives the right-edge drawer listing one reply's sources.
 * The reply's "N sources" capsule opens it; a long result list scrolls in the
 * drawer instead of pushing the conversation down. It shares the right column
 * with the other chat drawers, so opening it closes them and they close it.
 */
interface SourcesDrawerStore {
  open: boolean
  /** The reply whose sources are listed. */
  messageId: string | null
  citations: Citation[]
  /** Opens a document source in the preview panel; absent when read-only. */
  onOpenDocument?: (citation: Citation) => void
  openSources: (args: { messageId: string; citations: Citation[]; onOpenDocument?: (citation: Citation) => void }) => void
  /** Keeps an open drawer current while its reply is still streaming sources. */
  sync: (messageId: string, citations: Citation[]) => void
  close: () => void
}

export const useSourcesDrawer = create<SourcesDrawerStore>((set, get) => ({
  open: false,
  messageId: null,
  citations: [],
  onOpenDocument: undefined,

  openSources({ messageId, citations, onOpenDocument }) {
    useArtifactPanel.getState().close()
    useInlineThreadDrawer.getState().close()
    useSandboxFiles.getState().close()
    useConversationFiles.getState().close()
    set({ open: true, messageId, citations, onOpenDocument })
  },

  sync(messageId, citations) {
    if (get().messageId === messageId && get().citations !== citations) set({ citations })
  },

  close() {
    set({ open: false })
  },
}))

useAuth.subscribe((state, previous) => {
  if (state.user?.id === previous.user?.id) return
  useSourcesDrawer.setState({ open: false, messageId: null, citations: [], onOpenDocument: undefined })
})
