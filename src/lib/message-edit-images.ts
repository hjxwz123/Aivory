import { apiUpload } from '@/api/client'
import { conversationsApi } from '@/api/endpoints'
import { prepareImageForUpload } from '@/lib/image-upload'
import { getUploadLimits, imageUploadSizing } from '@/lib/upload-policy'
import type { Attachment } from '@/types/chat'

/**
 * Adds pictures to a past question while it is being edited. The editing row
 * only shows and removes them; the list owns the conversation, so it builds
 * this and passes it down when the user may upload files there.
 */
export interface MessageEditImageUploader {
  /** Never aborted midway: a request cut off after the server stored the
   *  file would leave a draft nobody can name, so the row lets it finish and
   *  discards the result when the edit is gone. `messageId` is the question
   *  being edited: the picture joins that question's branch, which the edit
   *  sends from, rather than the reply the conversation shows. */
  upload: (file: File, messageId: string) => Promise<Attachment>
  /** Deletes pictures uploaded during an edit that was not sent. */
  discard: (ids: string[]) => void
}

/**
 * An edit uploads each picture as an unsent draft of the conversation, like
 * the composer: drafts are private to the uploader, and "Save & resend"
 * commits the ones it carries with the new question. Pictures the user drops
 * from the edit, or an edit that is cancelled, must be discarded again: the
 * server refuses a later question while a draft of the conversation is left
 * unsent, and the composer would pick leftover drafts up after a reload.
 */
export function createMessageEditImageUploader(conversationId: string): MessageEditImageUploader {
  return {
    async upload(file, messageId) {
      const prepared = await prepareImageForUpload(file, imageUploadSizing(await getUploadLimits()))
      const form = new FormData()
      form.append('file', prepared)
      const query = new URLSearchParams({ conversation_id: conversationId, draft: '1', branch_message_id: messageId })
      const uploaded = await apiUpload<{ id: string; url?: string; filename?: string; size_bytes?: number }>(
        `/files?${query.toString()}`, form,
      )
      return {
        id: uploaded.id,
        name: uploaded.filename || prepared.name,
        kind: 'image',
        size: uploaded.size_bytes ?? prepared.size,
        previewUrl: uploaded.url || `/api/files/${encodeURIComponent(uploaded.id)}`,
      }
    },
    discard(ids) {
      for (const id of ids) void conversationsApi.removeFile(conversationId, id).catch(() => {})
    },
  }
}
