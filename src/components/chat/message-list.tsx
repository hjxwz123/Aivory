import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Loader2 } from '@/components/icons'
import { MessageRow } from './message-row'
import { IssueFeedbackDialog } from './issue-feedback-dialog'
import { ImageMaskEditor } from './image-mask-editor'
import { useModels } from '@/store/models'
import { apiUpload } from '@/api/client'
import { conversationsApi } from '@/api/endpoints'
import { useAuth } from '@/store/auth'
import { useConversations, MSG_PAGE, resolveArmedTurnFlags } from '@/store/conversations'
import { useSettings } from '@/store/settings'
import { useWorkspaces } from '@/store/workspaces'
import { toast } from '@/hooks/use-toast'
import { protectedFirstRoundMessageIds } from '@/lib/message-state'
import { createMessageEditImageUploader } from '@/lib/message-edit-images'
import { userCan } from '@/lib/user-permissions'
import { workspaceAllowsMessageEditing } from '@/lib/workspace-permissions'
import { GenerativeReplyProvider } from './generative-reply'
import { useConversationGenerativeReply } from '@/hooks/use-conversation-generative-reply'
import type { MessageImageSelection } from '@/hooks/use-conversation-image-share'

import type { ArtifactRef, Attachment, Conversation, MessageFeedbackInput } from '@/types/chat'

interface MessageListProps {
  conversation: Conversation
  imageSelection?: MessageImageSelection
  onGenerativeReplyAccepted?: () => void
  /** When set, expand the lazy window to include this message, scroll it into
   *  view, and briefly highlight it (content-search jump). */
  scrollToMessageId?: string
  /** Changes when the user re-selects the same search result, forcing a re-jump
   *  even though scrollToMessageId is unchanged. */
  jumpKey?: string
}

// Long transcripts render lazily: only the latest INITIAL_WINDOW turns mount;
// scrolling toward the top reveals BATCH more at a time. Keeps first paint fast
// on conversations with hundreds of messages (§ perf).
const INITIAL_WINDOW = 24
const BATCH = 24

