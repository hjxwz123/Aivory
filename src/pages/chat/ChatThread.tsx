import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { MoreHorizontal, Pencil, Share2, Star, Trash2, Archive, ArrowDown, FolderKanban, Loader2, Menu, Files, GitBranch, Globe2, LockKeyhole, SquareTerminal, Link2, Image, FileText, ChevronLeft, ChevronRight } from '@/components/icons'
import { Composer } from '@/components/chat/composer'
import { MessageList } from '@/components/chat/message-list'
import { UserMenu } from '@/components/sidebar/sidebar'
import { InlineThreadLayer } from '@/components/chat/inline-thread-layer'
import { ModelPicker } from '@/components/chat/model-picker'
import { RenameConversationDialog } from '@/components/chat/rename-conversation-dialog'
import { ShareConversationDialog } from '@/components/chat/share-conversation-dialog'
import { ConversationImagePreviewDialog, ImageShareToolbar } from '@/components/chat/conversation-image-share'
import { useConversationShare } from '@/hooks/use-conversation-share'
import { EmptyState } from '@/components/ui/empty-state'
import { Button } from '@/components/ui/button'
import { PanelFallback } from '@/components/ui/panel-fallback'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from '@/components/ui/dropdown-menu'
import { Tooltip } from '@/components/ui/tooltip'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Sheet, SheetContent } from '@/components/ui/sheet'
import { useConversations } from '@/store/conversations'
import { useModels } from '@/store/models'
import { useProjects } from '@/store/projects'
import { useUI } from '@/store/ui'
import { useWorkspaces } from '@/store/workspaces'
import { useAuth } from '@/store/auth'
import { useConversationFiles } from '@/store/conversation-files'
import { useSandboxFiles } from '@/store/sandbox-files'
import { useMediaQuery } from '@/hooks/use-media-query'
import { formatDocumentTitle, useDocumentTitle } from '@/hooks/use-document-title'
import { toast } from '@/hooks/use-toast'
import { ConversationOutline } from '@/components/chat/conversation-outline'
import { ConversationMinimap } from '@/components/chat/conversation-minimap'
import { accentClasses } from '@/lib/project-helpers'
import { cn, truncate } from '@/lib/utils'
import { userCan } from '@/lib/user-permissions'
import { workspaceCapabilitiesForScope } from '@/lib/workspace-permissions'
import { findSelectedModel } from '@/lib/model-selection'
import { chatScrollState, reconcileChatScroll } from '@/lib/chat-scroll'
import type { Attachment } from '@/types/chat'
import type { ToolMode } from '@/lib/tool-mode'

