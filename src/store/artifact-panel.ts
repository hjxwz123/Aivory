import { create } from 'zustand'
import { useInlineThreadDrawer } from './inline-thread'
import { useConversationFiles } from './conversation-files'
import { useSandboxFiles } from './sandbox-files'
import { useSourcesDrawer } from './sources-drawer'
import type { Attachment } from '@/types/chat'
import { useAuth } from './auth'
import { sameAssets, type WebArtifactAsset } from '@/lib/web-artifact-files'

/**
 * One right-edge Artifact panel, two kinds of source.
 *
 * - `html`: a live HTML code block (identified by `sourceKey`, derived from
 *   message id + block index). While the message streams, the owning block
 *   keeps pushing fresh markup through `syncHtml`.
 * - `file`: a conversation attachment, sandbox output, or knowledge-base
 *   document, fetched once and rendered by the shared DocumentPreview.
 *
 * Both used to live in separate surfaces (a side panel and a centered dialog);
 * unifying them keeps the conversation readable while a document is open.
 */
export type ArtifactSource =
  | {
      type: 'html'
      sourceKey: string
      html: string
      shareable: boolean
      /** Stylesheets and scripts from sibling code blocks the page loads by name. */
      assets?: WebArtifactAsset[]
    }
  | {
      type: 'file'
      name: string
      url: string
      kind: Attachment['kind']
      authenticated: boolean
      attachmentId?: string
      /**
       * Declared type when the filename alone is inconclusive — a tool artifact
       * carries its real MIME type (the SSE/artifact block `summary`) instead of
       * an upload's `kind`, which has no Office members. DocumentPreview reads it
       * as the backend kind, matching how Files passes `file.mime_type`.
       */
      backendKind?: string
      onLoadError?: (status?: number) => void
      /**
       * Fetches the bytes itself, for endpoints that need a signed request
       * (the Files page). Rejects with an ApiError so `onLoadError` gets the status.
       */
      load?: (signal: AbortSignal) => Promise<Blob>
    }

interface ArtifactPanelStore {
  open: boolean
  source: ArtifactSource | null
  openArtifact: (source: ArtifactSource) => void
  /** Update markup without stealing ownership — no-op unless `sourceKey` owns the panel. */
  syncHtml: (sourceKey: string, html: string, shareable?: boolean, assets?: WebArtifactAsset[]) => void
  close: () => void
}

export const useArtifactPanel = create<ArtifactPanelStore>((set, get) => ({
  open: false,
  source: null,
  openArtifact(source) {
    // Mutual exclusion: only one right-edge drawer at a time.
    useInlineThreadDrawer.getState().close()
    useConversationFiles.getState().close()
    useSandboxFiles.getState().close()
    useSourcesDrawer.getState().close()
    set({ open: true, source })
  },
  syncHtml(sourceKey, html, shareable = false, assets = []) {
    const { source } = get()
    if (!source || source.type !== 'html' || source.sourceKey !== sourceKey) return
    if (source.html === html && source.shareable === shareable && sameAssets(source.assets, assets)) return
    set({ source: { type: 'html', sourceKey, html, shareable, assets } })
  },
  close() {
    set({ open: false })
  },
}))

/**
 * Blocks that already popped the panel once. Lives outside the store so a
 * user closing the panel mid-stream isn't fought by the next token tick —
 * each streaming HTML block auto-opens at most once per session.
 */
const autoOpened = new Set<string>()

useAuth.subscribe((state, previous) => {
  if (state.user?.id === previous.user?.id) return
  autoOpened.clear()
  useArtifactPanel.setState({ open: false, source: null })
})

export function autoOpenPreview(sourceKey: string, html: string, assets: WebArtifactAsset[] = []): void {
  if (autoOpened.has(sourceKey)) {
    useArtifactPanel.getState().syncHtml(sourceKey, html, false, assets)
    return
  }
  autoOpened.add(sourceKey)
  useArtifactPanel.getState().openArtifact({ type: 'html', sourceKey, html, shareable: false, assets })
}