export function MessageList({ conversation, scrollToMessageId, jumpKey, onGenerativeReplyAccepted, imageSelection }: MessageListProps) {
  const user = useAuth((s) => s.user)
  const meId = user?.id
  const conversationWorkspace = useWorkspaces((s) =>
    conversation.workspaceId
      ? s.workspaces.find((workspace) => workspace.id === conversation.workspaceId)
      : undefined,
  )
  const isWorkspaceGuest = conversationWorkspace?.role === 'guest'
  const isReadOnlyConversation = isWorkspaceGuest || conversation.archived
  const canEditInWorkspace = useWorkspaces((s) => workspaceAllowsMessageEditing(
    conversation.workspaceId,
    conversationWorkspace,
    conversation.workspaceId ? s.policies[conversation.workspaceId] : undefined,
    {
      workspacesLoaded: s.loaded,
      switching: s.switching,
      policyLoading: conversation.workspaceId ? s.policyLoading[conversation.workspaceId] : false,
      policyError: conversation.workspaceId ? s.policyErrors[conversation.workspaceId] : null,
    },
  ))
  const canEditMessages = userCan(user, 'allow_message_editing') && canEditInWorkspace
  const handleGenerativeReply = useConversationGenerativeReply(conversation, Boolean(isReadOnlyConversation), onGenerativeReplyAccepted)
  const canDeleteConversations =
    userCan(user, 'allow_conversation_deletion') &&
    (!conversation.workspaceId || conversationWorkspace?.can_delete_conversations !== false)
  const navigate = useNavigate()
  const { t } = useTranslation('chat')
  // Pull stable selectors only — keeps this component out of the per-token
  // re-render loop while streaming.
  const sendMessage = useConversations((s) => s.sendMessage)
  const regenerate = useConversations((s) => s.regenerate)
  const setActiveLeaf = useConversations((s) => s.setActiveLeaf)
  const fork = useConversations((s) => s.fork)
  const editMessageInPlace = useConversations((s) => s.editMessageInPlace)
  const setFeedback = useConversations((s) => s.setFeedback)
  const deleteMessage = useConversations((s) => s.deleteMessage)
  const loadOlderMessages = useConversations((s) => s.loadOlderMessages)
  const userMessageMarkdown = useSettings((s) => s.appearance.userMessageMarkdown)

  // ── Lazy window over the active path ──────────────────────────────────────
  const total = conversation.messages.length
  // Server has older messages beyond what's loaded (reverse pagination).
  const hasOlder = Boolean(conversation.hasOlder)
  const convId = conversation.id
  const [visible, setVisible] = useState(() => Math.min(INITIAL_WINDOW, total))
  const [reportMessageId, setReportMessageId] = useState('')
  const [imageEdit, setImageEdit] = useState<{ image: ArtifactRef; modelId: string; modelLabel: string; leafId?: string } | null>(null)
  const imageModels = useModels((state) => state.imageModels)
  const workspacePolicy = useWorkspaces((state) => conversation.workspaceId ? state.policies[conversation.workspaceId] : undefined)
  const canMaskEdit = !isReadOnlyConversation && userCan(user, 'allow_drawing') && userCan(user, 'allow_file_upload') &&
    (!conversation.workspaceId || (workspacePolicy?.AllowFileUpload !== false && workspacePolicy?.AllowDrawing !== false)) && imageModels.some((model) => model.mask_edit)
  // Pictures can be added to an edited question wherever the composer could
  // upload them: the user group and the space both allow file uploads.
  const canAddEditImages = !isReadOnlyConversation && userCan(user, 'allow_file_upload') &&
    (!conversation.workspaceId || workspacePolicy?.AllowFileUpload !== false)
  const editImageUploader = useMemo(
    () => (canAddEditImages ? createMessageEditImageUploader(convId) : undefined),
    [canAddEditImages, convId],
  )
  const handleImageEdit = useCallback((image: ArtifactRef, messageId: string) => {
    const current = useConversations.getState().conversations.find((item) => item.id === convId)
    if (!current || current.messages.some((message) => message.streaming)) {
      toast.info(t('composer.generationInProgress'))
      return
    }
    const models = useModels.getState().imageModels.filter((model) => model.enabled && model.mask_edit)
    const sourceModelId = current.messages.find((message) => message.id === messageId)?.modelId
    const selected = models.find((model) => model.id === sourceModelId) ?? models.find((model) => model.id === current.modelId) ?? models[0]
    if (!selected) return
    setImageEdit({ image, modelId: selected.id, modelLabel: selected.label, leafId: current.messages.at(-1)?.id })
  }, [convId, t])
  async function submitImageEdit(prompt: string, mask: Blob) {
    if (!imageEdit || !canMaskEdit) throw new Error('image edit unavailable')
    const target = imageEdit
    const current = () => useConversations.getState().conversations.find((item) => item.id === convId)
    const validate = () => {
      const latest = current()
      if (!latest || latest.archived || latest.messages.some((message) => message.streaming) || latest.messages.at(-1)?.id !== target.leafId ||
        !userCan(useAuth.getState().user, 'allow_drawing') || !userCan(useAuth.getState().user, 'allow_file_upload') ||
        !useModels.getState().imageModels.some((model) => model.id === target.modelId && model.mask_edit)) throw new Error('conversation changed')
    }
    validate()
    const form = new FormData()
    form.append('file', new File([mask], 'edit-mask.png', { type: 'image/png' }))
    const query = new URLSearchParams({ conversation_id: convId, model_id: target.modelId, fast: '0' })
    const uploaded = await apiUpload<{ id: string }>(`/files?${query}`, form)
    try { validate() } catch (error) {
      void conversationsApi.removeFile(convId, uploaded.id).catch(() => {})
      throw error
    }
    try { await new Promise<void>((resolve, reject) => {
      let started = false
      void sendMessage({
        conversationId: convId, text: prompt, modelId: target.modelId, fast: false,
        optimizeImagePrompt: false,
        imageEdit: { base_artifact_id: target.image.id, mask_file_id: uploaded.id },
        onAccepted: () => { started = true; resolve() },
      }).then(() => { if (!started) reject(new Error('image edit not accepted')) }, reject)
    }) } catch (error) {
      // A refused preflight can leave a local-only placeholder. Refresh before
      // retrying so the editor's captured branch still points at server state.
      await useConversations.getState().reloadActivePath(convId)
      throw error
    }
  }
  // Reset the window whenever we switch conversations.
  useEffect(() => {
    setVisible(Math.min(INITIAL_WINDOW, conversation.messages.length))
    setReportMessageId('')
    setImageEdit(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id])
  // Grow the window if new messages arrive at the tail (so streaming/regenerate
  // never get clipped) — keep at least the newest INITIAL_WINDOW shown.
  useEffect(() => {
    setVisible((v) => (v < INITIAL_WINDOW ? Math.min(INITIAL_WINDOW, total) : v))
  }, [total])

  const selectedStart = imageSelection ? conversation.messages.findIndex(message => imageSelection.selected.has(message.id)) : -1
  const start = Math.min(Math.max(0, total - visible), selectedStart >= 0 ? selectedStart : total)
  const hasMore = start > 0
  const shown = hasMore ? conversation.messages.slice(start) : conversation.messages

  // Reveal older turns when the top sentinel scrolls into view. Two stages:
  // first reveal messages already loaded but windowed out (cheap, client-side);
  // once those are exhausted, fetch the next OLDER page from the server and
  // reveal it. rootMargin pre-loads a screen early so the loader rarely shows.
  const sentinelRef = useRef<HTMLDivElement>(null)
  const loadingOlderRef = useRef(false)
  useEffect(() => {
    if (!hasMore && !hasOlder) return
    const node = sentinelRef.current
    if (!node) return
    const root = node.closest('[data-scroll-root]')
    const scroller = root as HTMLElement | null
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return
        if (hasMore) {
          setVisible((v) => Math.min(total, v + BATCH))
        } else if (hasOlder && !loadingOlderRef.current) {
          // Fetch + reveal the next older page. Capture scroll height BEFORE the
          // prepend so we can restore the viewport afterwards — this both keeps
          // the user's reading position (no jump) AND pushes the sentinel out of
          // the pre-load zone so it doesn't chain-load the whole history.
          loadingOlderRef.current = true
          const prevHeight = scroller ? scroller.scrollHeight : 0
          const prevTop = scroller ? scroller.scrollTop : 0
          void loadOlderMessages(convId).finally(() => {
            setVisible((v) => v + MSG_PAGE)
            // Two rAFs: let React commit the new rows, then anchor scroll.
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                if (scroller) scroller.scrollTop = prevTop + (scroller.scrollHeight - prevHeight)
                loadingOlderRef.current = false
              }),
            )
          })
        }
      },
      { root, rootMargin: '600px 0px 0px 0px' },
    )
    io.observe(node)
    return () => io.disconnect()
  }, [hasMore, hasOlder, total, convId, loadOlderMessages])

  // ── Jump-to-message (content search) ──────────────────────────────────────
  // The active path holds the message in conversation.messages; find its index so
  // we can pull it inside the lazy window (it may be far above the initial 24).
  const targetIdx = useMemo(
    () => (scrollToMessageId ? conversation.messages.findIndex((m) => m.id === scrollToMessageId) : -1),
    [scrollToMessageId, conversation.messages],
  )
  // Grow the window so the target — plus a little context above it — is mounted.
  useEffect(() => {
    if (targetIdx < 0) return
    setVisible((v) => Math.max(v, Math.min(total, total - targetIdx + 3)))
  }, [targetIdx, total])
  // If the searched message isn't on the active path (it lives on a sibling
  // branch the user created by editing/regenerating), the full load won't contain
  // it — tell the user instead of silently landing nowhere.
  const notFoundRef = useRef<string | null>(null)
  useEffect(() => {
    if (!scrollToMessageId || conversation.messages.length === 0 || targetIdx >= 0) return
    if (notFoundRef.current === scrollToMessageId) return
    notFoundRef.current = scrollToMessageId
    toast.info(
      t('thread.jumpOtherBranch', { defaultValue: 'That message is on a different branch of this conversation.' }),
    )
  }, [scrollToMessageId, targetIdx, conversation.messages.length, t])
  // Once the target is actually in the DOM (window wide enough), scroll it to the
  // centre and flash a highlight — once per target id.
  const jumpedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!scrollToMessageId || targetIdx < 0 || targetIdx < start) return
    // Key on id + nonce so re-selecting the same result (new jumpKey) re-jumps.
    const token = `${scrollToMessageId}@${jumpKey ?? ''}`
    if (jumpedRef.current === token) return
    const el = document.querySelector(`[data-message-id="${CSS.escape(scrollToMessageId)}"]`)
    if (!el) return
    jumpedRef.current = token
    requestAnimationFrame(() => {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
      el.classList.add('msg-jump-highlight')
      window.setTimeout(() => el.classList.remove('msg-jump-highlight'), 2200)
    })
  }, [scrollToMessageId, jumpKey, targetIdx, start])

  // Handlers are memoised on stable deps (conversation id/model + store actions)
  // so the per-token `messages` churn during streaming doesn't give MessageRow
  // new function props — which would defeat its React.memo and re-render every
  // visible row 60×/s. The two that need the latest message list read it from
  // the store at call time (a user click) instead of closing over it. (convId is
  // declared above with the window state.)
  const modelId = conversation.modelId
  // §fast-mode: edit-and-resend must stay fast in a fast conversation (else it
  // escapes to the advanced model and unmasks it). regenerate reads conv.fast
  // from the store itself, so only the edit-resend send below needs this.
  const fastMode = conversation.fast

  const handleRegenerate = useCallback(
    (assistantId: string) => void regenerate(convId, assistantId, modelId),
    [convId, modelId, regenerate],
  )

  const handleEdit = useCallback(
    (id: string, newContent: string, attachments?: Attachment[]) => {
      // §4.15 tree semantics: editing a past user message MUST open a NEW BRANCH
      // under the SAME parent. The parent is the message immediately BEFORE the
      // edited one on the rendered active path (its preceding assistant) — derive
      // it from POSITION rather than `edited.parentId`. A not-yet-reconciled
      // optimistic message has an empty `parentId`; trusting it would send
      // parent_id='' and the backend would re-root the edit onto the FIRST message
      // (the merge bug, §4.15 R3). '' is correct ONLY for a genuine root edit
      // (idx === 0). Read from the store at click time so the closure stays stable
      // across streamed tokens.
      const msgs = useConversations.getState().conversations.find((c) => c.id === convId)?.messages ?? []
      const idx = msgs.findIndex((m) => m.id === id || m.clientKey === id)
      const edited = idx >= 0 ? msgs[idx] : undefined
      if (!edited) return
      const parentId = edited.parentId ?? (idx > 0 ? msgs[idx - 1].id : '')
      const carryAtts = attachments ?? edited.attachments
      // Edit-and-resend opens a NEW branch — treat it like a fresh send and honor
      // the currently-armed composer features (deep research / verify / tool
      // policy / web search); otherwise the armed controls are silently ignored on
      // this one path while regenerate honors them.
      const armed = resolveArmedTurnFlags(modelId, convId)
      return sendMessage({
        conversationId: convId,
        text: newContent,
        modelId: edited.imageEdit ? edited.modelId : modelId,
        parentId,
        editedMessageId: edited.id,
        attachments: carryAtts,
        branch: true,
        // §fast-mode: a fast conversation forces the other features off and keeps
        // its existing fixed enabled tool behavior, skipping auto classification.
        mode: fastMode || edited.imageEdit ? undefined : armed.mode,
        verify: fastMode || edited?.imageEdit ? undefined : armed.verify,
        toolMode: fastMode ? 'enabled' : armed.toolMode,
        webSearch: fastMode ? undefined : armed.webSearch,
        selectedToolIds: armed.selectedToolIds,
        optimizeImagePrompt: armed.optimizeImagePrompt,
        imageEdit: edited.imageEdit,
        fast: edited.imageEdit ? false : fastMode,
      })
    },
    [convId, modelId, fastMode, sendMessage],
  )

  const handleSaveEdit = useCallback(
    async (id: string, newContent: string) => {
      await editMessageInPlace(convId, id, newContent)
      const edited = useConversations.getState().conversations
        .find((c) => c.id === convId)
        ?.messages.find((m) => m.id === id)
      // A saved user-question edit keeps its existing behavior: regenerate the
      // answer below it. Editing an assistant reply is a plain overwrite.
      if (edited?.role === 'user') {
        const msgs = useConversations.getState().conversations.find((c) => c.id === convId)?.messages
        const child = msgs?.find((m) => m.parentId === id && m.role === 'assistant')
        if (child) void regenerate(convId, child.id, modelId)
      }
    },
    [convId, modelId, editMessageInPlace, regenerate],
  )

  const handleBranchSwitch = useCallback(
    (leafId: string) => void setActiveLeaf(convId, leafId),
    [convId, setActiveLeaf],
  )

  // §2.7 double-submit guard: forking a long conversation copies every message
  // server-side and can take a while. Without the ref a user who sees nothing
  // happen clicks the action again — each click forks another copy.
  // Feedback is owned here: instant "forking…" info on
  // click, success/error only when the request actually resolves.
  const forkingRef = useRef(false)
  const handleFork = useCallback(
    (leafId: string) => {
      if (forkingRef.current) return
      forkingRef.current = true
      toast.info(t('actions.forking', { defaultValue: 'Forking to a new conversation…' }))
      void fork(convId, leafId)
        .then((created) => {
          if (created) {
            toast.success(t('actions.forked', { defaultValue: 'Forked to a new conversation' }))
            navigate(`/chat/${created.id}`)
          } else {
            toast.error(t('actions.forkFailed', { defaultValue: 'Could not fork the conversation' }))
          }
        })
        .finally(() => {
          forkingRef.current = false
        })
    },
    [convId, fork, navigate, t],
  )

  const handleFeedback = useCallback(
    (id: string, input: MessageFeedbackInput) => setFeedback(convId, id, input),
    [convId, setFeedback],
  )

  const handleDelete = useCallback(
    (id: string) => void deleteMessage(convId, id),
    [convId, deleteMessage],
  )

  const handleReport = useCallback((id: string) => {
    setReportMessageId(id)
  }, [])

  // §first-exchange: the opening question and its answer anchor the conversation
  // and must never be deletable. Deletion is round-based — removing EITHER the
  // question or its answer drops the whole exchange — so both the first user turn
  // and its first assistant reply are protected. Derived by role (not index 0/1)
  // so a leading system turn can't shift the target. Only meaningful once the
  // true root is loaded: while older turns are still paginated out (`hasOlder`)
  // the opening exchange isn't rendered, so there's nothing here to guard.
  const protectedFirstRoundIds = useMemo(() => {
    return protectedFirstRoundMessageIds(conversation)
  }, [conversation])

  return (
    <div
      className="chat-thread flex flex-col px-[var(--layout-gutter-mobile)] sm:px-6 lg:px-8 py-8 mx-auto w-full max-w-[var(--layout-message-max-w)]"
      aria-live="polite"
      aria-atomic="false"
      aria-relevant="additions text"
    >
      {hasMore || hasOlder ? (
        <div ref={sentinelRef} className="flex items-center justify-center py-2 text-[12px] text-[var(--color-fg-subtle)]">
          <Loader2 size={14} className="mr-2 animate-spin" aria-hidden />
          {t('thread.loadingEarlier', { defaultValue: 'Loading earlier messages…' })}
        </div>
      ) : null}
      {shown.map((m) => (
        <div key={m.clientKey ?? m.id} data-image-share-row={imageSelection ? m.id : undefined} className={imageSelection ? `flex min-w-0 items-start gap-3 rounded-lg p-2 -mx-2 ${imageSelection.selected.has(m.id) ? 'bg-[color-mix(in_oklch,var(--color-accent)_7%,transparent)]' : ''}` : 'contents'}>
          {imageSelection && m.role !== 'system' && <input type="checkbox" checked={imageSelection.selected.has(m.id)} disabled={imageSelection.disabled || m.streaming || m.localOnly} onChange={() => imageSelection.toggle(m.id)} aria-label={t('shareImage.selectMessage', { role: m.role === 'user' ? t('private.you') : t('assistant') })} className="mt-2 size-4 shrink-0 accent-[var(--color-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] [color-scheme:light] dark:[color-scheme:dark]" />}
          <div className={imageSelection ? 'min-w-0 flex-1' : 'contents'}>
        <GenerativeReplyProvider
          messageId={m.id}
          onReply={handleGenerativeReply}
          status={imageSelection || isReadOnlyConversation || m.role !== 'assistant' ? 'readonly' : m.streaming ? 'streaming' : conversation.messages.at(-1)?.id !== m.id ? 'answered' : 'ready'}
        >
          <MessageRow
            message={m}
            readOnly={Boolean(imageSelection)}
            onRegenerate={isReadOnlyConversation ? undefined : handleRegenerate}
            onEdit={isReadOnlyConversation ? undefined : handleEdit}
            editImages={editImageUploader}
            onImageEdit={canMaskEdit ? handleImageEdit : undefined}
            onSaveEdit={isReadOnlyConversation || !canEditMessages ? undefined : handleSaveEdit}
            onFeedback={isWorkspaceGuest ? undefined : handleFeedback}
            onReport={isWorkspaceGuest ? undefined : handleReport}
            onBranchSwitch={isWorkspaceGuest ? undefined : handleBranchSwitch}
            onFork={isWorkspaceGuest ? undefined : handleFork}
            onDelete={
              // §first-exchange: the opening question + its answer can never be
              // deleted, whoever owns the conversation.
              isWorkspaceGuest || !canDeleteConversations || protectedFirstRoundIds.has(m.id)
                ? undefined
                : // §workspaces: hide the delete-round affordance on turns the member
                  // cannot delete (server enforces author-or-creator regardless). In a
                  // shared conversation: the creator moderates everything; others only
                  // their own user turns (assistant rows have no author -> hidden).
                  !conversation.workspaceId || conversation.creatorId === meId || (m.role === 'user' && m.authorId === meId)
                  ? handleDelete
                  : undefined
            }
            userMessageMarkdown={userMessageMarkdown}
          />
        </GenerativeReplyProvider>
          </div>
        </div>
      ))}
      <IssueFeedbackDialog
        open={Boolean(reportMessageId)}
        messageId={reportMessageId}
        onOpenChange={(open) => {
          if (!open) setReportMessageId('')
        }}
      />
      {imageEdit ? <ImageMaskEditor key={imageEdit.image.id} image={imageEdit.image} modelLabel={imageEdit.modelLabel} onClose={() => setImageEdit(null)} onSubmit={submitImageEdit} /> : null}
    </div>
  )
}
