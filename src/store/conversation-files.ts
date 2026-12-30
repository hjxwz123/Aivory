import { randomUUID } from '@/lib/random-uuid'
import { create } from 'zustand'
import { conversationsApi } from '@/api/endpoints'
import { apiUpload } from '@/api/client'
import type { ApiConversationFile } from '@/api/types'
import { useArtifactPanel } from './artifact-panel'
import { useInlineThreadDrawer } from './inline-thread'
import { useSandboxFiles } from './sandbox-files'
import { useSourcesDrawer } from './sources-drawer'
import { useAuth } from './auth'

/**
 * conversation-files — drives the right-side drawer that lists every file the
 * conversation actually references (§ conversation files). The user can upload
 * new files (same effect as attaching in the composer) or remove ones the model
 * should stop seeing. Only one right-edge drawer is visible at a time, so opening
 * this one closes the HTML preview + inline-thread drawers (and they close this).
 */
interface ConversationFilesStore {
  open: boolean
  conversationId: string | null
  files: ApiConversationFile[]
  loading: boolean
  cancelUpload?: () => void
  uploading: boolean
  uploadJob: { name: string; progress: number; phase: 'uploading' | 'processing' } | null
  openDrawer: (conversationId: string) => void
  close: () => void
  load: (conversationId: string) => Promise<void>
  upload: (files: FileList | File[]) => Promise<void>
  remove: (fileId: string) => Promise<void>
}

export const useConversationFiles = create<ConversationFilesStore>((set, get) => ({
  open: false,
  conversationId: null,
  files: [],
  loading: false,
  uploading: false,
  uploadJob: null,

  openDrawer(conversationId) {
    // Mutual exclusion: the right-edge drawers share the same column.
    useArtifactPanel.getState().close()
    useInlineThreadDrawer.getState().close()
    useSandboxFiles.getState().close()
    useSourcesDrawer.getState().close()
    set({ open: true, conversationId })
    void get().load(conversationId)
  },

  close() {
    set({ open: false })
  },

  async load(conversationId) {
    set({ loading: true })
    try {
      const files = await conversationsApi.listFiles(conversationId)
      // Guard against a late response after the drawer moved to another chat.
      if (get().conversationId === conversationId) set({ files })
    } catch {
      if (get().conversationId === conversationId) set({ files: [] })
    } finally {
      if (get().conversationId === conversationId) set({ loading: false })
    }
  },

  async upload(files) {
    const convId = get().conversationId
    if (!convId) return
    const list = Array.from(files)
    if (!list.length) return
    if (get().uploading) return
    let cancelled = false
    set({ uploading: true })
    try {
      for (const file of list) {
        set({ uploadJob: { name: file.name, progress: 0, phase: 'uploading' } })
        const form = new FormData()
        form.append('file', file)
        // Mirror the composer: anything that isn't an image is ingested as a
        // conversation-scoped RAG document so the model can read it.
        const uploadId = randomUUID()
        const controller = new AbortController()
        set({ cancelUpload: () => {
          cancelled = true
          controller.abort()
          void conversationsApi.cancelUpload(convId, uploadId).catch(() => {})
        } })
        const qs = new URLSearchParams({ conversation_id: convId, rag: '1', upload_id: uploadId })
        await apiUpload(`/files?${qs.toString()}`, form, {
          signal: controller.signal,
          onProgress: (progress) => {
            if (typeof progress.percent !== 'number') return
            set({ uploadJob: { name: file.name, progress: progress.percent, phase: 'uploading' } })
          },
        })
        if (cancelled) throw new DOMException('Aborted', 'AbortError')
        set({ cancelUpload: undefined, uploadJob: { name: file.name, progress: 100, phase: 'processing' } })
      }
    } finally {
      set({ uploading: false, uploadJob: null, cancelUpload: undefined })
      if (get().conversationId === convId) await get().load(convId)
    }
  },

  async remove(fileId) {
    const convId = get().conversationId
    if (!convId) return
    // Optimistic removal — the model stops referencing it immediately in the UI.
    const prev = get().files
    set({ files: prev.filter((f) => f.id !== fileId) })
    try {
      await conversationsApi.removeFile(convId, fileId)
    } catch {
      // Roll back on failure.
      if (get().conversationId === convId) set({ files: prev })
      throw new Error('remove failed')
    }
  },
}))

useAuth.subscribe((state, previous) => {
  if (state.user?.id === previous.user?.id) return
  useConversationFiles.setState({ open: false, conversationId: null, files: [],
    loading: false, uploading: false, uploadJob: null, cancelUpload: undefined })
})