export default function ChatThread() {
  const { id } = useParams<{ id: string }>()
  // `?m=<messageId>` (set by the command-menu content search) asks the thread to
  // open scrolled to a specific message instead of pinned to the bottom.
  const [searchParams] = useSearchParams()
  const jumpTo = searchParams.get('m') || undefined
  // Nonce that changes when the user re-selects the same search result, so the
  // jump re-fires even though the message id (?m=) is unchanged.
  const jumpKey = searchParams.get('j') || undefined
  const navigate = useNavigate()
  const { t } = useTranslation(['chat', 'common', 'projects', 'kb'])
  const currentAccountId = useAuth((s) => s.user?.id ?? null)
  const conversation = useConversations((s) => s.accountId === currentAccountId
    ? s.conversations.find((c) => c.id === id) : undefined)
  useDocumentTitle(
    conversation
      ? formatDocumentTitle(conversation.title.trim() || t('untitled'), t('common:appName'))
      : undefined,
  )
  const [loadStatus, setLoadStatus] = useState<'idle' | 'loading' | 'done'>('idle')
  const loadOne = useConversations((s) => s.loadOne)
  const loadInlineThreads = useConversations((s) => s.loadInlineThreads)
  const setModel = useConversations((s) => s.setModel)
  const setFast = useConversations((s) => s.setFast)
  const setKBs = useConversations((s) => s.setKBs)
  const setConversationPublic = useConversations((s) => s.setConversationPublic)
  const star = useConversations((s) => s.toggleStar)
  const remove = useConversations((s) => s.deleteConversation)
  const archive = useConversations((s) => s.archiveConversation)
  const sendMessage = useConversations((s) => s.sendMessage)
  const abortStream = useConversations((s) => s.abortStream)
  const user = useAuth((s) => s.user)
  const meId = user?.id
  const canShare = userCan(user, 'allow_sharing')
  const project = useProjects((s) =>
    conversation?.projectId ? s.projects.find((p) => p.id === conversation.projectId) : undefined,
  )
  const loadProject = useProjects((s) => s.loadOne)

  // Project list rows intentionally omit documents. Hydrate a project-backed
  // thread before deciding whether its dedicated KB has anything to search.
  useEffect(() => {
    const projectID = conversation?.projectId
    if (!projectID || !project || project.canUploadFiles !== undefined) return
    void loadProject(projectID)
  }, [conversation?.projectId, loadProject, project])

  const isDesktop = useMediaQuery('(min-width: 1024px)')
  const openNav = useUI((s) => s.setNavOpen)
  // §workspaces: a space switch replaces the conversations cache with summary
  // rows (no messages) without changing the route id — re-hydrate when the
  // switch settles. switchTo() flips `switching` false only AFTER the new
  // space's list landed, so this loadOne can't be clobbered by that fetch.
  const wsSwitching = useWorkspaces((s) => s.switching)
  const conversationWorkspace = useWorkspaces((s) =>
    conversation?.workspaceId
      ? s.workspaces.find((workspace) => workspace.id === conversation.workspaceId)
      : undefined,
  )
  const conversationWorkspacePolicy = useWorkspaces((s) =>
    conversation?.workspaceId ? s.policies[conversation.workspaceId] : undefined,
  )
  const workspacesLoaded = useWorkspaces((s) => s.loaded)
  const conversationPolicyLoading = useWorkspaces((s) =>
    conversation?.workspaceId ? s.policyLoading[conversation.workspaceId] === true : false,
  )
  const conversationPolicyError = useWorkspaces((s) =>
    conversation?.workspaceId ? s.policyErrors[conversation.workspaceId] : null,
  )
  const workspaceCaps = workspaceCapabilitiesForScope(
    conversation?.workspaceId,
    conversationWorkspacePolicy,
    {
      workspacesLoaded,
      policyLoading: conversationPolicyLoading,
      switching: wsSwitching,
      policyError: conversationPolicyError,
    },
  )
  const canUseKnowledgeBases = userCan(user, 'allow_knowledge_bases') &&
    workspaceCaps.knowledgeBases
  const isWorkspaceGuest = conversationWorkspace?.role === 'guest'
  const canDeleteConversations =
    userCan(user, 'allow_conversation_deletion') &&
    (!conversation?.workspaceId || conversationWorkspace?.can_delete_conversations !== false)
  const openFilesDrawer = useConversationFiles((s) => s.openDrawer)
  const closeFilesDrawer = useConversationFiles((s) => s.close)
  const filesDrawerOpen = useConversationFiles((s) => s.open)
  const openSandboxDrawer = useSandboxFiles((s) => s.openDrawer)
  const closeSandboxDrawer = useSandboxFiles((s) => s.close)
  const sandboxDrawerOpen = useSandboxFiles((s) => s.open)
  // On mobile this page renders one combined bar (menu + title + controls), so
  // tell the layout to drop its standalone brand bar while we're mounted.
  useEffect(() => {
    useUI.getState().setPageOwnsTopBar(true)
    return () => useUI.getState().setPageOwnsTopBar(false)
  }, [])

  const scrollRef = useRef<HTMLDivElement>(null)
  const canShareFiles = canShare && userCan(user, 'allow_conversation_export') && !isWorkspaceGuest
  const fileShare = useConversationShare(conversation, canShareFiles)
  // Tracks the conversation id we've already positioned at the bottom, so the
  // instant "jump to newest" only runs once per conversation (not on every
  // streaming token).
  const positionedFor = useRef<string | null>(null)
  const [autoFollow, setAutoFollow] = useState(true)
  // ResizeObserver callbacks run outside React's render cycle. Keep the latest
  // follow intent in a ref so async document/citation/composer reflows never use
  // a stale closure and pull a user who is reading older messages back down.
  const autoFollowRef = useRef(true)
  const [showJump, setShowJump] = useState(false)
  const [conversationScrolled, setConversationScrolled] = useState(false)

  const [renaming, setRenaming] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmPrivate, setConfirmPrivate] = useState(false)
  const [visibilityBusy, setVisibilityBusy] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [outlineOpen, setOutlineOpen] = useState(false)
  // Mobile: the thread's secondary actions (outline / files / rename / share /
  // archive / delete) collapse into one trailing overflow that opens this bottom
  // action Sheet, keeping the header a calm three-zone bar (§ mobile redesign).
  const [actionsOpen, setActionsOpen] = useState(false)
  const [mobileShareOptions, setMobileShareOptions] = useState(false)
  const streaming = useMemo(
    () => conversation?.messages.some((m) => m.streaming),
    [conversation?.messages],
  )

  useEffect(() => {
    if (conversationWorkspace?.can_private_conversations === false) setConfirmPrivate(false)
  }, [conversationWorkspace?.can_private_conversations])

  useEffect(() => {
    const workspaceId = conversation?.workspaceId
    if (!workspaceId) return
    const state = useWorkspaces.getState()
    if (state.policies[workspaceId] || state.policyLoading[workspaceId]) return
    void state.loadPolicy(workspaceId)
  }, [conversation?.workspaceId])

  useEffect(() => {
    if (!canDeleteConversations) setConfirmDelete(false)
  }, [canDeleteConversations])

  // A role can change while this route stays mounted. Close any already-open
  // mutation surface immediately; otherwise promoting the user later could
  // resurrect a stale delete/rename/share dialog from before the downgrade.
  useEffect(() => {
    if (!isWorkspaceGuest) return
    setRenaming(false)
    setConfirmDelete(false)
    setConfirmPrivate(false)
    setShareOpen(false)
    setOutlineOpen(false)
  }, [isWorkspaceGuest])

  // Hydrate the active conversation + its messages from the backend whenever
  // the id changes — and again after a workspace switch settles (the switch
  // replaced this conversation's cache entry with a message-less summary row).
  useEffect(() => {
    if (!id || !currentAccountId || wsSwitching) return
    let active = true
    setLoadStatus('loading')
    // Jumping to a specific message needs the whole path loaded so the target is
    // present; a normal open paginates (latest page, older on scroll-up).
    Promise.all([loadOne(id, { full: Boolean(jumpTo) }), loadInlineThreads(id)]).finally(() => {
      if (active) setLoadStatus('done')
    })
    return () => { active = false }
  }, [id, currentAccountId, jumpTo, wsSwitching, loadOne, loadInlineThreads])

  useEffect(() => {
    // When jumping to a specific message, don't auto-follow/pin to the bottom —
    // MessageList scrolls to the target instead. Mark the conversation as already
    // positioned so a later scroll-to-bottom follows the tail smoothly rather than
    // snapping (the bottom-pin first-load path is for fresh opens, not jumps).
    const shouldFollow = !jumpTo
    autoFollowRef.current = shouldFollow
    setAutoFollow(shouldFollow)
    setShowJump(false)
    setConversationScrolled(false)
    setOutlineOpen(false)
    positionedFor.current = jumpTo ? (id ?? null) : null
  }, [id, jumpTo])

  const applyScrollState = useCallback((el: HTMLDivElement) => {
    const state = chatScrollState(el)
    autoFollowRef.current = state.atBottom
    setAutoFollow((current) => (current === state.atBottom ? current : state.atBottom))
    setShowJump((current) => (current === state.showJump ? current : state.showJump))
    setConversationScrolled((current) => (current === state.scrolled ? current : state.scrolled))
    return state
  }, [])

  // Hard-pin the scroller to the bottom across the next few frames. Late-laying-out
  // content (an empty assistant bubble that fills in, code blocks, math, images)
  // grows the transcript after the first jump, and a one-shot scroll would strand
  // the view part-way up — which, with the lazy window, reads as the oldest message.
  const pinToBottom = useCallback(() => {
    const el = scrollRef.current
    if (!el) return () => { }
    autoFollowRef.current = true
    setAutoFollow(true)
    const pin = () => {
      reconcileChatScroll(el, true)
      applyScrollState(el)
    }
    pin()
    const raf = requestAnimationFrame(() => {
      pin()
      requestAnimationFrame(pin)
    })
    const tmo = window.setTimeout(pin, 150)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(tmo)
    }
  }, [applyScrollState])

  // Keep the newest message in view. The first load of a conversation pins
  // instantly; afterwards we follow the tail smoothly while the user is parked at
  // the bottom (autoFollow). Sending forces a pin in `submit` directly, so it
  // never depends on this effect's timing.
  useEffect(() => {
    if (!autoFollow) return
    const el = scrollRef.current
    if (!el || !conversation?.messages.length) return

    const firstLoad = positionedFor.current !== conversation.id
    if (firstLoad) {
      positionedFor.current = conversation.id
      return pinToBottom()
    }
    el.scrollTo({ top: el.scrollHeight, behavior: streaming ? 'auto' : 'smooth' })
  }, [conversation?.id, conversation?.messages, autoFollow, streaming, pinToBottom])

  function handleScroll(e: React.UIEvent<HTMLDivElement>) {
    applyScrollState(e.currentTarget)
  }

  // Document ingestion, RAG citations/reasoning collapsing, image decoding, the
  // bounded post-stream path reload, and attachment chips changing composer
  // height all resize the transcript without necessarily emitting `scroll`.
  // Preserve a real bottom follow across those reflows; otherwise only refresh
  // the arrow/fade state and leave an upward-reading user exactly where they are.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return

    let frame = 0
    const reconcile = () => {
      if (frame) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        frame = 0
        const state = reconcileChatScroll(el, autoFollowRef.current)
        autoFollowRef.current = state.atBottom
        setAutoFollow((current) => (current === state.atBottom ? current : state.atBottom))
        setShowJump((current) => (current === state.showJump ? current : state.showJump))
        setConversationScrolled((current) => (current === state.scrolled ? current : state.scrolled))
      })
    }

    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reconcile)
    observer?.observe(el)
    if (el.firstElementChild instanceof HTMLElement) observer?.observe(el.firstElementChild)
    window.addEventListener('resize', reconcile)
    reconcile()

    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', reconcile)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [conversation?.id, conversation?.messages.length, loadStatus])

  if (!conversation) {
    // A workspace switch transiently drops the open conversation from the
    // cache before the settle-refire re-hydrates it — show the spinner, not a
    // premature "conversation not found".
    if (loadStatus !== 'done' || wsSwitching) {
      return <PanelFallback scope="fill" />
    }
    return (
      <div className="flex-1 grid place-items-center">
        <EmptyState
          title={t('chat:thread.notFoundTitle')}
          description={t('chat:thread.notFoundBody')}
          action={
            <Button onClick={() => navigate('/chat')}>{t('chat:thread.goToChat')}</Button>
          }
        />
      </div>
    )
  }

  function submit(
    text: string,
    attachments: Attachment[],
    opts: {
      mode?: 'default' | 'deep-research' | 'canvas'
      params?: Record<string, unknown>
      imageStyleId?: string
      optimizeImagePrompt?: boolean
      verify?: boolean
      toolMode: ToolMode
      webSearch?: boolean
      selectedUserSkillIds?: string[]
      disabledModelSkillIds?: string[]
      selectedToolIds?: string[]
      fast?: boolean
    },
  ) {
    if (!conversation) return
    if (conversation.archived) {
      toast.info(t('chat:thread.archivedSendHint', { defaultValue: 'Please unarchive this conversation before sending a message.' }))
      return
    }
    void sendMessage({
      conversationId: conversation.id,
      text,
      modelId: conversation.modelId,
      attachments,
      mode: opts.mode,
      params: opts.params,
      imageStyleId: opts.imageStyleId,
      optimizeImagePrompt: opts.optimizeImagePrompt,
      verify: opts.verify,
      toolMode: opts.toolMode,
      webSearch: opts.webSearch,
      selectedUserSkillIds: opts.selectedUserSkillIds,
      disabledModelSkillIds: opts.disabledModelSkillIds,
      selectedToolIds: opts.selectedToolIds,
      fast: opts.fast,
    })
    // Force the view to the freshly appended turn now — don't rely on the
    // auto-follow effect, whose scroll a content reflow or a stale autoFollow
    // can defeat (leaving the lazy list parked on the oldest message).
    setAutoFollow(true)
    setShowJump(false)
    pinToBottom()
  }

  function stopAll() {
    if (!conversation) return
    // The composer belongs to the active visible branch. Stop its newest live
    // assistant only; an older sibling may still be generating off-path and must
    // continue independently.
    for (let index = conversation.messages.length - 1; index >= 0; index--) {
      const message = conversation.messages[index]
      if (message.role === 'assistant' && message.streaming) {
        abortStream(message.id)
        return
      }
    }
  }

  function jumpToBottom() {
    const el = scrollRef.current
    autoFollowRef.current = true
    setAutoFollow(true)
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  // §model switch: switching to a model that can't read images while the
  // conversation already holds image messages silently drops those images from
  // every later request. Warn once (bottom-right toast); the server strips them.
  function warnIfImagesWillBeIgnored() {
    if (!conversation) return
    const hasHistoryImages = conversation.messages.some(
      (m) => m.role === 'user' && (m.attachments ?? []).some((a) => a.kind === 'image'),
    )
    if (!hasHistoryImages) return
    toast.warning(
      t('chat:composer.imagesWillBeIgnored', {
        defaultValue: 'This model doesn\'t support image input. Images in this conversation will be ignored.',
      }),
    )
  }

  function modelReadsImages(id: string): boolean {
    if (!id) return false
    const { models, imageModels, visionAvailable } = useModels.getState()
    const model = findSelectedModel(id, models, imageModels)
    // kind=image models always accept reference images (composer: resolveImageAttachmentCapability).
    if (model && (model.kind === 'image' || model.vision)) return true
    // §4.6: with a vision model configured they are read, not dropped.
    return visionAvailable
  }

  // §2.3-D cross-vendor downgrade: only warn when switching provider type.
  // Same-provider swaps (Sonnet → Opus) keep raw replay + full fidelity.
  // Shared by the desktop toolbar and the mobile header's model label.
  function handleModelChange(nextId: string) {
    if (!conversation || isWorkspaceGuest) return
    const all = useModels.getState().models
    const cur = all.find((m) => m.id === conversation.modelId)
    const next = all.find((m) => m.id === nextId)
    const sameProvider = cur && next && cur.channel_id === next.channel_id
    void setModel(conversation.id, nextId)
    if (!sameProvider) {
      toast.success(t('chat:thread.modelSwitched'), t('chat:thread.modelSwitchedBody'))
    }
    if (nextId !== conversation.modelId && !modelReadsImages(nextId)) {
      warnIfImagesWillBeIgnored()
    }
  }

  // §fast-mode: switch the conversation between 快速 and 进阶.
  function handleFastChange(next: boolean) {
    if (!conversation || isWorkspaceGuest) return
    void setFast(conversation.id, next)
    if (next) {
      // Into fast mode: the hidden fast model is otherwise text-only.
      if (!useModels.getState().fastVision) warnIfImagesWillBeIgnored()
    } else if (!modelReadsImages(conversation.modelId)) {
      // Back to 进阶: restore the advanced modelId picked before.
      warnIfImagesWillBeIgnored()
    }
  }

  async function changeVisibility(nextPublic: boolean) {
    if (
      !conversation ||
      visibilityBusy ||
      (conversation.creatorId !== meId && conversationWorkspace?.role !== 'admin') ||
      (!nextPublic && !canMakePrivate)
    ) return
    setVisibilityBusy(true)
    const changed = await setConversationPublic(conversation.id, nextPublic)
    setVisibilityBusy(false)
    if (!changed) {
      toast.error(t('chat:visibility.updateFailed'))
      return
    }
    setConfirmPrivate(false)
    toast.success(nextPublic ? t('chat:visibility.madePublic') : t('chat:visibility.madePrivate'))
  }

  function requestVisibilityToggle() {
    if (!conversation || visibilityBusy || !canChangeVisibility) return
    if (conversation.isPublic) {
      setConfirmPrivate(true)
      return
    }
    void changeVisibility(true)
  }

  const canMakePrivate = conversationWorkspace?.can_private_conversations !== false
  // §workspace RBAC: the creator or a workspace admin may flip visibility.
  const canChangeVisibility =
    !isWorkspaceGuest &&
    (conversation.creatorId === meId || conversationWorkspace?.role === 'admin') &&
    (!conversation.isPublic || canMakePrivate)
  const visibilityLabel = conversation.isPublic
    ? t('chat:visibility.public')
    : t('chat:visibility.private')
  const visibilityActionLabel = canChangeVisibility
    ? conversation.isPublic
      ? t('chat:visibility.makePrivate')
      : t('chat:visibility.makePublic')
    : conversation.creatorId === meId
      ? t('chat:visibility.privatePermissionRequired', { defaultValue: 'Your space role cannot create private conversations' })
      : t('chat:visibility.creatorOnly')
  const visibilityTooltip = canChangeVisibility
    ? conversation.isPublic
      ? t('chat:visibility.publicTooltip')
      : t('chat:visibility.privateTooltip')
    : conversation.creatorId === meId
      ? t('chat:visibility.privatePermissionRequired', { defaultValue: 'Your space role cannot create private conversations' })
      : t('chat:visibility.creatorOnly')

  return (
    <div data-chat-transcript="" className="flex-1 min-w-0 flex flex-col min-h-0 bg-[var(--color-bg)]">
      {/* Topbar — desktop keeps the full inline toolbar; mobile is a calm
          three-zone bar (menu • title+model • one overflow) like ChatGPT/Gemini. */}
      {isDesktop ? (
        <header data-window-main-title className="flex shrink-0 items-center gap-3 h-[var(--layout-topbar-h)] px-4 sm:px-6 [--aivory-header-padding:1.5rem] bg-[var(--color-bg)]/85 backdrop-blur-sm">
          <div className="flex-1 min-w-0 flex flex-col">
            <h1 className="font-medium text-[var(--color-fg)] text-[15px] truncate">
              {truncate(conversation.title || t('untitled'), 80)}
            </h1>
            {project ? (
              <Link
                to={`/projects/${project.id}`}
                className={cn(
                  'mt-0.5 inline-flex items-center gap-1 self-start text-[11px] interactive rounded-[6px] px-1.5 py-0.5 -ml-1.5',
                  accentClasses(project.accent).chip,
                  'hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                )}
              >
                <FolderKanban size={10} aria-hidden />
                {t('projects:badge.in', { name: truncate(project.name, 28) })}
              </Link>
            ) : null}
          </div>
          {conversation.workspaceId ? (
            <WorkspaceVisibilityButton
              isPublic={conversation.isPublic === true}
              canChange={canChangeVisibility}
              busy={visibilityBusy}
              label={visibilityLabel}
              actionLabel={visibilityActionLabel}
              tooltip={visibilityTooltip}
              onToggle={requestVisibilityToggle}
            />
          ) : null}
          <ModelPicker
            value={conversation.modelId}
            onChange={handleModelChange}
            fast={conversation.fast}
            onFastChange={handleFastChange}
            workspaceId={conversation.workspaceId ?? null}
            disabled={isWorkspaceGuest}
            className="max-w-[50%]"
          />
          {!isWorkspaceGuest ? (
            <Tooltip content={t('chat:topbar.outlineTooltip', { defaultValue: 'Conversation outline' })}>
              <button
                type="button"
                onClick={() => setOutlineOpen((o) => !o)}
                aria-label={t('chat:topbar.outlineTooltip', { defaultValue: 'Conversation outline' })}
                aria-pressed={outlineOpen}
                className={cn(
                  'inline-flex items-center justify-center size-8 rounded-[8px] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                  outlineOpen
                    ? 'bg-[var(--color-bg-muted)] text-[var(--color-fg)]'
                    : 'text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]',
                )}
              >
                <GitBranch size={14} aria-hidden />
              </button>
            </Tooltip>
          ) : null}
          <Tooltip content={t('chat:sandbox.tooltip')}>
            <button
              type="button"
              onClick={() => (sandboxDrawerOpen ? closeSandboxDrawer() : openSandboxDrawer(conversation.id))}
              aria-label={t('chat:sandbox.title')}
              aria-pressed={sandboxDrawerOpen}
              className={cn(
                'inline-flex items-center justify-center size-8 rounded-[8px] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                sandboxDrawerOpen
                  ? 'bg-[var(--color-bg-muted)] text-[var(--color-fg)]'
                  : 'text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]',
              )}
            >
              <SquareTerminal size={14} aria-hidden />
            </button>
          </Tooltip>
          <Tooltip content={t('chat:files.tooltip')}>
            <button
              type="button"
              onClick={() => (filesDrawerOpen ? closeFilesDrawer() : openFilesDrawer(conversation.id))}
              aria-label={t('chat:files.title')}
              aria-pressed={filesDrawerOpen}
              className={cn(
                'inline-flex items-center justify-center size-8 rounded-[8px] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                filesDrawerOpen
                  ? 'bg-[var(--color-bg-muted)] text-[var(--color-fg)]'
                  : 'text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]',
              )}
            >
              <Files size={14} aria-hidden />
            </button>
          </Tooltip>
          {!isWorkspaceGuest ? <DropdownMenu>
            <Tooltip content={t('chat:actions.more')}>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={t('chat:sidebar.actions')}
                  className="inline-flex items-center justify-center size-8 rounded-[8px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                >
                  <MoreHorizontal size={14} aria-hidden />
                </button>
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setRenaming(true)}>
                <Pencil size={13} aria-hidden /> {t('chat:sidebar.rename')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void star(conversation.id)}>
                <Star size={13} aria-hidden /> {conversation.starred ? t('common:actions.unstar') : t('common:actions.star')}
              </DropdownMenuItem>
              {canShare ? (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger><Share2 size={13} aria-hidden /> {t('chat:sidebar.share')}</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuItem onSelect={() => { fileShare.cancel(); setShareOpen(true) }}><Link2 size={13} aria-hidden />{t('chat:shareImage.asLink')}</DropdownMenuItem>
                    {canShareFiles && <>
                    <DropdownMenuItem onSelect={() => { setShareOpen(false); fileShare.begin('image') }}><Image size={13} aria-hidden />{t('chat:shareImage.asImage')}</DropdownMenuItem>
                    {(['pdf', 'txt'] as const).map(format => <DropdownMenuItem key={format} onSelect={() => { setShareOpen(false); fileShare.begin(format) }}><FileText size={13} aria-hidden />{t(`chat:shareFile.as${format.toUpperCase()}`)}</DropdownMenuItem>)}
                    </>}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              ) : null}
              {!conversation.workspaceId ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={async () => { toast.info(t('chat:sidebar.archiving', { defaultValue: 'Archiving…' })); await archive(conversation.id); toast.success(t('chat:sidebar.archived')); navigate('/chat') }}>
                    <Archive size={13} aria-hidden /> {t('chat:sidebar.archive')}
                  </DropdownMenuItem>
                </>
              ) : null}
              {canDeleteConversations ? (
                <DropdownMenuItem destructive onSelect={() => setConfirmDelete(true)}>
                  <Trash2 size={13} aria-hidden /> {t('chat:sidebar.delete')}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu> : null}
        </header>
      ) : (
        <header className="grid grid-cols-[var(--tap-min)_minmax(0,1fr)_auto] items-center gap-1 h-[var(--layout-topbar-h-mobile)] px-2 bg-[var(--color-bg)]/85 backdrop-blur-sm">
          <button
            type="button"
            aria-label={t('chat:commandMenu.actions.toggleSidebar')}
            onClick={() => openNav(true)}
            className="inline-flex items-center justify-center size-[var(--tap-min)] rounded-[10px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
          >
            <Menu size={18} aria-hidden />
          </button>
          <div className="min-w-0 flex flex-col items-center">
            <h1 className="max-w-full truncate text-[14px] font-medium text-[var(--color-fg)] leading-tight">
              {truncate(conversation.title || t('untitled'), 60)}
            </h1>
            {/* Model name as a tappable under-label (ChatGPT pattern) — opens the
                model list. The dropdown trigger is restyled small via className. */}
            <div className="flex max-w-full items-center justify-center gap-1">
              <ModelPicker
                value={conversation.modelId}
                onChange={handleModelChange}
                fast={conversation.fast}
                onFastChange={handleFastChange}
                workspaceId={conversation.workspaceId ?? null}
                menuAlign="center"
                className="h-auto min-w-0 max-w-full shrink gap-1 px-1.5 py-0.5 text-[11.5px] rounded-[7px]"
                disabled={isWorkspaceGuest}
              />
              {conversation.workspaceId ? (
                <WorkspaceVisibilityButton
                  compact
                  isPublic={conversation.isPublic === true}
                  canChange={canChangeVisibility}
                  busy={visibilityBusy}
                  label={visibilityLabel}
                  actionLabel={visibilityActionLabel}
                  tooltip={visibilityTooltip}
                  onToggle={requestVisibilityToggle}
                />
              ) : null}
            </div>
          </div>
          <div className="flex items-center justify-self-end">
            <button
              type="button"
              aria-label={t('chat:actions.more')}
              onClick={() => setActionsOpen(true)}
              className="inline-flex items-center justify-center size-[var(--tap-min)] rounded-[10px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
            >
              <MoreHorizontal size={18} aria-hidden />
            </button>
            <UserMenu placement="header" />
          </div>
        </header>
      )}

      {/* Messages — wrapped in a relative box so the conversation minimap rail
          (§ minimap) can anchor to the right edge of the thread viewport. */}
      <div className="relative flex flex-1 min-h-0 flex-col">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          data-scroll-root
          // overflow-x-hidden: wide message content (code / tables / math)
          // scrolls inside its own block — the thread itself must never grow a
          // horizontal scrollbar.
          className="relative flex-1 min-h-0 overflow-y-auto overflow-x-hidden scrollbar-thin"
        >
          {/* First load with nothing yet in the store (slow network / long thread):
              show a spinner instead of a blank thread. Once any message is present
              (incl. optimistic/streaming) we hand off to MessageList. */}
          {conversation.messages.length === 0 && loadStatus === 'loading' ? (
            <PanelFallback scope="fill" />
          ) : (
            <MessageList conversation={conversation} scrollToMessageId={jumpTo} jumpKey={jumpKey} onGenerativeReplyAccepted={pinToBottom} imageSelection={fileShare.phase !== 'idle' ? { selected: fileShare.selected, toggle: fileShare.toggle, disabled: fileShare.busy || fileShare.phase === 'preview' } : undefined} />
          )}
        </div>
        <div
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-x-0 top-0 z-10 h-5 transition-opacity duration-150 motion-reduce:transition-none',
            conversationScrolled ? 'opacity-100' : 'opacity-0',
          )}
          style={{ background: 'linear-gradient(to bottom, var(--color-bg), transparent)' }}
        />
        <ConversationMinimap conversation={conversation} scrollContainerRef={scrollRef} />
      </div>
      {fileShare.phase === 'idle' && <InlineThreadLayer conversationId={conversation.id} scrollRef={scrollRef} readOnly={isWorkspaceGuest} />}

      {/* Composer — a hairline separates it from the thread on phones, where it's
          a bottom-anchored bar rather than a floating card. */}
      <div className="relative bg-[var(--color-bg)]">
        {fileShare.phase !== 'idle' && <ImageShareToolbar format={fileShare.format} quality={fileShare.quality} stage={fileShare.stage} onFormat={fileShare.setFormat} onQuality={fileShare.setQuality} count={fileShare.selected.size} busy={fileShare.busy} error={fileShare.error} onSelectAll={() => void fileShare.selectAll()} onClear={fileShare.clear} onCancel={fileShare.cancel} onGenerate={() => void fileShare.generate()} />}
        {showJump && fileShare.phase === 'idle' && (
          <button
            type="button"
            onClick={jumpToBottom}
            aria-label={t('chat:thread.jumpToLatest')}
            className={cn(
              'absolute bottom-full left-1/2 mb-2 -translate-x-1/2 inline-flex items-center justify-center',
              'size-9 max-sm:size-10 rounded-full bg-[var(--color-surface)] text-[var(--color-fg-muted)]',
              'shadow-[var(--shadow-md)] hover:text-[var(--color-fg)] interactive',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
            )}
          >
            <ArrowDown size={14} aria-hidden />
          </button>
        )}
        <div hidden={fileShare.phase !== 'idle'} className="mx-auto w-full max-w-[var(--layout-message-max-w)] px-3 sm:px-6 lg:px-8 pb-3 sm:pb-5 pt-1.5 sm:pt-2">
          {/* §workspace RBAC: guests are read-only — replace the composer with
              an explainer instead of letting them type into a 404. */}
          {isWorkspaceGuest ? (
            <div className="py-4 text-center">
              <p className="text-[13px] font-medium text-[var(--color-fg)]">
                {t('chat:workspace.readOnlyTitle', { defaultValue: 'Read-only access' })}
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--color-fg-muted)]">
                {t('chat:workspace.readOnlyBody', { defaultValue: 'You are a guest in this space. You can read shared conversations but not send messages.' })}
              </p>
            </div>
          ) : conversation.archived ? (
            <div className="py-4 text-center">
              <p className="text-[13px] font-medium text-[var(--color-fg)]">
                {t('chat:thread.archivedTitle', { defaultValue: 'Conversation archived' })}
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--color-fg-muted)]">
                {t('chat:thread.archivedSendHint', { defaultValue: 'Please unarchive this conversation before sending a message.' })}
              </p>
            </div>
          ) : conversation.projectId && !canUseKnowledgeBases ? (
            <div className="py-4 text-center">
              <p className="text-[13px] font-medium text-[var(--color-fg)]">
                {t('kb:groupPermissionTitle', { defaultValue: 'Knowledge bases unavailable' })}
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--color-fg-muted)]">
                {conversation.workspaceId && !workspaceCaps.knowledgeBases
                  ? t('kb:workspaceDisabledBody', { defaultValue: 'The space administrator has disabled knowledge bases.' })
                  : t('kb:groupPermissionRequired', { defaultValue: 'Your user group does not have knowledge-base access.' })}
              </p>
            </div>
          ) : (
            <Composer
              modelId={conversation.modelId}
              onModelChange={(id) => {
                void setModel(conversation.id, id)
                if (id !== conversation.modelId && !modelReadsImages(id)) {
                  warnIfImagesWillBeIgnored()
                }
              }}
              fast={conversation.fast}
              onFastChange={handleFastChange}
              onSubmit={submit}
              onStop={stopAll}
              streaming={Boolean(streaming)}
              autoFocus
              conversationId={conversation.id}
              workspaceId={conversation.workspaceId ?? null}
              commandsEnabled={conversation.creatorId === meId}
              kbIds={conversation.kbIds}
              projectKBId={project?.files.length ? project.kbId : undefined}
              onKBChange={(ids) => void setKBs(conversation.id, ids)}
              modelPickerInHeader
              viewTransitionAnchor
            />
          )}
        </div>
      </div>

      {!isWorkspaceGuest ? (
        <RenameConversationDialog
          conversationId={conversation.id}
          currentTitle={conversation.title}
          open={renaming}
          onOpenChange={setRenaming}
        />
      ) : null}

      <Dialog open={confirmDelete && !isWorkspaceGuest && canDeleteConversations} onOpenChange={setConfirmDelete}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t('chat:sidebar.deleteTitle')}</DialogTitle>
            <DialogDescription>{t('chat:thread.deleteUndone')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button variant="destructive" onClick={() => { void remove(conversation.id); navigate('/chat'); toast.success(t('chat:thread.deleted')) }}>
              {t('common:actions.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={confirmPrivate && canMakePrivate}
        onOpenChange={(open) => { if (!visibilityBusy) setConfirmPrivate(open) }}
      >
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t('chat:visibility.privateConfirmTitle')}</DialogTitle>
            <DialogDescription>{t('chat:visibility.privateConfirmBody')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={visibilityBusy} onClick={() => setConfirmPrivate(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button loading={visibilityBusy} onClick={() => void changeVisibility(false)}>
              {t('chat:visibility.confirmPrivate')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {outlineOpen && !isWorkspaceGuest ? (
        <ConversationOutline
          conversation={conversation}
          scrollContainerRef={scrollRef}
          onClose={() => setOutlineOpen(false)}
        />
      ) : null}

      {/* Mobile action sheet — outline / files / rename / star / share / archive /
          delete, collapsed out of the cramped header (§ mobile redesign). */}
      <Sheet open={actionsOpen} onOpenChange={open => { setActionsOpen(open); if (!open) setMobileShareOptions(false) }}>
        <SheetContent side="bottom" size="sm" label={t('chat:actions.more')} className="h-auto max-h-[85dvh]">
          {mobileShareOptions && canShare && !isWorkspaceGuest ? <div className="flex flex-col px-2 py-2">
            <ThreadActionRow icon={<ChevronLeft size={18} aria-hidden />} label={t('common:actions.back')} onClick={() => setMobileShareOptions(false)} />
            <ThreadActionRow icon={<Link2 size={18} aria-hidden />} label={t('chat:shareImage.asLink')} onClick={() => { setActionsOpen(false); setMobileShareOptions(false); fileShare.cancel(); setShareOpen(true) }} />
            {canShareFiles && <>
            <ThreadActionRow icon={<Image size={18} aria-hidden />} label={t('chat:shareImage.asImage')} onClick={() => { setActionsOpen(false); setMobileShareOptions(false); setShareOpen(false); fileShare.begin('image') }} />
            {(['pdf', 'txt'] as const).map(format => <ThreadActionRow key={format} icon={<FileText size={18} aria-hidden />} label={t(`chat:shareFile.as${format.toUpperCase()}`)} onClick={() => { setActionsOpen(false); setMobileShareOptions(false); setShareOpen(false); fileShare.begin(format) }} />)}
            </>}
          </div> : <div className="flex flex-col px-2 py-2">
            {!isWorkspaceGuest ? (
              <ThreadActionRow
                icon={<GitBranch size={18} aria-hidden />}
                label={t('chat:topbar.outlineTooltip', { defaultValue: 'Conversation outline' })}
                onClick={() => { setActionsOpen(false); setOutlineOpen(true) }}
              />
            ) : null}
            <ThreadActionRow
              icon={<SquareTerminal size={18} aria-hidden />}
              label={t('chat:sandbox.title')}
              onClick={() => { setActionsOpen(false); openSandboxDrawer(conversation.id) }}
            />
            <ThreadActionRow
              icon={<Files size={18} aria-hidden />}
              label={t('chat:files.title')}
              onClick={() => { setActionsOpen(false); openFilesDrawer(conversation.id) }}
            />
            {!isWorkspaceGuest && canDeleteConversations ? (
              <>
                <ThreadActionRow
                  icon={<Pencil size={18} aria-hidden />}
                  label={t('chat:sidebar.rename')}
                  onClick={() => { setActionsOpen(false); setRenaming(true) }}
                />
                <ThreadActionRow
                  icon={<Star size={18} aria-hidden />}
                  label={conversation.starred ? t('common:actions.unstar') : t('common:actions.star')}
                  onClick={() => { setActionsOpen(false); void star(conversation.id) }}
                />
              </>
            ) : null}
            {conversation.workspaceId && canChangeVisibility ? (
              <ThreadActionRow
                icon={conversation.isPublic ? <LockKeyhole size={18} aria-hidden /> : <Globe2 size={18} aria-hidden />}
                label={conversation.isPublic ? t('chat:visibility.makePrivate') : t('chat:visibility.makePublic')}
                onClick={() => { setActionsOpen(false); requestVisibilityToggle() }}
              />
            ) : null}
            {canShare && !isWorkspaceGuest ? (
              <ThreadActionRow
                icon={<Share2 size={18} aria-hidden />}
                label={t('chat:sidebar.share')}
                onClick={() => setMobileShareOptions(true)}
                trailing={<ChevronRight size={16} aria-hidden />}
              />
            ) : null}
            {project ? (
              <ThreadActionRow
                icon={<FolderKanban size={18} aria-hidden />}
                label={t('projects:badge.in', { name: truncate(project.name, 28) })}
                onClick={() => { setActionsOpen(false); navigate(`/projects/${project.id}`) }}
              />
            ) : null}
            {!isWorkspaceGuest ? (
              <>
                {!conversation.workspaceId ? (
                  <>
                    <div className="my-1.5 h-1" aria-hidden />
                    <ThreadActionRow
                      icon={<Archive size={18} aria-hidden />}
                      label={t('chat:sidebar.archive')}
                      onClick={async () => { setActionsOpen(false); await archive(conversation.id); toast.success(t('chat:sidebar.archived')); navigate('/chat') }}
                    />
                  </>
                ) : null}
				{canDeleteConversations ? (
				  <ThreadActionRow
				    icon={<Trash2 size={18} aria-hidden />}
				    label={t('chat:sidebar.delete')}
				    destructive
				    onClick={() => { setActionsOpen(false); setConfirmDelete(true) }}
				  />
				) : null}
              </>
            ) : null}
          </div>}
        </SheetContent>
      </Sheet>

      {canShare && !isWorkspaceGuest ? (
        <ShareConversationDialog
          conversationId={conversation.id}
          open={shareOpen}
          onOpenChange={setShareOpen}
        />
      ) : null}
      {fileShare.phase === 'preview' && fileShare.pages.length > 0 && <ConversationImagePreviewDialog format={fileShare.format} pages={fileShare.pages} onClose={fileShare.cancel} onBack={fileShare.back} />}
    </div>
  )
}

function WorkspaceVisibilityButton({
  isPublic,
  canChange,
  busy,
  label,
  actionLabel,
  tooltip,
  onToggle,
  compact = false,
}: {
  isPublic: boolean
  canChange: boolean
  busy: boolean
  label: string
  actionLabel: string
  tooltip: string
  onToggle: () => void
  compact?: boolean
}) {
  const icon = busy ? (
    <Loader2 size={compact ? 12 : 14} className="animate-spin" aria-hidden />
  ) : isPublic ? (
    <Globe2 size={compact ? 12 : 14} aria-hidden />
  ) : (
    <LockKeyhole size={compact ? 12 : 14} aria-hidden />
  )

  return (
    <Tooltip content={tooltip}>
      {/* Disabled buttons do not emit hover/focus events; the wrapper keeps the
          creator-only explanation discoverable for other workspace members. */}
      <span className="inline-flex shrink-0">
        <button
          type="button"
          disabled={!canChange || busy}
          aria-label={actionLabel}
          aria-pressed={isPublic}
          onClick={onToggle}
          className={cn(
            'inline-flex items-center justify-center gap-1.5 interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
            'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
            'disabled:cursor-default disabled:opacity-70',
            compact ? 'size-6 rounded-[6px]' : 'h-8 rounded-[8px] px-2 text-[12px] font-medium',
          )}
        >
          {icon}
          {compact ? <span className="sr-only">{label}</span> : <span>{label}</span>}
        </button>
      </span>
    </Tooltip>
  )
}

/** A 44px icon+label row inside the mobile thread action Sheet. */
function ThreadActionRow({
  icon,
  label,
  onClick,
  destructive = false,
  trailing,
}: {
  icon: ReactNode
  label: string
  onClick: () => void
  destructive?: boolean
  trailing?: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-3 min-h-[var(--tap-min)] px-3 text-left text-[15px] rounded-[10px] interactive',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
        destructive
          ? 'text-[var(--color-danger)] hover:bg-[var(--color-danger-soft)]'
          : 'text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)]',
      )}
    >
      <span className={cn('shrink-0', destructive ? 'text-[var(--color-danger)]' : 'text-[var(--color-fg-muted)]')}>
        {icon}
      </span>
      <span className="truncate">{label}</span>
      {trailing && <span className="ml-auto shrink-0 text-[var(--color-fg-muted)]">{trailing}</span>}
    </button>
  )
}
