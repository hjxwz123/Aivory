import { create } from 'zustand'
import { conversationsApi } from '@/api/endpoints'
import type { ApiSandboxFile, SandboxUnavailableReason } from '@/api/types'
import { sandboxParentPath } from '@/lib/sandbox-browser'
import { useConversationFiles } from './conversation-files'
import { useArtifactPanel } from './artifact-panel'
import { useInlineThreadDrawer } from './inline-thread'
import { useSourcesDrawer } from './sources-drawer'
import { useAuth } from './auth'

interface SandboxFilesStore {
  open: boolean
  conversationId: string | null
  files: ApiSandboxFile[]
  session: string
  currentPath: string
  loading: boolean
  unavailable: boolean
  unavailableReason: SandboxUnavailableReason | ''
  error: boolean
  openDrawer: (conversationId: string) => void
  close: () => void
  load: (conversationId?: string) => Promise<void>
  enter: (path: string) => void
  up: () => void
}

export const useSandboxFiles = create<SandboxFilesStore>((set, get) => ({
  open: false,
  conversationId: null,
  files: [],
  session: '',
  currentPath: '',
  loading: false,
  unavailable: false,
  unavailableReason: '',
  error: false,

  openDrawer(conversationId) {
    useConversationFiles.getState().close()
    useArtifactPanel.getState().close()
    useInlineThreadDrawer.getState().close()
    useSourcesDrawer.getState().close()
    set({
      open: true,
      conversationId,
      files: [],
      session: '',
      currentPath: '',
      unavailable: false,
      unavailableReason: '',
      error: false,
    })
    void get().load(conversationId)
  },

  close() {
    set({ open: false })
  },

  async load(requestedConversationId) {
    const conversationId = requestedConversationId ?? get().conversationId
    if (!conversationId) return
    set({ loading: true, error: false })
    try {
      const result = await conversationsApi.sandboxFiles(conversationId)
      if (get().conversationId !== conversationId) return
      set({
        files: result.files ?? [],
        session: result.session ?? '',
        unavailable: result.unavailable === true,
        unavailableReason: result.unavailable ? result.unavailable_reason ?? '' : '',
      })
    } catch {
      if (get().conversationId === conversationId) {
        set({ files: [], session: '', unavailable: false, unavailableReason: 'service_unavailable', error: true })
      }
    } finally {
      if (get().conversationId === conversationId) set({ loading: false })
    }
  },

  enter(path) {
    set({ currentPath: path })
  },

  up() {
    set((state) => ({ currentPath: sandboxParentPath(state.currentPath) }))
  },
}))

useAuth.subscribe((state, previous) => {
  if (state.user?.id === previous.user?.id) return
  useSandboxFiles.setState({ open: false, conversationId: null, files: [], session: '',
    currentPath: '', loading: false, unavailable: false, unavailableReason: '', error: false })
})
