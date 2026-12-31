/**
 * Composer — the unified message-input surface used on both the empty home
 * screen and inside a conversation. Real concerns it owns:
 *
 *   1. Per-model param_controls (§2.3-G): rendered above the textarea via
 *      <ParamControls>; the picked values flow up via onSubmit().
 *   2. Real file upload (§4.6): when the user picks files we POST each one
 *      to /api/files immediately and surface a chip with the returned id, so
 *      the attachment that lands in the SSE request carries a real backend
 *      file_id, not just a local filename.
 *   3. Stop / send button states.
 *   4. IME-aware Enter handling for CJK input.
 */
import { useWorkspaces } from '@/store/workspaces'
import { isOptimisticConversationId } from '@/store/conversations'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  ArrowUp,
  AudioWaveform,
  Camera,
  Paperclip,
  Image as ImageIcon,
  FolderUp,
  StopCircle,
  Telescope,
  ShieldCheck,
  X,
  Loader2,
  RefreshCw,
  BookOpen,
  Check,
  AlertTriangle,
  Plus,
  Wrench,
  Globe,
  Sigma,
  ArrowLeft,
  ChevronRight,
  FileText,
  PackageOpen,
  Sparkles,
  Ban,
  Clock3,
  ListPlus,
  Undo2,
} from '@/components/icons'
import type { Attachment } from '@/types/chat'
import {
  modelAllowsToolModeSelection,
  normalizeToolModeForCapabilities,
  resolveModelToolModeCapabilities,
  type ToolMode,
  type ToolModeCapabilities,
  visibleToolModes,
} from '@/lib/tool-mode'
import { useAttachmentIngest } from '@/hooks/use-attachment-ingest'
import { conversationDraftErrorMessage } from '@/lib/pending-conversation'
import { Tooltip } from '@/components/ui/tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { kbsApi, audioApi, conversationsApi, libraryApi } from '@/api/endpoints'
import { ModelPicker } from './model-picker'
import { StylePicker } from './style-picker'
import { ParamControls } from './param-controls'
import { filterVisibleParams, parseControls } from './param-controls.utils'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useAnimatedAutoHeight } from '@/hooks/use-animated-auto-height'
import { pulseComposerShell } from '@/lib/composer-pulse'
import { useModels } from '@/store/models'
import { useAuth } from '@/store/auth'
import { SceneOrnament } from './home-scene'
import { useComposerPrefs } from '@/store/composer-prefs'
import { useQueuedTurns } from '@/store/queued-turns'
import { useSandboxFiles } from '@/store/sandbox-files'
import { useLocation, useNavigate } from 'react-router-dom'
import { apiUpload, ApiError } from '@/api/client'
import { blockReload } from '@/lib/sync-guards'
import { toastStorageQuotaFull } from '@/lib/quota-toast'
import type {
  ApiAttachment,
  ApiConversationFile,
  ApiDocument,
  ApiKnowledgeBase,
  ApiUserPrompt,
  ApiUserSkill,
} from '@/api/types'
import { toast, useToastStore } from '@/hooks/use-toast'
import { cn, uid, modKey } from '@/lib/utils'
import {
  containsDroppedDirectory,
  prepareSandboxFolderUpload,
} from '@/lib/folder-upload'
import {
  isPickerCancellation,
  pickFolderWithFileSystemApi,
  type PickedFolderFile,
} from '@/lib/folder-picker'
import { chipRailItems } from '@/lib/folder-attachments'
import { AttachmentChip, type AttachmentChipAttachment } from './composer-attachment-chip'
import { FolderChip } from './folder-chip'
import {
  addSelectedUserSkill,
  createScopedCommandGate,
  selectedUserSkillIdsForRequest,
} from '@/lib/composer-commands'
import { skillDisplayDescription } from '@/lib/skill-description'
import { readVisualViewport, subscribeAppViewport } from '@/lib/app-viewport'
import {
  composerCommandPosition,
  scrollCommandItemIntoView,
  type ComposerCommandPosition,
} from '@/lib/composer-command-position'
import { encodeWavFromBlob } from '@/lib/audio'
import { startVoiceStream, type VoiceStreamController } from '@/lib/audio-stream'
import {
  browserSpeechSupported,
  joinTranscript,
  speechLangFor,
  startBrowserSpeech,
  type BrowserSpeechController,
  type BrowserSpeechError,
} from '@/lib/browser-speech'
import { loadSttCapability, resolveSpeechEngine, speechEnginePreference } from '@/lib/speech-recognition'
import { ProgressRing } from '@/components/ui/progress-ring'
import { SkillIcon } from '@/components/ui/skill-icon'
import { ComposerSkillMenu } from './composer-skill-menu'
import { envNum } from '@/lib/env-config'
import {
  isImageFileLike,
  resolveImageAttachmentCapability,
} from '@/lib/vision-capability'
import {
  RichComposerEditor,
  type ComposerCommandQuery,
  type FormulaTarget,
  type RichComposerEditorHandle,
} from './rich-composer-editor'
import { FormulaEditorDialog } from './formula-editor-dialog'
import { ToolSelectionDialog } from './tool-selection-dialog'
import { modelHasBuiltinTools, modelSupportsBuiltinTool, modelSupportsResearchTools } from '@/lib/builtin-tools'
import { hasImageAttachment, hasSendableMessageContent } from '@/lib/chat-message-input'
import { knowledgeBaseSelectionContext } from '@/lib/knowledge-base-selection'
import { userCan } from '@/lib/user-permissions'
import {
  workspaceCapabilitiesForScope,
  workspaceMemberCanUse,
  workspaceModelPolicyKey,
  workspacePolicyResolvedForScope,
} from '@/lib/workspace-permissions'
import { subscribeAccessInvalidation } from '@/lib/access-events'
import {
  findSelectedModel,
  isModelCatalogReadyForScope,
  isSelectedModelUnavailable,
} from '@/lib/model-selection'
import { prepareImageForUpload } from '@/lib/image-upload'
import { isRecordingFile, recordingDuration, recordingError } from '@/lib/recording'
import { randomUUID } from '@/lib/random-uuid'
import { recordingChanged, useRecordings } from '@/store/recordings'
import { getUploadLimits, imageUploadSizing } from '@/lib/upload-policy'

interface ComposerProps {
  modelId: string
  onModelChange: (id: string) => void
  /** §fast-mode: current 快速/进阶 selection + setter (per-conversation). */
  fast?: boolean
  onFastChange?: (fast: boolean) => void
  onSubmit: (
    text: string,
    attachments: Attachment[],
    options: {
      mode?: 'default' | 'deep-research' | 'canvas'
      params?: Record<string, unknown>
      /** §4.20 image mode: chosen style id (sent for an image-model turn). */
      imageStyleId?: string
      /** Direct image-model turns only: rewrite the prompt before generation. */
      optimizeImagePrompt?: boolean
      /** §verify: run the secondary-auditor pass on this turn. */
      verify?: boolean
      /** Three-state tool policy, always sent explicitly. */
      toolMode: ToolMode
      /** Ask the model to search before answering in search-only mode. */
      webSearch?: boolean
      /** User-owned skills explicitly selected for this turn. */
      selectedUserSkillIds?: string[]
      disabledModelSkillIds?: string[]
      /** Per-model candidate tool subset. undefined preserves the model defaults. */
      selectedToolIds?: string[]
      /** §fast-mode: run this turn in fast mode. */
      fast?: boolean
    },
  ) => void
  onStop?: () => void
  streaming?: boolean
  initialValue?: string
  placeholder?: string
  /** When true, render compact (used inside landing hero CTA). */
  compact?: boolean
  /** Show the selected illustration on a new-conversation composer. */
  illustrated?: boolean
  /** Autofocus on mount. */
  autoFocus?: boolean
  /**
   * Replace the draft with `text` and focus its end, once per `id`. Home
   * suggestions use it so the user can finish a prompt before sending.
   */
  fillRequest?: { text: string; id: number }
  /**
   * Which side the composer's menus (model picker, feature menu) prefer. The
   * vertically centered home composer opens them downward so they never cover
   * the greeting; Radix still flips them when that side lacks room.
   */
  menuSide?: 'top' | 'bottom'
  /** Marks the page's main composer as the element that morphs during the
   *  first-send and private-mode view transitions. */
  viewTransitionAnchor?: boolean
  /** Optional local draft cache scope. Used by the new-chat composer only. */
  draftScope?: string
  /** Keep the input intact while the owning page resolves its draft scope. */
  scopeReady?: boolean
  /** Conversation id (so uploads carry the right scope). */
  conversationId?: string
  /**
   * Workspace scope for permissions and resource requests. Omit to follow the
   * active workspace; pass `null` explicitly for a personal conversation while
   * another workspace is selected in the sidebar.
   */
  workspaceId?: string | null
  /** Existing thread surface. Home may pre-create an empty conversation only
   * to scope uploads; chat commands must not be offered there. */
  commandsEnabled?: boolean
  /**
   * Home screen only: there is no conversation yet when the user attaches a
   * file. Provide this to lazily create one BEFORE the first upload so the file
   * is POSTed with `?conversation_id&rag=1` and actually gets ingested for
   * retrieval (instead of landing at a scope-less `/files` and being
   * unreachable). Should be idempotent — return the same id on repeat calls.
   */
  ensureConversationId?: () => Promise<string | undefined>
  /**
   * Fired when the LAST attachment leaves the composer (user removed it, or a
   * failed upload auto-removed it). Home / project pages use it to discard the
   * draft conversation that existed only to scope those uploads — otherwise it
   * lingers server-side and surfaces as an "Untitled" row in the sidebar.
   */
  onAttachmentsDrained?: () => void
  /** Knowledge bases bound to the conversation (§7.2-7 📚 selector). */
  kbIds?: string[]
  /** Project-owned KB, implicitly attached and therefore not user-removable. */
  projectKBId?: string
  /** When provided, the 📚 selector is shown and changes flow up here. */
  onKBChange?: (kbIds: string[]) => void
  /** True when a model picker already lives in the page header (e.g. ChatThread).
   *  On phones the composer then drops its own picker to avoid a redundant,
   *  cramped second selector — the header one is enough (§ mobile composer). */
  modelPickerInHeader?: boolean
}

const MAX_LEN = envNum('VITE_AIVORY_MAX_LEN', 12_000)
const EMPTY_PARAM_VALUES: Record<string, unknown> = {}
// Backend file ids already committed to a SENT message, shared across every
// composer instance (module scope, not a per-instance ref). Sending the FIRST
// message from the home screen navigates to the thread, which mounts a FRESH
// composer whose draft-file restore (listDraftFiles) can race the backend's
// commit of the just-sent file and re-add the image that was already sent. The
// existing per-instance `committedAttachmentIds` ref can't guard a different
// instance, so committed ids are tracked here too. Upload ids are unique, so a
// committed id never legitimately reappears as a fresh draft; the size cap only
// bounds memory across a long session.
const committedFileIds = new Set<string>()
function markFileCommitted(id: string) {
  committedFileIds.add(id)
  if (committedFileIds.size > 256) {
    const oldest = committedFileIds.values().next().value
    if (oldest !== undefined) committedFileIds.delete(oldest)
  }
}

function unmarkFileCommitted(id: string) {
  committedFileIds.delete(id)
}

/** A voice-transcription failure caused by the caller's credit balance. */
function isInsufficientCreditsError(e: unknown): boolean {
  if (!(e instanceof ApiError) || e.status !== 402) return false
  const body = e.body as { code?: unknown } | null
  return body?.code === 'insufficient_credits'
}

function browserSpeechErrorKey(error: BrowserSpeechError): string {
  switch (error) {
    case 'permission':
      return 'composer.voicePermission'
    case 'no-microphone':
      return 'composer.voiceNoMicrophone'
    case 'network':
      return 'composer.voiceNetwork'
    case 'unsupported':
      return 'composer.voiceUnsupported'
    default:
      return 'composer.voiceFailed'
  }
}

interface PendingAttachment extends Attachment {
  /** Wait for a retry to be accepted before probing its new ingest status. */
  ingestRetrying?: boolean
  /**
   * Path of this file inside an uploaded folder ("my-project/src/main.ts").
   * Empty/absent for a single-file upload. The chip rail groups by its first
   * segment, so a folder shows as one node instead of hundreds of chips.
   */
  relPath?: string
  /** true while POST /api/files is in flight. */
  uploading?: boolean
  /** Browser-reported upload progress, 0-100, while uploading is true. */
  uploadProgress?: number
  /** Conversation scope used for the uploaded file; needed for explicit removal. */
  uploadScopeId?: string
  /** Ingest progress of the conversation-scoped document. While 'parsing' or
   *  'embedding' the send button is blocked so the FIRST question always lands
   *  after the file is searchable (§ chat uploads). */
  ingest?: 'transcribing' | 'parsing' | 'embedding' | 'ready' | 'failed'
  /** Stable machine code when ingest === 'failed' (e.g. the document parser is
   *  not configured) — lets the chip render an actionable localized reason. */
  ingestErrorCode?: string
}

function restoredAttachmentKind(kind: string): Attachment['kind'] {
  switch (kind) {
    case 'image':
    case 'pdf':
    case 'doc':
    case 'sheet':
    case 'code':
      return kind
    default:
      return 'other'
  }
}

// classifyAttachmentKind mirrors the backend's kindOf (files_handlers.go) by
// leading with the file EXTENSION, then falling back to MIME. Extension-first is
// not cosmetic: an .xlsx's MIME is
// `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, whose
// "officedocument" substring trips a naive /doc/ MIME test and mislabels the
// spreadsheet as a 'doc'. The backend files .xlsx/.csv as 'sheet' — sandbox data
// with NO RAG document row — so a stale 'doc' claim makes the send preflight
// demand a document that was never created and rejects the turn with 409
// "attached document not found". Keeping client + server in agreement on kind is
// what prevents that.
function classifyAttachmentKind(name: string, type: string): Attachment['kind'] {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? ''
  if (isImageFileLike({ name, type })) return 'image'
  if (type === 'application/pdf' || ext === 'pdf') return 'pdf'
  // Spreadsheets BEFORE documents — the OOXML MIME matches both.
  if (['csv', 'tsv', 'xlsx', 'xls', 'xlsm', 'ods'].includes(ext) || /spreadsheet|ms-excel|csv/i.test(type))
    return 'sheet'
  if (['doc', 'docx', 'ppt', 'pptx', 'odt', 'odp', 'rtf'].includes(ext) || /word|wordprocessing|presentation/i.test(type))
    return 'doc'
  return 'other'
}

function restoredIngestStatus(status?: ApiDocument['status']): PendingAttachment['ingest'] {
  switch (status) {
    case 'ready':
    case 'failed':
    case 'transcribing':
    case 'embedding':
      return status
    case 'pending':
    case 'parsing':
      return 'parsing'
    default:
      return undefined
  }
}

function restoreConversationFile(file: ApiConversationFile, scopeId: string): PendingAttachment {
  return {
    id: file.id,
    name: file.filename,
    kind: restoredAttachmentKind(file.kind),
    size: file.size_bytes,
    previewUrl: file.url,
    uploadScopeId: scopeId,
    documentId: file.document_id,
    ingest: restoredIngestStatus(file.document_status),
    ingestErrorCode: file.document_error_code,
    // Survives a refresh: a restored folder member must still group, otherwise
    // reloading a conversation would explode one folder back into N chips.
    relPath: file.rel_path,
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

// One toggleable turn feature in the composer "+" menu (§4.13-B). Rendered as an
// icon + name with an optional one-line description. Unavailable features are omitted by
// the caller instead of being rendered as disabled rows.
interface FeatureItem {
  key: string
  icon: ReactNode
  label: string
  desc?: string
  active: boolean
  /** Row is revealed conditionally (e.g. web search only in disabled mode)
   *  — play a soft fade-in when it mounts. */
  enter?: boolean
  /** Accessible label for the active chip's clear action. */
  clearLabel?: string
  /** Optional compact text rendered beside the icon in the active chip. */
  chipText?: string
  toggle: () => void
}

type ComposerCommandItem =
  | { kind: 'skill'; id: string; name: string; description: string; skill: ApiUserSkill }
  | { kind: 'command'; id: 'compact'; name: string; description: string }
  | { kind: 'prompt'; id: string; name: string; description: string; prompt: ApiUserPrompt }
  | {
      kind: 'knowledge-base'
      id: string
      name: string
      description: string
      knowledgeBase: ApiKnowledgeBase
    }

function FeatureRow({ item, onAfter }: { item: FeatureItem; onAfter?: () => void }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={item.active}
      onClick={() => {
        item.toggle()
        onAfter?.()
      }}
      className={cn(
        'flex w-full min-w-0 max-w-full items-start gap-2.5 overflow-hidden rounded-[12px] border px-2.5 py-2 text-left interactive',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
        item.enter && 'animate-[fade-in_var(--duration-base)_var(--ease-out)]',
        item.active
          ? 'border-[var(--color-tool-selection-border)] bg-[var(--color-tool-selection-soft)]'
          : 'border-transparent hover:bg-[var(--color-bg-muted)]',
      )}
    >
      <span
        className={cn(
          'mt-0.5 inline-flex shrink-0',
          item.active ? 'text-[var(--color-tool-selection-text)]' : 'text-[var(--color-fg-muted)]',
        )}
        aria-hidden
      >
        {item.icon}
      </span>
      <span className="min-w-0 max-w-full flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate text-[13px] font-medium text-[var(--color-fg)]">
            {item.label}
          </span>
          {item.active ? <Check size={13} className="text-[var(--color-tool-selection-text)]" aria-hidden /> : null}
        </span>
        {item.desc ? (
          <span className="mt-0.5 block max-w-full break-words [overflow-wrap:anywhere] text-[11.5px] leading-snug text-[var(--color-fg-subtle)]">
            {item.desc}
          </span>
        ) : null}
      </span>
    </button>
  )
}

const EMPTY_SKILL_IDS: readonly string[] = []

type ToolUsePanel = 'root' | 'tools' | 'knowledge-bases' | 'skills'

interface ToolModeAction {
  mode: ToolMode
  icon: ReactNode
  label: string
  selected: boolean
  onSelect: () => void
}

interface ToolSelectionAction {
  label: string
  summary: string
  count?: number
  custom: boolean
  disabled?: boolean
  onOpen: () => void
}

function ToolModeRow({ item }: { item: ToolModeAction }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={item.selected}
      onClick={item.onSelect}
      className={cn(
        'flex w-full min-w-0 items-start gap-2.5 rounded-[10px] px-2.5 py-2 text-left interactive',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
        item.selected
          ? 'bg-[var(--color-tool-selection-soft)]'
          : 'hover:bg-[var(--color-bg-muted)]',
      )}
    >
      <span
        className={cn(
          'mt-0.5 inline-flex size-4 shrink-0 items-center justify-center',
          item.selected
            ? 'text-[var(--color-tool-selection-text)]'
            : 'text-[var(--color-fg-muted)]',
        )}
        aria-hidden
      >
        {item.icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-[var(--color-fg)]">
          {item.label}
        </span>
      </span>
      <span className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center" aria-hidden>
        {item.selected ? (
          <Check size={13} className="text-[var(--color-tool-selection-text)]" />
        ) : null}
      </span>
    </button>
  )
}

/** A stable drill-down: root features -> tool mode, with tool selection in the header. */
function ToolUseSelector({
  rootLabel,
  label,
  modeSummary,
  active,
  menuOpen,
  rootItems,
  modeItems,
  secondaryItems,
  toolSelection,
  panel,
  onPanelChange,
  onAfter,
}: {
  rootLabel: string
  label: string
  modeSummary: string
  active: boolean
  menuOpen: boolean
  rootItems: FeatureItem[]
  modeItems: ToolModeAction[]
  secondaryItems?: FeatureItem[]
  toolSelection: ToolSelectionAction
  panel: 'root' | 'tools'
  onPanelChange: (panel: ToolUsePanel) => void
  onAfter?: () => void
}) {
  const setPanel = onPanelChange
  const previousPanelRef = useRef(panel)
  const rootToolRef = useRef<HTMLButtonElement>(null)
  const toolsBackRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!menuOpen) {
      previousPanelRef.current = 'root'
      setPanel('root')
      return
    }
    if (previousPanelRef.current === panel) return
    previousPanelRef.current = panel
    if (panel === 'tools') {
      toolsBackRef.current?.focus()
    } else {
      rootToolRef.current?.focus()
    }
  }, [menuOpen, panel, setPanel])

  if (panel === 'root') {
    return (
      <div className="flex flex-col gap-0.5">
        {rootItems.map((item) => (
          <FeatureRow key={item.key} item={item} onAfter={onAfter} />
        ))}
        <button
          ref={rootToolRef}
          type="button"
          onClick={() => setPanel('tools')}
          aria-label={`${rootLabel}: ${modeSummary}`}
          className={cn(
            'flex w-full min-w-0 max-w-full items-start gap-2.5 overflow-hidden rounded-[12px] border px-2.5 py-2 text-left interactive',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
            active
              ? 'border-[var(--color-tool-selection-border)] bg-[var(--color-tool-selection-soft)]'
              : 'border-transparent hover:bg-[var(--color-bg-muted)]',
          )}
        >
          <span
            className={cn(
              'mt-0.5 inline-flex shrink-0',
              active
                ? 'text-[var(--color-tool-selection-text)]'
                : 'text-[var(--color-fg-muted)]',
            )}
            aria-hidden
          >
            <Wrench size={16} />
          </span>
          <span className="min-w-0 max-w-full flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[13px] font-medium text-[var(--color-fg)]">
                {rootLabel}
              </span>
              <span
                className={cn(
                  'ml-auto shrink-0 text-[11.5px]',
                  active
                    ? 'text-[var(--color-tool-selection-text)]'
                    : 'text-[var(--color-fg-subtle)]',
                )}
              >
                {modeSummary}
              </span>
            </span>
          </span>
          <ChevronRight size={14} className="mt-1 shrink-0 text-[var(--color-fg-subtle)]" aria-hidden />
        </button>
      </div>
    )
  }

  return (
    <div
      className="px-1 py-1"
      role="group"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft') return
        event.preventDefault()
        setPanel('root')
      }}
    >
      <div className="flex min-h-9 items-center gap-1.5 px-0.5">
        <button
          ref={toolsBackRef}
          type="button"
          onClick={() => setPanel('root')}
          aria-label={rootLabel}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
        >
          <ArrowLeft size={14} aria-hidden />
        </button>
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[var(--color-fg)]">
          {label}
        </span>
        <button
          type="button"
          aria-haspopup="dialog"
          disabled={toolSelection.disabled}
          aria-label={`${toolSelection.label}: ${toolSelection.summary}`}
          onClick={() => {
            onAfter?.()
            toolSelection.onOpen()
          }}
          className={cn(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] px-2 text-[11.5px] font-medium interactive',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
            toolSelection.disabled && 'cursor-not-allowed opacity-55',
            toolSelection.custom
              ? 'bg-[var(--color-tool-selection-soft)] text-[var(--color-tool-selection-text)] hover:bg-[var(--color-tool-selection)]/15'
              : 'text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]',
          )}
        >
          <Wrench size={13} aria-hidden />
          <span>{toolSelection.label}</span>
          {toolSelection.count !== undefined ? (
            <span className="min-w-[1ch] text-[10.5px] font-semibold tabular-nums">
              {toolSelection.count}
            </span>
          ) : null}
        </button>
      </div>
      <div className="my-1 h-1" aria-hidden />
      <div className="flex flex-col gap-0.5" role="radiogroup" aria-label={label}>
        {modeItems.map((item) => (
          <ToolModeRow key={item.mode} item={item} />
        ))}
      </div>
      {secondaryItems && secondaryItems.length > 0 ? (
        <>
          <div className="my-1 h-1" aria-hidden />
          <div className="flex flex-col gap-0.5">
            {secondaryItems.map((item) => (
              <FeatureRow key={item.key} item={item} onAfter={onAfter} />
            ))}
          </div>
        </>
      ) : null}
    </div>
  )
}

export function Composer({
  modelId,
  onModelChange,
  fast,
  onFastChange,
  onSubmit,
  onStop,
  streaming,
  initialValue = '',
  placeholder,
  compact = false,
  illustrated = false,
  autoFocus = false,
  fillRequest,
  menuSide = 'top',
  viewTransitionAnchor = false,
  draftScope,
  scopeReady = true,
  conversationId,
  workspaceId: scopedWorkspaceId,
  commandsEnabled = false,
  ensureConversationId,
  onAttachmentsDrained,
  kbIds,
  projectKBId,
  onKBChange,
  modelPickerInHeader = false,
}: ComposerProps) {
  const { t, i18n } = useTranslation(['chat', 'library'])
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const user = useAuth((state) => state.user)
  const userId = user?.id
  const activeWorkspaceId = useWorkspaces((state) => state.activeId ?? undefined)
  const workspaceId = scopedWorkspaceId !== undefined ? scopedWorkspaceId ?? undefined : activeWorkspaceId
  const workspacesLoaded = useWorkspaces((state) => state.loaded)
  const workspacePolicyLoading = useWorkspaces((state) =>
    workspaceId ? state.policyLoading[workspaceId] === true : false,
  )
  const workspaceSwitching = useWorkspaces((state) => state.switching)
  const workspacePolicyError = useWorkspaces((state) =>
    workspaceId ? state.policyErrors[workspaceId] : null,
  )
  const activeWorkspace = useWorkspaces((state) =>
    workspaceId ? state.workspaces.find((workspace) => workspace.id === workspaceId) : undefined,
  )
  const workspacePolicy = useWorkspaces((state) =>
    workspaceId ? state.policies[workspaceId] : undefined,
  )
  const workspaceCaps = workspaceCapabilitiesForScope(workspaceId, workspacePolicy, {
    workspacesLoaded,
    policyLoading: workspacePolicyLoading,
    switching: workspaceSwitching,
    policyError: workspacePolicyError,
  })
  const workspacePolicyResolved = workspacePolicyResolvedForScope(workspaceId, workspacePolicy, {
    workspacesLoaded,
    policyLoading: workspacePolicyLoading,
    switching: workspaceSwitching,
    policyError: workspacePolicyError,
  })
  const workspaceToolCallingExplicitlyDisabled =
    workspacePolicyResolved && !workspaceCaps.toolCalling
  // Resource-library read access is intentionally broader than use access,
  // but the composer must never suggest or submit a resource a member cannot
  // use. During workspace hydration, fail closed until the member row arrives.
  const canUseWorkspacePrompts = userCan(user, 'allow_prompts') && (!workspaceId || workspaceCaps.prompts) &&
    (!workspaceId || workspaceMemberCanUse(activeWorkspace, 'prompt'))
  const canUseWorkspaceSkills = userCan(user, 'allow_skills') && (!workspaceId || workspaceCaps.skills) &&
    (!workspaceId || workspaceMemberCanUse(activeWorkspace, 'skill'))
  const canUseKnowledgeBases = userCan(user, 'allow_knowledge_bases') && workspaceCaps.knowledgeBases
  const canUploadFiles = userCan(user, 'allow_file_upload') && workspaceCaps.fileUpload
  const [sandboxAvailable, setSandboxAvailable] = useState(false)
  const [folderUpload, setFolderUpload] = useState<{ name: string; progress: number } | null>(null)
  const workspaceAllowsFolderTool = !workspaceId || (
    activeWorkspace != null && activeWorkspace.role !== 'guest' && workspacePolicy != null &&
    ((workspacePolicy.AllowedToolIDs.length === 0 && workspacePolicy.AllowedMCPServerIDs.length === 0) ||
      workspacePolicy.AllowedToolIDs.includes('builtin:python_execute'))
  )
  const canUploadFolder = canUploadFiles && workspaceCaps.toolCalling && workspaceAllowsFolderTool && sandboxAvailable
  useEffect(() => {
    let active = true
    const refresh = () => {
      void conversationsApi.sandboxUploadAvailability()
        .then((result) => { if (active) setSandboxAvailable(result.available) })
        .catch(() => { if (active) setSandboxAvailable(false) })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => { active = false; window.removeEventListener('focus', refresh) }
  }, [])
  const canUploadFilesRef = useRef(canUploadFiles)
  canUploadFilesRef.current = canUploadFiles
  const canUseVoice = userCan(user, 'allow_voice_transcription')
  const canDraw = userCan(user, 'allow_drawing') && workspaceCaps.drawing
  const workspaceIdRef = useRef(workspaceId)
  workspaceIdRef.current = workspaceId
  const mode = useComposerPrefs((s) => s.mode)
  const setMode = useComposerPrefs((s) => s.setMode)
  // §verify: when on, the answer is fact-checked by a second model this turn.
  const verify = useComposerPrefs((s) => s.verify)
  const setVerify = useComposerPrefs((s) => s.setVerify)
  const optimizeImagePrompt = useComposerPrefs((s) => s.optimizeImagePrompt)
  const setOptimizeImagePrompt = useComposerPrefs((s) => s.setOptimizeImagePrompt)
  // Tool policy is scoped to this conversation (or the new-chat draft). The
  // administrator-provided default is used whenever this scope has no override.
  const toolModeScope = conversationId ?? draftScope ?? 'new-chat'
  const skillPreferenceScope = `${user?.id ?? ''}:${toolModeScope}`
  const disabledModelSkillIds = useComposerPrefs(s => s.disabledModelSkillIdsByScope[skillPreferenceScope] ?? EMPTY_SKILL_IDS)
  const setDisabledModelSkillIds = useComposerPrefs(s => s.setDisabledModelSkillIds)
  const hasToolModeOverride = useComposerPrefs((s) =>
    Object.prototype.hasOwnProperty.call(s.toolModesByScope, toolModeScope),
  )
  const toolMode = useComposerPrefs((s) => s.toolModesByScope[toolModeScope] ?? s.defaultToolMode)
  const setToolMode = useComposerPrefs((s) => s.setToolMode)
  const clearToolMode = useComposerPrefs((s) => s.clearToolMode)
  const forceWebSearch = useComposerPrefs((s) => s.forceWebSearchByScope[toolModeScope] === true)
  const setForceWebSearch = useComposerPrefs((s) => s.setForceWebSearch)
  const selectedToolIds = useComposerPrefs((s) =>
    modelId ? s.selectedToolIdsByModel[modelId] : undefined,
  )
  const setSelectedToolIds = useComposerPrefs((s) => s.setSelectedToolIds)
  const cachedParamValues = useComposerPrefs((s) => (modelId ? s.paramValuesByModel[modelId] : undefined))
  const setCachedParamValues = useComposerPrefs((s) => s.setParamValues)
  const cachedDraft = useComposerPrefs((s) => (draftScope ? s.draftsByScope[draftScope] : undefined))
  const setCachedDraft = useComposerPrefs((s) => s.setDraft)
  const queuedTurn = useQueuedTurns((s) =>
    conversationId ? s.turnsByConversation[conversationId] : undefined,
  )
  const enqueueTurn = useQueuedTurns((s) => s.enqueue)
  const withdrawTurn = useQueuedTurns((s) => s.withdraw)
  const paramValues = cachedParamValues ?? EMPTY_PARAM_VALUES
  const [value, setValue] = useState(() => (draftScope ? cachedDraft ?? initialValue : initialValue))
  const valueRef = useRef(value)
  const draftScopeRef = useRef(draftScope)
  const [attachments, setAttachments] = useState<PendingAttachment[]>([])
  useEffect(() => useRecordings.subscribe(({ change }, prev) => {
    if (!change || change === prev.change) return
    setAttachments((current) => current.map((a) => a.id === change.id
      ? { ...a, ingest: restoredIngestStatus(change.status), ingestErrorCode: change.error, ingestRetrying: false }
      : a))
  }), [])
  useAttachmentIngest(attachments, setAttachments, canUploadFiles, `${user?.id ?? ''}:${conversationId ?? draftScope ?? ''}`)
  const attachmentsRef = useRef<PendingAttachment[]>([])
  const attachmentScopeRef = useRef(conversationId)
  const [restoringAttachments, setRestoringAttachments] = useState(Boolean(conversationId))
  const [kbList, setKBList] = useState<ApiKnowledgeBase[]>([])
  const [kbLoading, setKBLoading] = useState(false)
  const [kbLoaded, setKBLoaded] = useState(false)
  const [kbLoadFailed, setKBLoadFailed] = useState(false)
  const kbLoadRequestRef = useRef(0)
  const [librarySkills, setLibrarySkills] = useState<ApiUserSkill[]>([])
  const [libraryPrompts, setLibraryPrompts] = useState<ApiUserPrompt[]>([])
  const [libraryLoading, setLibraryLoading] = useState(true)
  const [libraryLoadFailed, setLibraryLoadFailed] = useState(false)
  const [selectedSkills, setSelectedSkills] = useState<ApiUserSkill[]>([])
  const libraryLoadRequestRef = useRef(0)
  const [commandQuery, setCommandQuery] = useState<ComposerCommandQuery | null>(null)
  const [commandIndex, setCommandIndex] = useState(0)
  const [executingCommand, setExecutingCommand] = useState<{
    kind: 'compact'
    conversationId: string
    token: number
  } | null>(null)
  const compactCommandRunRef = useRef<{
    conversationId: string
    token: number
    progressToast: string
  } | null>(null)
  const compactCommandGateRef = useRef(createScopedCommandGate())
  const commandConversationIdRef = useRef(conversationId)
  commandConversationIdRef.current = conversationId
  const executingCurrentCommand =
    executingCommand && executingCommand.conversationId === conversationId ? executingCommand.kind : null
  const [dismissedCommandKey, setDismissedCommandKey] = useState('')
  const commandMenuRef = useRef<HTMLDivElement>(null)
  const composerRootRef = useRef<HTMLDivElement>(null)
  const composerBodyRef = useRef<HTMLDivElement>(null)
  useAnimatedAutoHeight(composerRootRef, composerBodyRef)
  const [commandPosition, setCommandPosition] = useState<ComposerCommandPosition | null>(null)
  // Drag-and-drop file upload. `dragOver` is driven by WINDOW-level listeners
  // (see the effect below) so a file can be dropped ANYWHERE on the page, not
  // only onto the composer surface. dragDepthRef balances nested
  // dragenter/dragleave so the full-screen overlay doesn't flicker as the
  // pointer crosses child elements. handleAttachRef exposes the latest attach
  // handler to those window listeners without re-subscribing them each render.
  const [dragOver, setDragOver] = useState(false)
  const dragDepthRef = useRef(0)
  const handleAttachRef = useRef<(files: FileList | null) => Promise<number>>(() => Promise.resolve(0))
  // Narrow screens collapse every secondary action into a single "+" menu
  // (Gemini/ChatGPT-mobile pattern) so the row never overflows and tap targets
  // stay large. 639px = Tailwind's `sm` breakpoint minus 1.
  const isMobile = useMediaQuery('(max-width: 639px)')
  const isTouchDevice = useMediaQuery('(pointer: coarse)')
  const [moreOpen, setMoreOpen] = useState(false)
  const [toolUsePanel, setToolUsePanel] = useState<ToolUsePanel>('root')
  // The "+" menu shares features, folder upload and KB selection on all sizes.
  const [featuresOpen, setFeaturesOpen] = useState(false)
  const kbMenuBackRef = useRef<HTMLButtonElement>(null)
  const kbMenuEntryRef = useRef<HTMLButtonElement>(null)
  const skillMenuBackRef = useRef<HTMLButtonElement>(null)
  const skillMenuEntryRef = useRef<HTMLButtonElement>(null)
  const previousMenuPanelRef = useRef<ToolUsePanel>('root')
  useEffect(() => {
    if (moreOpen || featuresOpen) {
      if (toolUsePanel === 'skills') skillMenuBackRef.current?.focus()
      else if (previousMenuPanelRef.current === 'skills' && toolUsePanel === 'root') skillMenuEntryRef.current?.focus()
      else if (toolUsePanel === 'knowledge-bases') kbMenuBackRef.current?.focus()
      else if (previousMenuPanelRef.current === 'knowledge-bases' && toolUsePanel === 'root') kbMenuEntryRef.current?.focus()
    }
    previousMenuPanelRef.current = toolUsePanel
  }, [featuresOpen, moreOpen, toolUsePanel])
  const [toolSelectionOpen, setToolSelectionOpen] = useState(false)
  const handleSelectedToolIdsChange = useCallback(
    (ids: string[] | undefined) => {
      // Keep the UI fail-closed while a workspace policy is being refreshed,
      // without treating that temporary state as a user preference change.
      if (workspaceId && !workspacePolicyResolved) return
      setSelectedToolIds(modelId, workspaceCaps.toolCalling ? ids : undefined)
    },
    [modelId, setSelectedToolIds, workspaceCaps.toolCalling, workspaceId, workspacePolicyResolved],
  )
  const loadKBList = useCallback(async () => {
    if (!canUseKnowledgeBases) {
      kbLoadRequestRef.current += 1
      setKBList([])
      setKBLoading(false)
      setKBLoaded(true)
      setKBLoadFailed(false)
      return
    }
    const requestID = ++kbLoadRequestRef.current
    setKBLoading(true)
    setKBLoadFailed(false)
    try {
      const rows = await kbsApi.list(workspaceId)
      if (requestID !== kbLoadRequestRef.current) return
      setKBList(rows)
      setKBLoaded(true)
      const allowed = new Set(rows.map((row) => row.id))
      const current = kbIds ?? []
      const valid = current.filter((id) => id === projectKBId || allowed.has(id))
      if (valid.length !== current.length) onKBChange?.(valid)
    } catch {
      if (requestID !== kbLoadRequestRef.current) return
      setKBLoadFailed(true)
      setKBLoaded(true)
    } finally {
      if (requestID === kbLoadRequestRef.current) setKBLoading(false)
    }
  }, [canUseKnowledgeBases, kbIds, onKBChange, projectKBId, workspaceId])

  const loadLibrary = useCallback(async (requestedWorkspaceID = workspaceIdRef.current) => {
    const requestID = ++libraryLoadRequestRef.current
    setLibraryLoading(true)
    setLibraryLoadFailed(false)
    setLibrarySkills([])
    setLibraryPrompts([])
    try {
      const [skills, prompts] = await Promise.all([
        canUseWorkspaceSkills
          ? libraryApi.skillCommands(requestedWorkspaceID)
          : Promise.resolve([] as ApiUserSkill[]),
        canUseWorkspacePrompts
          ? libraryApi.prompts(requestedWorkspaceID)
          : Promise.resolve([] as ApiUserPrompt[]),
      ])
      if (requestID !== libraryLoadRequestRef.current || workspaceIdRef.current !== requestedWorkspaceID) return
      // Keep the resource rows available to the library page, but only expose
      // families this member may use inside the composer. This also prevents a
      // stale permission response from leaving selectable skill ids in state.
      setLibrarySkills(canUseWorkspaceSkills ? skills : [])
      setLibraryPrompts(canUseWorkspacePrompts ? prompts : [])
      const allowedSkills = new Set(skills.map((skill) => skill.id))
      setSelectedSkills((current) =>
        workspaceId && !workspacePolicyResolved
          ? current
          : canUseWorkspaceSkills
            ? current.filter((skill) => allowedSkills.has(skill.id))
            : [],
      )
    } catch {
      if (requestID !== libraryLoadRequestRef.current || workspaceIdRef.current !== requestedWorkspaceID) return
      setLibrarySkills([])
      setLibraryPrompts([])
      setLibraryLoadFailed(true)
      if (!workspaceId || workspacePolicyResolved) setSelectedSkills([])
    } finally {
      if (requestID === libraryLoadRequestRef.current && workspaceIdRef.current === requestedWorkspaceID) setLibraryLoading(false)
    }
  }, [canUseWorkspacePrompts, canUseWorkspaceSkills, workspaceId, workspacePolicyResolved])

  useEffect(() => {
    // KB visibility is workspace-scoped. Invalidate both cached rows and any
    // older request so a late response from the previous space cannot populate
    // the mention menu after a workspace switch.
    kbLoadRequestRef.current += 1
    setKBList([])
    setKBLoading(false)
    setKBLoaded(false)
    setKBLoadFailed(false)
    setToolUsePanel('root')
    setCommandQuery(null)
  }, [canUseKnowledgeBases, workspaceId])

  useEffect(() => {
    if (canUseKnowledgeBases) return
    setToolUsePanel((panel) => panel === 'knowledge-bases' ? 'root' : panel)
    if ((kbIds ?? []).some((id) => id && id !== projectKBId)) onKBChange?.([])
  }, [canUseKnowledgeBases, kbIds, onKBChange, projectKBId])
  const ref = useRef<RichComposerEditorHandle>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const imageFileRef = useRef<HTMLInputElement>(null)
  const cameraFileRef = useRef<HTMLInputElement>(null)
  const folderFileRef = useRef<HTMLInputElement>(null)
  /**
   * True while a File System Access directory pick is in flight.
   *
   * That picker is asynchronous and returns handles rather than a FileList, so
   * it cannot ride the input's `change` event. Its own promise carries the
   * result, and this ref lets the click handler fall back to the hidden
   * `webkitdirectory` input when the walk finds nothing to offer.
   */
  const folderPickPending = useRef(false)
  const [formulaOpen, setFormulaOpen] = useState(false)
  const [formulaTarget, setFormulaTarget] = useState<FormulaTarget | null>(null)
  const formulaSelectionRef = useRef<{ from: number; to: number } | null>(null)
  const submittingRef = useRef(false)
  // §2.7 re-entry guard for the long-draft → .txt conversion in handleSubmit.
  const convertingRef = useRef(false)
  const activeUploadControllers = useRef<Map<string, AbortController>>(new Map())
  const ingestRetries = useRef(new Set<string>())
  // Local ids explicitly removed while an upload is still in flight. If the
  // request completes after removal, immediately delete the backend file/doc.
  const removedAttachmentIds = useRef<Set<string>>(new Set())
  // Attachments already committed to a sent message. A draft-file restore fetch
  // fired at conversation-creation time (e.g. pasting an image on the home
  // screen lazily creates the scope) can resolve AFTER the send cleared the
  // composer, re-adding the just-sent file. These ids are filtered out of any
  // late restore so a sent attachment never bounces back into the input.
  const committedAttachmentIds = useRef<Set<string>>(new Set())

  useEffect(() => {
    const invalidated = compactCommandGateRef.current.invalidateExcept(conversationId)
    if (!invalidated) return
    const active = compactCommandRunRef.current
    if (!active || active.token !== invalidated.token) return
    useToastStore.getState().dismiss(active.progressToast)
    compactCommandRunRef.current = null
    setExecutingCommand((current) => (current?.token === active.token ? null : current))
  }, [conversationId])

  useEffect(
    () => () => {
      const active = compactCommandRunRef.current
      if (active) useToastStore.getState().dismiss(active.progressToast)
      compactCommandGateRef.current.clear()
      compactCommandRunRef.current = null
    },
    [],
  )
  // Latest onAttachmentsDrained, readable from async upload callbacks without
  // capturing a stale closure.
  const onAttachmentsDrainedRef = useRef(onAttachmentsDrained)
  onAttachmentsDrainedRef.current = onAttachmentsDrained
  // True only after listDraftFiles has SUCCESSFULLY enumerated this scope's
  // server-side draft files at least once. The drain signal (discard the draft
  // conversation) is gated on it: while the restore is in flight or after it
  // failed, the composer's local chips may not reflect files the conversation
  // still holds (e.g. a recovered previous-session draft), and discarding then
  // would delete those files. Reset whenever the scope changes.
  const draftFilesLoadedRef = useRef(false)
  // Fire the drain signal only when we're certain the conversation holds no
  // remaining server-side files (all local chips gone AND the server set is known).
  const maybeSignalDrained = useCallback(() => {
    if (draftFilesLoadedRef.current) onAttachmentsDrainedRef.current?.()
  }, [])
  // The horizontal attachment rail (chips). A plain mouse wheel only scrolls
  // vertically, so translate dominant vertical wheel deltas into horizontal
  // scroll when the rail overflows — trackpads already pan natively. Native
  // listener because React root-delegates wheel as passive (preventDefault
  // would be ignored via onWheel).
  const chipsRailRef = useRef<HTMLDivElement | null>(null)
  const hasAttachments = attachments.length > 0
  /** >4 chips: chips stop shrinking and the rail scrolls horizontally instead. */
  const manyAttachments = attachments.length > 4
  /**
   * The chip rail's contents: one node per uploaded folder, plus loose files,
   * in attach order. Folder members stay ordinary attachments for sending — this
   * only changes how many boxes the user has to look at.
   */
  const chipRail = useMemo(() => chipRailItems(attachments), [attachments])

  useEffect(() => {
    void loadLibrary(workspaceId)
    return () => {
      libraryLoadRequestRef.current += 1
    }
  }, [loadLibrary, workspaceId])

  useEffect(
    () =>
      subscribeAccessInvalidation((event) => {
        if (event.kind === 'account') void loadLibrary()
        if (event.kind === 'account' || event.kind === 'workspace' || event.kind === 'knowledge-base') {
          setKBLoaded(false)
          setToolUsePanel((panel) => panel === 'knowledge-bases' ? 'root' : panel)
          void loadKBList()
        }
      }),
    [loadKBList, loadLibrary],
  )

  useEffect(() => {
    setSelectedSkills([])
    setCommandQuery(null)
  }, [conversationId, draftScope])

  useEffect(() => {
    // A permission update can arrive while a composer is open. Remove any
    // already-selected skills immediately so a queued/sent turn cannot carry
    // a now-forbidden skill id while the next library request is in flight.
    if (workspacePolicyResolved && !canUseWorkspaceSkills) setSelectedSkills([])
    if (workspacePolicyResolved && !canUseWorkspacePrompts)
      setCommandQuery((current) => current?.trigger === '/' ? current : null)
  }, [canUseWorkspacePrompts, canUseWorkspaceSkills, workspacePolicyResolved])
  useEffect(() => {
    const el = chipsRailRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      // deltaMode 1 = lines (Firefox wheel) — normalise to pixels.
      el.scrollLeft += e.deltaMode === 1 ? e.deltaY * 24 : e.deltaY
      e.preventDefault()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [hasAttachments])
  // §full-screen drop: accept image/file drops anywhere in the window, not just
  // on the composer. Window-level listeners raise a full-viewport overlay while
  // a file is dragged in and route the drop through the same handleAttach path.
  // Only ONE composer is ever mounted (home / thread / project routes are
  // mutually exclusive), so a single window listener set never double-handles.
  useEffect(() => {
    if (!canUploadFiles) return
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      dragDepthRef.current += 1
      setDragOver(true)
    }
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return
      // preventDefault marks the whole window a valid drop target and stops the
      // browser from navigating to a file dropped outside the composer.
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
      // Self-heal the overlay if a dragenter was missed (some browsers skip it
      // when the drag originates outside the document).
      if (dragDepthRef.current === 0) dragDepthRef.current = 1
      setDragOver(true)
    }
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
      if (dragDepthRef.current === 0) setDragOver(false)
    }
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      dragDepthRef.current = 0
      setDragOver(false)
      if (containsDroppedDirectory(e.dataTransfer?.items ?? null, e.dataTransfer?.files ?? null)) {
        toast.error(t('composer.folderDropUsePicker', { defaultValue: 'Use Upload folder to send a directory to the sandbox.' }))
        return
      }
      if (e.dataTransfer?.files?.length) void handleAttachRef.current(e.dataTransfer.files)
    }
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [canUploadFiles, t])

  // § paste-to-attach: a file copied on the machine (Finder/Explorer copy,
  // screenshot) pasted ANYWHERE inside the composer attaches it — including when
  // focus sits on the file area instead of the textarea. The editor's own
  // ProseMirror handlePaste already consumes file pastes inside the textarea
  // (preventDefault + onPasteFiles), so those are skipped here via
  // `defaultPrevented` — otherwise one paste would upload twice. Target
  // containment keeps pastes in other surfaces (settings, dialogs) untouched;
  // only ONE composer is ever mounted, so the listener never double-handles.
  useEffect(() => {
    if (!canUploadFiles) return
    const onWindowPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return
      const root = composerRootRef.current
      if (!root || !(e.target instanceof Node) || !root.contains(e.target)) return
      const files = Array.from(e.clipboardData?.files ?? [])
      if (files.length === 0) return
      e.preventDefault()
      const dt = new DataTransfer()
      files.forEach((file) => dt.items.add(file))
      void handleAttachRef.current(dt.files)
    }
    window.addEventListener('paste', onWindowPaste)
    return () => window.removeEventListener('paste', onWindowPaste)
  }, [canUploadFiles])
  useEffect(() => {
    attachmentsRef.current = attachments
  }, [attachments])
  useEffect(() => {
    if (canUploadFiles) return
    dragDepthRef.current = 0
    setDragOver(false)
    activeUploadControllers.current.forEach((controller) => controller.abort())
    activeUploadControllers.current.clear()
    draftFilesLoadedRef.current = false
    setAttachments((items) => {
      if (items.length === 0) return items
      for (const item of items) {
        removedAttachmentIds.current.add(item.id)
        if (item.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl)
      }
      return []
    })
  }, [canUploadFiles])
  // Voice input (§ whisper). Record via MediaRecorder, then transcribe through
  // the admin-configured /audio/transcriptions endpoint and insert the text.
  const [recording, setRecording] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  // Volcano live-streaming voice (§ Volcano ASR). `sttProvider` picks the flow;
  // `streamConnecting` covers the mic-acquire + socket-connect gap before audio
  // flows. streamBaseRef holds the composer text the live transcript appends to.
  const [sttProvider, setSttProvider] = useState('gpt')
  // § voice engine: the user's default (Settings → Models) resolved against what
  // works here — the administrator's service ("model") and/or the browser's own
  // Web Speech engine ("browser"). Nothing is enabled until the server
  // capability is known, so a click can never pick the wrong engine.
  const [serverVoiceEnabled, setServerVoiceEnabled] = useState(false)
  const [sttLoaded, setSttLoaded] = useState(false)
  const [browserSpeechAvailable] = useState(browserSpeechSupported)
  const speechEngine = sttLoaded
    ? resolveSpeechEngine(speechEnginePreference(user?.settings), {
        serverEnabled: serverVoiceEnabled,
        browserSupported: browserSpeechAvailable,
      })
    : null
  const voiceEnabled = speechEngine !== null
  const browserSpeechRef = useRef<BrowserSpeechController | null>(null)
  const recordStartedAtRef = useRef(0)
  const [voiceStarting, setVoiceStarting] = useState(false)
  const [streamConnecting, setStreamConnecting] = useState(false)
  const streamCtlRef = useRef<VoiceStreamController | null>(null)
  const recordingStreamRef = useRef<MediaStream | null>(null)
  const streamBaseRef = useRef('')
  const streamAttemptRef = useRef(0)
  // getUserMedia resolves after an arbitrary permission delay. A monotonically
  // increasing attempt id lets cancel/unmount invalidate a late stream before it
  // can create an orphan MediaRecorder or retain the microphone.
  const voiceStartAttemptRef = useRef(0)
  const voiceStartingRef = useRef(false)
  const transcriptionAttemptRef = useRef(0)

  useEffect(() => {
    if (!canUseVoice) {
      voiceStartAttemptRef.current += 1
      voiceStartingRef.current = false
      transcriptionAttemptRef.current += 1
      streamAttemptRef.current += 1
      streamCtlRef.current?.cancel()
      streamCtlRef.current = null
      browserSpeechRef.current?.cancel()
      browserSpeechRef.current = null
      const recorder = recorderRef.current
      if (recorder && recorder.state !== 'inactive') {
        recorder.ondataavailable = null
        recorder.onstop = null
        recorder.stop()
      }
      recordingStreamRef.current?.getTracks().forEach((track) => track.stop())
      recordingStreamRef.current = null
      recorderRef.current = null
      chunksRef.current = []
      setVoiceStarting(false)
      setStreamConnecting(false)
      setRecording(false)
      setTranscribing(false)
      setServerVoiceEnabled(false)
      setSttLoaded(false)
      return
    }
    let live = true
    void loadSttCapability(userId).then((capability) => {
      if (live) {
        setSttProvider(capability.provider)
        setServerVoiceEnabled(capability.enabled)
        setSttLoaded(true)
      }
    })
    return () => {
      live = false
    }
  }, [canUseVoice, userId])

  // Never leave the mic hot / a socket open when the composer unmounts. The
  // recorded-clip path needs explicit track cleanup too; stopping only the live
  // WebSocket path leaves the browser's microphone indicator active.
  useEffect(
    () => () => {
      voiceStartAttemptRef.current += 1
      voiceStartingRef.current = false
      transcriptionAttemptRef.current += 1
      streamAttemptRef.current += 1
      streamCtlRef.current?.cancel()
      browserSpeechRef.current?.cancel()
      browserSpeechRef.current = null
      const recorder = recorderRef.current
      if (recorder && recorder.state !== 'inactive') {
        recorder.ondataavailable = null
        recorder.onstop = null
        recorder.stop()
      }
      recordingStreamRef.current?.getTracks().forEach((track) => track.stop())
      recordingStreamRef.current = null
      recorderRef.current = null
    },
    [],
  )
  const updateValue = useCallback(
    (next: string) => {
      valueRef.current = next
      setValue(next)
      if (draftScope) setCachedDraft(draftScope, next)
    },
    [draftScope, setCachedDraft],
  )

  useEffect(() => {
    valueRef.current = value
  }, [value])

  // §23: the invisible-upgrade reload must never destroy unsent work. Register
  // as a reload blocker while the composer holds anything the user would lose:
  // typed text (thread composers keep it in React state only), staged
  // attachments, or an active / still-transcribing voice recording.
  const hasUnsentWork =
    value.trim().length > 0 ||
    attachments.length > 0 ||
    selectedSkills.length > 0 ||
    Boolean(queuedTurn) ||
    (kbIds ?? []).some((id) => id && id !== projectKBId) ||
    recording ||
    transcribing ||
    streamConnecting ||
    voiceStarting
  useEffect(() => {
    if (!hasUnsentWork) return
    return blockReload()
  }, [hasUnsentWork])

  useEffect(() => {
    if (draftScopeRef.current === draftScope) return
    draftScopeRef.current = draftScope
    updateValue(draftScope ? cachedDraft ?? initialValue : initialValue)
  }, [cachedDraft, draftScope, initialValue, updateValue])

  // Mic toggle. Volcano streams live; every other provider records a clip and
  // transcribes it. A second click always stops whatever is active.
  async function toggleVoice() {
    if (!canUseVoice || !voiceEnabled || transcribing) return
    if (
      voiceStartingRef.current ||
      recording ||
      streamConnecting ||
      streamCtlRef.current ||
      browserSpeechRef.current
    ) {
      stopVoice()
      return
    }
    if (speechEngine === 'browser') {
      startBrowserRecognition()
      return
    }
    if (sttProvider === 'volcano') {
      await startStreaming()
      return
    }
    await startRecording()
  }

  function stopVoice() {
    if (voiceStartingRef.current) {
      voiceStartAttemptRef.current += 1
      voiceStartingRef.current = false
      setVoiceStarting(false)
      return
    }
    if (browserSpeechRef.current) {
      // Listening (or still waiting for the browser to start) → stop and let
      // the engine deliver its final words.
      setTranscribing(true)
      browserSpeechRef.current.stop()
      return
    }
    if (streamCtlRef.current) {
      // Listening → stop the mic and wait for the final transcript.
      setTranscribing(true)
      streamCtlRef.current.stop()
      return
    }
    if (streamConnecting) {
      // Still connecting — invalidate this attempt. If its WebSocket resolves
      // later, startStreaming() tears it down without touching a newer attempt.
      streamAttemptRef.current += 1
      setStreamConnecting(false)
      return
    }
    const recorder = recorderRef.current
    if (recorder && recorder.state !== 'inactive') recorder.stop()
  }

  // Volcano live path: append the incremental transcript to whatever text the
  // composer already held when recording started.
  async function startStreaming() {
    const attempt = streamAttemptRef.current + 1
    streamAttemptRef.current = attempt
    setStreamConnecting(true)
    const base = valueRef.current
    streamBaseRef.current = base.trim() ? base.trimEnd() + ' ' : ''
    try {
      const ctl = await startVoiceStream({
        onReady: () => {
          if (streamAttemptRef.current !== attempt) return
          setStreamConnecting(false)
          setRecording(true)
        },
        onPartial: (text) => {
          if (streamAttemptRef.current === attempt) updateValue(streamBaseRef.current + text)
        },
        onFinal: (text, code) => {
          if (streamAttemptRef.current !== attempt) return
          if (text) {
            updateValue(streamBaseRef.current + text)
            requestAnimationFrame(() => ref.current?.focus('end'))
          }
          if (code === 'credits_exhausted') toast.error(t('composer.voiceCreditsExhausted'))
        },
        onError: (_message, code) => {
          if (streamAttemptRef.current !== attempt) return
          toast.error(code === 'insufficient_credits' ? t('composer.voiceInsufficientCredits') : t('composer.voiceFailed'))
        },
        onClose: () => {
          if (streamAttemptRef.current !== attempt) return
          streamCtlRef.current = null
          setRecording(false)
          setStreamConnecting(false)
          setTranscribing(false)
        },
      })
      if (streamAttemptRef.current !== attempt) {
        ctl.cancel()
        return
      }
      streamCtlRef.current = ctl
    } catch (e) {
      if (streamAttemptRef.current !== attempt) return
      setStreamConnecting(false)
      const msg = e instanceof Error ? e.message : ''
      toast.error(msg === 'unsupported' ? t('composer.voiceUnsupported') : t('composer.voicePermission'))
    }
  }

  // Browser path (§ voice): the browser's own Web Speech engine — free and never
  // routed through our server. Like the Volcano path, the live transcript is
  // appended to whatever text the composer held when listening started.
  function startBrowserRecognition() {
    const attempt = streamAttemptRef.current + 1
    streamAttemptRef.current = attempt
    const base = valueRef.current
    const withBase = (text: string) => (text ? joinTranscript(base, text) : base)
    setStreamConnecting(true)
    try {
      browserSpeechRef.current = startBrowserSpeech(speechLangFor(i18n.resolvedLanguage ?? i18n.language), {
        onStart: () => {
          if (streamAttemptRef.current !== attempt) return
          setStreamConnecting(false)
          setRecording(true)
        },
        onPartial: (text) => {
          if (streamAttemptRef.current === attempt) updateValue(withBase(text))
        },
        onFinal: (text) => {
          if (streamAttemptRef.current !== attempt || !text) return
          updateValue(withBase(text))
          requestAnimationFrame(() => ref.current?.focus('end'))
        },
        onError: (error) => {
          if (streamAttemptRef.current === attempt) toast.error(t(browserSpeechErrorKey(error)))
        },
        onEnd: () => {
          if (streamAttemptRef.current !== attempt) return
          browserSpeechRef.current = null
          setRecording(false)
          setStreamConnecting(false)
          setTranscribing(false)
        },
      })
    } catch {
      browserSpeechRef.current = null
      setStreamConnecting(false)
      toast.error(t('composer.voiceUnsupported'))
    }
  }

  // Whisper / OpenAI-compatible path: record a clip via MediaRecorder, then POST.
  async function startRecording() {
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      toast.error(t('composer.voiceUnsupported'))
      return
    }
    const attempt = voiceStartAttemptRef.current + 1
    voiceStartAttemptRef.current = attempt
    voiceStartingRef.current = true
    setVoiceStarting(true)
    let stream: MediaStream | undefined
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (voiceStartAttemptRef.current !== attempt) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
    } catch {
      if (voiceStartAttemptRef.current === attempt) toast.error(t('composer.voicePermission'))
      return
    } finally {
      if (voiceStartAttemptRef.current === attempt) {
        voiceStartingRef.current = false
        setVoiceStarting(false)
      }
    }
    if (!stream || voiceStartAttemptRef.current !== attempt) return

    try {
      const rec = new MediaRecorder(stream)
      recordingStreamRef.current = stream
      chunksRef.current = []
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data)
      }
      rec.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop())
        if (recordingStreamRef.current === stream) recordingStreamRef.current = null
        if (recorderRef.current === rec) recorderRef.current = null
        setRecording(false)
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' })
        if (blob.size === 0) return
        setTranscribing(true)
        void transcribeRecording(blob, performance.now() - recordStartedAtRef.current)
      }
      recorderRef.current = rec
      rec.start()
      recordStartedAtRef.current = performance.now()
      setRecording(true)
    } catch {
      stream.getTracks().forEach((track) => track.stop())
      if (recordingStreamRef.current === stream) recordingStreamRef.current = null
      if (voiceStartAttemptRef.current === attempt) toast.error(t('composer.voiceUnsupported'))
    }
  }

  // Send a recording for transcription. MediaRecorder's streaming WebM often has
  // no parseable duration, which makes some transcription upstreams 500 ("webm
  // duration parsing requires full EBML parser"). Re-encode to a 16 kHz mono WAV
  // (explicit duration, speech-model-native rate); fall back to the raw recording
  // if the browser can't decode it.
  async function transcribeRecording(blob: Blob, durationMs: number) {
    const attempt = transcriptionAttemptRef.current + 1
    transcriptionAttemptRef.current = attempt
    try {
      let sendBlob = blob
      let filename = blob.type.includes('mp4') ? 'audio.mp4' : 'audio.webm'
      try {
        sendBlob = await encodeWavFromBlob(blob)
        filename = 'audio.wav'
      } catch {
        /* browser can't decode — send the original recording as-is */
      }
      const { text } = await audioApi.transcribe(sendBlob, filename, durationMs)
      if (text && canUseVoice && transcriptionAttemptRef.current === attempt) {
        const current = valueRef.current
        updateValue((current.trim() ? current.trimEnd() + ' ' : '') + text)
        requestAnimationFrame(() => ref.current?.focus('end'))
      }
    } catch (e) {
      if (canUseVoice && transcriptionAttemptRef.current === attempt) {
        toast.error(
          isInsufficientCreditsError(e)
            ? t('composer.voiceInsufficientCredits')
            : e instanceof ApiError
              ? e.message
              : t('composer.voiceFailed'),
        )
      }
    } finally {
      if (transcriptionAttemptRef.current === attempt) setTranscribing(false)
    }
  }
  const currentModel = useModels((s) => findSelectedModel(modelId, s.models, s.imageModels))
  const modelsLoaded = useModels((s) => s.loaded)
  const imageModelsLoaded = useModels((s) => s.imageModelsLoaded)
  const modelsLoadedScope = useModels((s) => s.loadedScope)
  const modelsLoadedPolicyKey = useModels((s) => s.loadedPolicyKey)
  const fastAvailable = useModels((s) => s.fastAvailable)
  const fastVision = useModels((s) => s.fastVision)
  const visionAvailable = useModels((s) => s.visionAvailable)
  const modelCatalogReady = isModelCatalogReadyForScope({
    loaded: modelsLoaded,
    loadedScope: modelsLoadedScope,
    loadedPolicyKey: modelsLoadedPolicyKey,
    expectedScope: workspaceId ?? null,
    expectedPolicyKey: workspaceModelPolicyKey(workspaceId, workspacePolicy),
  })
  const effectiveFast = Boolean(fast) && fastAvailable
  const selectedModelUnavailable = isSelectedModelUnavailable({
    modelId,
    currentModel,
    modelsLoaded: modelsLoaded && (Boolean(currentModel) || imageModelsLoaded),
    fast,
    fastAvailable,
  })
  // §4.20 image mode: when the selected model draws, the composer shows a style
  // picker and hides chat-only controls (research / knowledge bases).
  const imagePermissionDenied = currentModel?.kind === 'image' && !canDraw
  const isImageMode = currentModel?.kind === 'image' && canDraw
  const hasDraftImage = hasImageAttachment(attachments)
  const imagePromptRequired = isImageMode && hasDraftImage && value.trim().length === 0
  const effectivePlaceholder =
    placeholder ??
    (imagePromptRequired
      ? t('composer.imagePromptRequired')
      : isMobile
        ? t('composer.placeholderMobile')
        : t('composer.placeholder'))
  const [imageStyleId, setImageStyleId] = useState('')
  // Deep Research is both a per-group capability and a per-model exposure flag.
  // Admins bypass the group feature but still respect the current model's flag.
  const groupResearchEnabled = user?.role === 'admin' || Boolean(user?.features?.includes('research'))
  const builtinToolsAvailable = !isImageMode && modelHasBuiltinTools(currentModel)
  const configuredToolsAvailable = Boolean(
    !isImageMode &&
      workspaceCaps.toolCalling &&
      (currentModel?.tools_available ??
        (builtinToolsAvailable || (Array.isArray(currentModel?.official_tools) && currentModel.official_tools.length > 0))),
  )
  const toolModeSelectionAllowed = Boolean(
    currentModel && configuredToolsAvailable && modelAllowsToolModeSelection(currentModel.tool_mode),
  )
  const supportsWebSearch = !isImageMode && modelSupportsBuiltinTool(currentModel, 'aivory_web_search')
  const toolModeCapabilities = useMemo<ToolModeCapabilities>(
    () =>
      resolveModelToolModeCapabilities(currentModel?.tool_mode, {
        available: configuredToolsAvailable,
        forcedDisabled: !workspaceCaps.toolCalling,
      }),
    [configuredToolsAvailable, currentModel?.tool_mode, workspaceCaps.toolCalling],
  )
  const modelResearchEnabled = currentModel?.research_enabled ?? true
  // Deep Research is implemented through the web-search tool. A workspace-wide
  // tool ban therefore removes the mode itself, not just its underlying tool,
  // so the composer can never advertise a mode that the turn cannot execute.
  // It runs its own search pipeline, so the model's default built-in tool
  // selection (supportsWebSearch) deliberately does not gate it.
  const researchToolsAvailable = !isImageMode && modelSupportsResearchTools(currentModel)
  const researchEnabled =
    workspaceCaps.toolCalling && groupResearchEnabled && modelResearchEnabled && researchToolsAvailable
  // §verify: only offer the toggle when an admin has configured an auditor model.
  const verifyAvailable = useModels((s) => s.verifyAvailable)
  const paramControls = currentModel?.param_controls
  // §fast-mode: a fast turn disallows Verify / Deep Research / tool policy / the "+"
  // menu (the picker is a chat model, so isImageMode is already false). When fast
  // is active every other feature is forced off.
  const imageAttachmentCapability = resolveImageAttachmentCapability(currentModel, {
    fast: effectiveFast,
    fastVision,
    visionOutsource: visionAvailable,
  })
  // Uploading an image is independent from native provider vision support. A
  // text-only model must still be able to receive the file as a durable
  // conversation upload so python_execute/MCP tools can inspect or edit it;
  // provider serialization decides whether the image bytes are inlined.
  // A fast turn resolves to the platform-selected model, while modelId stays on
  // the last advanced choice so switching back can restore it. Never surface or
  // submit that advanced model's parameter controls during the fast turn.
  const visibleParamControls = effectiveFast ? undefined : paramControls
  const effectiveMode = !effectiveFast && !isImageMode && researchEnabled ? mode : 'default'
  const effectiveVerify = !effectiveFast && verify && verifyAvailable && !isImageMode
  const availableToolMode = normalizeToolModeForCapabilities(toolMode, toolModeCapabilities)
  // Fast and image turns retain the prior fixed enabled behavior. Deep Research
  // also requires enabled mode and bypasses the automatic task classifier.
  const effectiveToolMode: ToolMode = !workspaceCaps.toolCalling
    ? 'disabled'
    : effectiveFast || isImageMode || effectiveMode === 'deep-research'
      ? 'enabled'
      : availableToolMode
  const searchAvailableForTurn = workspaceCaps.toolCalling &&
    (selectedToolIds === undefined ? supportsWebSearch : selectedToolIds.includes('builtin:aivory_web_search'))
  const effectiveWebSearch = effectiveToolMode === 'disabled' && searchAvailableForTurn && forceWebSearch

  // A conversation override can outlive a model switch. Concrete modes
  // unavailable on the new model fall back to automatic instead of silently
  // arming a different tool family.
  useEffect(() => {
    if (workspacePolicyResolved && currentModel && availableToolMode !== toolMode) {
      setToolMode(toolModeScope, workspaceCaps.toolCalling ? 'auto' : 'disabled')
    }
  }, [
    availableToolMode,
    currentModel,
    setToolMode,
    toolMode,
    toolModeScope,
    workspaceCaps.toolCalling,
    workspacePolicyResolved,
  ])

  useEffect(() => {
    // A workspace tool ban must revoke the persisted search preference as
    // well, otherwise a stale preference could be sent on the next turn.
    if (workspaceToolCallingExplicitlyDisabled && forceWebSearch) {
      setForceWebSearch(toolModeScope, false)
    }
    // Explicit per-model selections are another way older request paths could
    // accidentally re-enable tools. Drop them while the workspace ban is
    // active; the server remains authoritative, but the client should never
    // send a contradictory payload in the first place.
    if (workspaceToolCallingExplicitlyDisabled && modelId && selectedToolIds !== undefined) {
      setSelectedToolIds(modelId, undefined)
    }
    // Deep Research also relies on tool calling. Clear the persisted mode when
    // the workspace revokes tools so re-enabling tools later does not silently
    // resurrect a choice the administrator already invalidated.
    if (workspaceToolCallingExplicitlyDisabled && mode === 'deep-research') {
      setMode('default')
    }
  }, [
    forceWebSearch,
    modelId,
    mode,
    selectedToolIds,
    setForceWebSearch,
    setMode,
    setSelectedToolIds,
    toolModeScope,
    workspaceToolCallingExplicitlyDisabled,
  ])
  const handleParamValuesChange = useCallback(
    (next: Record<string, unknown>) => {
      setCachedParamValues(modelId, next)
    },
    [modelId, setCachedParamValues],
  )

  useEffect(() => {
    if (autoFocus) ref.current?.focus('end')
  }, [autoFocus])

  const appliedFillIdRef = useRef<number | undefined>(undefined)
  const focusAfterFillRef = useRef(false)
  useEffect(() => {
    if (!fillRequest || appliedFillIdRef.current === fillRequest.id) return
    appliedFillIdRef.current = fillRequest.id
    const next = fillRequest.text.slice(0, MAX_LEN)
    if (valueRef.current === next) {
      ref.current?.focus('end')
      return
    }
    // The editor adopts the new value in its own effect during the next
    // commit; focus once that commit lands so the caret ends after the text.
    focusAfterFillRef.current = true
    updateValue(next)
    pulseComposerShell(composerRootRef.current)
  }, [fillRequest, updateValue])
  useEffect(() => {
    if (!focusAfterFillRef.current) return
    focusAfterFillRef.current = false
    ref.current?.focus('end')
  }, [value])

  const openNewFormula = () => {
    formulaSelectionRef.current = ref.current?.captureSelection() ?? null
    setFormulaTarget(null)
    setFormulaOpen(true)
  }

  const openExistingFormula = (target: FormulaTarget) => {
    formulaSelectionRef.current = null
    setFormulaTarget(target)
    setFormulaOpen(true)
  }

  const handleFormulaOpenChange = (open: boolean) => {
    setFormulaOpen(open)
  }

  const uploading = useMemo(() => attachments.some((a) => a.uploading), [attachments])
  // A document attachment must be fully RAG-ready before it can be sent. Failed
  // docs block too; removing the chip is the explicit "send without it" action.
  const documentNotReady = useMemo(
    () => attachments.some((a) => a.documentId && a.ingest !== 'ready'),
    [attachments],
  )
  const hasUnsupportedImageAttachment = useMemo(
    () =>
      imageAttachmentCapability === 'blocked' &&
      attachments.some(
        (attachment) =>
          attachment.kind === 'image' ||
          isImageFileLike({
            name: attachment.name,
            // kind=image is handled by the preceding branch; an extension check
            // catches restored legacy rows whose kind metadata was incomplete.
            type: '',
          }),
      ),
    [attachments, imageAttachmentCapability],
  )
  const unsupportedImageNotifiedRef = useRef(false)
  useEffect(() => {
    if (!hasUnsupportedImageAttachment) {
      unsupportedImageNotifiedRef.current = false
      return
    }
    if (unsupportedImageNotifiedRef.current) return
    unsupportedImageNotifiedRef.current = true
    toast.warning(
      t('composer.imagesWillBeIgnored', {
        defaultValue: "This model can't read images directly. Images won't be sent as visual input, but remain available in the conversation sandbox for tools.",
      }),
    )
  }, [hasUnsupportedImageAttachment, t])
  const voiceActive = recording || streamConnecting || transcribing || voiceStarting
  const draftReady =
    scopeReady &&
    hasSendableMessageContent(value, attachments, isImageMode) &&
    (canUploadFiles || attachments.length === 0) &&
    !voiceActive &&
    !uploading &&
    !folderUpload &&
    !restoringAttachments &&
    !documentNotReady &&
    !imagePermissionDenied &&
    modelCatalogReady &&
    (effectiveFast || Boolean(currentModel)) &&
    !selectedModelUnavailable &&
    !executingCurrentCommand
  const canSubmit = draftReady && !streaming && !queuedTurn
  const canQueue =
    draftReady &&
    Boolean(streaming && conversationId && !queuedTurn) &&
    !(value.trim() === '/compact' && attachments.length === 0)

  function currentTurnOptions() {
    const params = effectiveFast ? {} : filterVisibleParams(visibleParamControls, paramValues)
    return {
      mode: effectiveMode === 'default' ? undefined : effectiveMode,
      params: Object.keys(params).length > 0 ? params : undefined,
      imageStyleId: isImageMode && imageStyleId ? imageStyleId : undefined,
      optimizeImagePrompt: isImageMode ? optimizeImagePrompt : undefined,
      verify: effectiveVerify ? true : undefined,
      toolMode: effectiveToolMode,
      webSearch: effectiveWebSearch ? true : undefined,
      disabledModelSkillIds: [...disabledModelSkillIds],
      selectedUserSkillIds: selectedUserSkillIdsForRequest(
        canUseWorkspaceSkills ? selectedSkills : [],
      ),
      selectedToolIds: workspaceCaps.toolCalling ? selectedToolIds : undefined,
      fast: effectiveFast ? true : undefined,
    }
  }

  function clearCommittedDraft(committed: PendingAttachment[]) {
    updateValue('')
    // Queued attachments are reserved for the future turn just like immediately
    // sent files: a late draft restore must not add them back into the composer.
    committed.forEach((attachment) => {
      committedAttachmentIds.current.add(attachment.id)
      markFileCommitted(attachment.id)
      if (attachment.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(attachment.previewUrl)
    })
    setAttachments([])
    setSelectedSkills([])
  }

  async function handleSubmit() {
    if (submittingRef.current) return
    const text = value.trim()
    if (text === '/compact' && attachments.length === 0) {
      if (!commandsEnabled || !conversationId) {
        toast.info(t('composer.commands.noConversation'))
        return
      }
      updateValue('')
      setCommandQuery(null)
      await runCompactCommand()
      return
    }
    if (voiceActive || uploading || folderUpload || restoringAttachments || documentNotReady || executingCurrentCommand) return
    // A workspace switch clears and reloads the scoped model catalog. Ignore a
    // stale keyboard/click submit until the catalog represents this workspace
    // and policy; loading is not the same as a revoked model and stays silent.
    if (!scopeReady || !modelCatalogReady) return
    if (imagePermissionDenied) {
      toast.error(
        t('messages.error.drawingPermission', {
          defaultValue: 'Your user group no longer has permission to use drawing models or image-generation tools.',
        }),
      )
      return
    }
    if (selectedModelUnavailable) {
      toast.error(
        t('modelPicker.unavailableHint', {
          defaultValue: 'This model is no longer available. Choose another model.',
        }),
      )
      return
    }
    // A selected image model may still be arriving after the chat catalog.
    // Keyboard submission must obey the same readiness gate as the button.
    if (!effectiveFast && !currentModel) return
    if (!canUploadFiles && attachments.length > 0) {
      toast.error(t('composer.permissions.fileUpload', { defaultValue: 'Your user group cannot upload files.' }))
      return
    }
    if (!text && isImageMode && hasImageAttachment(attachments)) {
      toast.warning(t('composer.imagePromptRequired'))
      return
    }
    if (!hasSendableMessageContent(text, attachments, isImageMode)) return
    if (text.length > MAX_LEN) {
      // Overflow fallback (multi-paste / dictation can pass the paste hook):
      // move the whole draft into a .txt attachment; the user adds a short
      // prompt and sends. The draft is only cleared once the upload actually
      // succeeded (quota/allowlist failures must not eat the text), and a ref
      // guard stops a second Enter from converting the same draft twice (§2.7).
      if (canAttachLongText) {
        if (convertingRef.current) return
        convertingRef.current = true
        const original = value
        void attachTextAsFile(text)
          .then((ok) => {
            if (ok && valueRef.current === original) updateValue('')
          })
          .finally(() => {
            convertingRef.current = false
          })
      } else {
        toast.warning(
          t('composer.tooLongTitle'),
          t('composer.tooLongBody', { max: MAX_LEN.toLocaleString() }),
        )
      }
      return
    }
    if (streaming) {
      if (!conversationId || queuedTurn) return
      const options = currentTurnOptions()
      const queued = enqueueTurn({
        conversationId,
        text,
        modelId,
        attachments,
        ...options,
      })
      if (queued) clearCommittedDraft(attachments)
      return
    }
    // A queued turn may be waiting for a stopped branch to finish its bounded
    // path reconciliation. Keep later drafts behind it until onStarted proves
    // the queued follow-up is now the active generation.
    if (queuedTurn) return
    submittingRef.current = true
    try {
      // Uploads happen on attach now (so parsing starts immediately and the send is
      // gated until 'ready'); by here every attachment is already a real backend id.
      // Keep image attachments in the persisted turn even for text-only models.
      // The server strips them only from provider-native input; retaining the
      // file id is what lets sandbox tools access the original bytes and lets a
      // refreshed conversation restore the branch faithfully.
      onSubmit(text, attachments, currentTurnOptions())
      clearCommittedDraft(attachments)
    } finally {
      submittingRef.current = false
    }
  }

  function withdrawQueuedMessage() {
    if (!conversationId) return
    const withdrawn = withdrawTurn(conversationId)
    if (!withdrawn) return

    // Do not destroy a newer draft the user started after queueing. The recalled
    // message returns first, followed by the newer text, so both remain editable.
    const currentText = valueRef.current
    const restoredText = withdrawn.text.trim()
      ? currentText.trim()
        ? `${withdrawn.text}\n\n${currentText}`
        : withdrawn.text
      : currentText
    updateValue(restoredText)

    for (const attachment of withdrawn.attachments) {
      committedAttachmentIds.current.delete(attachment.id)
      unmarkFileCommitted(attachment.id)
    }
    setAttachments((current) => {
      const present = new Set(current.map((attachment) => attachment.id))
      const restored: PendingAttachment[] = withdrawn.attachments
        .filter((attachment) => !present.has(attachment.id))
        .map((attachment) => ({
          ...attachment,
          uploadScopeId: conversationId,
          ingest: attachment.documentId ? 'ready' : undefined,
        }))
      return [...restored, ...current]
    })

    const recalledSkillIds = canUseWorkspaceSkills
      ? new Set(withdrawn.selectedUserSkillIds ?? [])
      : new Set<string>()
    if (withdrawn.disabledModelSkillIds) setDisabledModelSkillIds(skillPreferenceScope, withdrawn.disabledModelSkillIds)
    if (recalledSkillIds.size > 0) {
      setSelectedSkills((current) => {
        const present = new Set(current.map((skill) => skill.id))
        return [
          ...librarySkills.filter((skill) => recalledSkillIds.has(skill.id) && !present.has(skill.id)),
          ...current,
        ]
      })
    }
    requestAnimationFrame(() => ref.current?.focus('end'))
  }

  // Upload one held file into the given conversation scope (rag=1 for doc-like
  // files), returning the chip updated with the server id, or null on failure.
  // A blank scopeId falls back to a scope-less upload (attachment only, no RAG).
  //
  // On success we swap the local blob URL for the persistent backend URL
  // (`/api/files/<id>`) BEFORE revoking the blob — otherwise the user-bubble
  // image preview later renders a dead URL once handleSubmit clears the draft.
  async function uploadAttachment(
    file: File,
    local: PendingAttachment,
    scopeId?: string,
  ): Promise<PendingAttachment | null> {
    if (!canUploadFilesRef.current) {
      removedAttachmentIds.current.delete(local.id)
      if (local.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(local.previewUrl)
      setAttachments((items) => {
        const next = items.filter((item) => item.id !== local.id)
        if (next.length === 0 && items.length > 0) queueMicrotask(() => maybeSignalDrained())
        return next
      })
      return null
    }
    const controller = new AbortController()
    if (removedAttachmentIds.current.delete(local.id)) return null
    activeUploadControllers.current.set(local.id, controller)
    const uploadId = randomUUID()
    if (scopeId) controller.signal.addEventListener('abort', () => {
      void conversationsApi.cancelUpload(scopeId, uploadId).catch(() => toast.error(t('recording.failedAction')))
    }, { once: true })
    try {
      const form = new FormData()
      form.append('file', file)
      // §4.11.2 session-scoped temp docs: ingest doc-like uploads (or anything
      // when a KB is bound) as conversation-scoped RAG so the user can ask over
      // what they just shared, without polluting any project KB.
      // Anything that isn't an image is treated as a readable document so the
      // model can use it (the backend reads unknown types as plain text and
      // routes spreadsheets to the sandbox). Images don't need RAG.
      const isDocLike = local.kind !== 'image'
      if (isDocLike && !scopeId) {
        throw new Error(t('composer.documentScopeRequired', { defaultValue: 'Create a conversation before uploading documents.' }))
      }
      const ragFlag = (kbIds && kbIds.length > 0) || isDocLike
      const query = new URLSearchParams()
      if (scopeId) {
        query.set('conversation_id', scopeId)
        query.set('draft', '1')
        query.set('upload_id', uploadId)
        if (ragFlag) query.set('rag', '1')
      }
      if (modelId) query.set('model_id', modelId)
      // Always send an explicit value so a concurrent mode switch cannot make
      // the upload inherit a different conversation-level Fast setting.
      query.set('fast', effectiveFast ? '1' : '0')
      const url = `/files?${query.toString()}`
      const res = await apiUpload<ApiAttachment & { id: string; url?: string; document_id?: string }>(url, form, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (typeof progress.percent !== 'number') return
          setAttachments((items) =>
            items.map((item) => (item.id === local.id ? { ...item, uploadProgress: progress.percent } : item)),
          )
        },
      })
      if (!canUploadFilesRef.current) {
        removedAttachmentIds.current.delete(local.id)
        setAttachments((items) => items.filter((item) => item.id !== local.id && item.id !== res.id))
        if (scopeId) void conversationsApi.removeFile(scopeId, res.id).catch(() => {})
        return null
      }
      // Persistent URL replaces the blob URL. Fall back to /api/files/<id>
      // when the response omits `url` (older backends).
      const persistentUrl = res.url || `/api/files/${encodeURIComponent(res.id)}`
      // Revoke the blob URL ONLY now that we have a persistent replacement.
      if (local.previewUrl && local.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(local.previewUrl)
      }
      const updated: PendingAttachment = {
        ...local,
        id: res.id,
        uploading: false,
        uploadProgress: 100,
        uploadScopeId: scopeId,
        previewUrl: persistentUrl,
        documentId: res.document_id,
        // A conversation doc was created → it's being parsed/embedded; track it
        // so the send stays blocked until it's searchable.
        ingest: res.document_id ? (res.kind === 'audio' ? 'transcribing' : 'parsing') : undefined,
      }
      if (removedAttachmentIds.current.has(local.id)) {
        removedAttachmentIds.current.delete(local.id)
        setAttachments((items) => items.filter((item) => item.id !== local.id && item.id !== res.id))
        if (scopeId) {
          void conversationsApi.removeFile(scopeId, res.id).catch(() => {})
        }
        return null
      }
      // The conversation id becomes visible before this request finishes. A
      // simultaneous draft-restore query may therefore have already inserted
      // the server row; replace the local chip and collapse that duplicate.
      setAttachments((items) =>
        items
          .filter((item) => item.id !== res.id)
          .map((item) => (item.id === local.id ? updated : item)),
      )
      return updated
    } catch (e) {
      setAttachments((s) => {
        const next = s.filter((a) => a.id !== local.id)
        // Failure auto-removed the last chip → same draft-conversation cleanup
        // as a manual removal (gated on Fix7's confirmed-empty check). Microtask:
        // never call parent handlers from inside a state updater.
        if (next.length === 0 && s.length > 0) {
          queueMicrotask(() => maybeSignalDrained())
        }
        return next
      })
      // The user already removed this chip mid-upload — the failure (often the
      // now-discarded scope) is expected noise, not something to alarm about.
      if (removedAttachmentIds.current.has(local.id)) {
        removedAttachmentIds.current.delete(local.id)
        return null
      }
      if (e instanceof ApiError && e.status === 507) {
        // § user files page: group storage quota exhausted — link to /files.
        toastStorageQuotaFull(navigate)
      } else if (recordingError(t, e)) {
        toast.error(recordingError(t, e)!)
      } else if (!isAbortError(e)) {
        toast.error(t('composer.uploadFailed', { defaultValue: 'Upload failed' }), e instanceof Error ? e.message : undefined)
      }
      return null
    } finally {
      if (activeUploadControllers.current.get(local.id) === controller) {
        activeUploadControllers.current.delete(local.id)
      }
    }
  }

  // The backend is authoritative for unsent attachments. Rehydrate composer
  // drafts after refresh and resume status polling; committed historical files
  // are excluded by the endpoint and remain available in the files drawer only.
  useEffect(() => {
    const previousScope = attachmentScopeRef.current
    attachmentScopeRef.current = conversationId
    if (previousScope && previousScope !== conversationId) {
      committedAttachmentIds.current.clear()
      setAttachments([])
    }
    // New (or absent) scope: the server file set is not yet known, so block the
    // drain signal until listDraftFiles confirms it below.
    draftFilesLoadedRef.current = false
    if (!canUploadFiles) {
      setRestoringAttachments(false)
      return
    }
    if (!conversationId || isOptimisticConversationId(conversationId)) {
      // An optimistic new-chat temp id has no server row yet — the draft-file
      // endpoint would 404 and toast a spurious "restore failed" on every brand
      // new conversation. Skip the restore; it reruns once the real id lands.
      setRestoringAttachments(false)
      return
    }

    let cancelled = false
    setRestoringAttachments(true)
    void conversationsApi
      .listDraftFiles(conversationId)
      .then((files) => {
        if (cancelled) return
        // Server draft set now known for this scope → the drain signal is armed.
        draftFilesLoadedRef.current = true
        const restored = files.map((file) => restoreConversationFile(file, conversationId))
        setAttachments((current) => {
          const present = new Set(current.map((item) => item.id))
          return [
            ...current,
            // Skip anything already present OR already sent — a stale restore
            // fetch must never resurrect a just-committed attachment (checked
            // both per-instance and at module scope so a first send from the home
            // screen doesn't bounce the image into the new thread's composer).
            ...restored.filter(
              (item) =>
                !present.has(item.id) &&
                !committedAttachmentIds.current.has(item.id) &&
                !committedFileIds.has(item.id),
            ),
          ]
        })
      })
      .catch((error) => {
        if (!cancelled) {
          toast.error(
            t('composer.restoreAttachmentsFailed', { defaultValue: 'Could not restore pending attachments' }),
            error instanceof Error ? error.message : undefined,
          )
        }
      })
      .finally(() => {
        if (!cancelled) setRestoringAttachments(false)
      })
    return () => {
      cancelled = true
    }
  }, [canUploadFiles, conversationId, t])

  async function cancelRecognition(id: string) {
    if (ingestRetries.current.has(id)) return
    ingestRetries.current.add(id)
    try {
      await conversationsApi.cancelRecording(id)
      recordingChanged(id, 'failed', 'recording_cancelled')
    } catch {
      toast.error(t('recording.failedAction'))
    } finally {
      ingestRetries.current.delete(id)
    }
  }

  async function retryAttachmentIngest(a: AttachmentChipAttachment) {
    if (!a.uploadScopeId || !a.documentId || ingestRetries.current.has(a.id)) return
    ingestRetries.current.add(a.id)
    setAttachments((s) => s.map((x) => (x.id === a.id
      ? { ...x, ingest: isRecordingFile(a.name) ? 'transcribing' : 'parsing', ingestErrorCode: undefined, ingestRetrying: true } : x)))
    try {
      await conversationsApi.retryDoc(a.uploadScopeId, a.documentId)
      if (!attachmentsRef.current.some((x) => x.id === a.id)) return
      setAttachments((s) => s.map((x) => (x.id === a.id ? { ...x, ingestRetrying: false } : x)))
    } catch (e) {
      if (!attachmentsRef.current.some((x) => x.id === a.id)) return
      setAttachments((s) => s.map((x) => (x.id === a.id ? { ...x, ingest: 'failed', ingestErrorCode: a.ingestErrorCode, ingestRetrying: false } : x)))
      toast.error(
        t('composer.ingestRetryFailed', { defaultValue: 'Retry failed' }),
        recordingError(t, e) ?? (e instanceof Error ? e.message : undefined),
      )
    } finally {
      ingestRetries.current.delete(a.id)
    }
  }

  // Returns how many files actually uploaded, so callers that transform user
  // input into an attachment (attachTextAsFile) can tell success from failure.
  //
  // `inflight` caps how many individual attachments upload at once.
  async function handleAttach(files: FileList | null, inflight = Number.POSITIVE_INFINITY): Promise<number> {
    if (!files || !files.length) return 0
    if (Array.from(files).some((file) => file.webkitRelativePath)) {
      toast.error(t('composer.folderDropUsePicker', { defaultValue: 'Use Upload folder to send a directory to the sandbox.' }))
      return 0
    }
    if (!canUploadFiles) {
      toast.error(t('composer.permissions.fileUpload', { defaultValue: 'Your user group cannot upload files.' }))
      return 0
    }
    // Do not reject images here. They are uploaded as conversation files even
    // when the active model lacks vision, then omitted from the provider input
    // while remaining available to sandbox/tool calls.
    const all = Array.from(files)
    if (!all.length) return 0
    // A local preview is the acknowledgement for paste / picker / drop. Add it
    // before any network work so a cold upload-policy request cannot leave the
    // composer looking unchanged and tempt the user to attach the same file
    // repeatedly. Oversize candidates are removed again after policy validation.
    const candidates = all.map((file) => ({
      file,
      attachment: {
        id: uid('att'),
        name: file.name,
        size: file.size,
        kind: classifyAttachmentKind(file.name, file.type),
        previewUrl: isImageFileLike(file) ? URL.createObjectURL(file) : undefined,
        uploading: true,
        uploadProgress: 0,
      } satisfies PendingAttachment,
    }))
    setAttachments((current) => [...current, ...candidates.map(({ attachment }) => attachment)])

    // §4.6 prepare images before upload. Compatible formats through 3 MiB stay
    // byte-for-byte intact; phone formats such as HEIC/HEIF are converted even
    // when smaller because vision providers cannot reliably decode them. Larger
    // images are compressed under both the provider target and any stricter
    // admin cap. Process sequentially so several photos cannot keep multiple
    // decoded bitmaps/canvases resident at once.
    // Non-image documents retain their existing hard pre-check.
    const limits = await getUploadLimits()
    if (!canUploadFilesRef.current) {
      const candidateIDs = new Set(candidates.map(({ attachment }) => attachment.id))
      for (const { attachment } of candidates) {
        removedAttachmentIds.current.delete(attachment.id)
        if (attachment.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(attachment.previewUrl)
      }
      setAttachments((current) => current.filter((attachment) => !candidateIDs.has(attachment.id)))
      return 0
    }
    const { passthroughBytes: imagePassthroughBytes, targetBytes: imageTargetBytes } = imageUploadSizing(limits)
    const preparedCandidates: typeof candidates = []
    for (const candidate of candidates) {
      const preparedFile = isImageFileLike(candidate.file)
        ? await prepareImageForUpload(candidate.file, {
            // Compatible formats pass through byte-for-byte through 3 MiB. A
            // deliberately stricter admin cap still remains authoritative.
            passthroughBytes: imagePassthroughBytes,
            targetBytes: imageTargetBytes,
          })
        : candidate.file
      let preparedAttachment = candidate.attachment
      if (preparedFile !== candidate.file) {
        if (candidate.attachment.previewUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(candidate.attachment.previewUrl)
        }
        preparedAttachment = {
          ...candidate.attachment,
          name: preparedFile.name,
          size: preparedFile.size,
          kind: classifyAttachmentKind(preparedFile.name, preparedFile.type),
          previewUrl: URL.createObjectURL(preparedFile),
        }
        setAttachments((current) =>
          current.map((attachment) =>
            attachment.id === candidate.attachment.id
              ? preparedAttachment
              : attachment,
          ),
        )
      }
      preparedCandidates.push({ file: preparedFile, attachment: preparedAttachment })
    }

    const fileLimit = limits.max_file_bytes
    const overFile = preparedCandidates.filter(
      ({ file }) => fileLimit !== undefined && !isImageFileLike(file) && file.size > fileLimit,
    )
    if (fileLimit !== undefined && overFile.length) {
      toast.error(
        t('composer.fileTooLarge', {
          defaultValue: 'Files must be under {{mb}} MB',
          mb: Math.floor(fileLimit / (1024 * 1024)),
        }),
        overFile.map(({ file }) => file.name).join(', '),
      )
    }

    const rejectedIds = new Set(overFile.map(({ attachment }) => attachment.id))
    for (const { file, attachment } of preparedCandidates) {
      if (!isRecordingFile(file.name) || rejectedIds.has(attachment.id) || removedAttachmentIds.current.has(attachment.id)) continue
      if (limits.recording_enabled === false) {
        toast.error(t('recording.unavailable'), file.name)
      } else if (limits.max_recording_bytes && file.size > limits.max_recording_bytes) {
        toast.error(t('composer.fileTooLarge', { mb: Math.floor(limits.max_recording_bytes / 1048576) }), file.name)
      } else if (limits.max_recording_minutes && await recordingDuration(file) > limits.max_recording_minutes * 60 + 1) {
        toast.error(t('recording.tooLong', { minutes: limits.max_recording_minutes }), file.name)
      } else continue
      rejectedIds.add(attachment.id)
    }
    if (rejectedIds.size > 0) {
      candidates.forEach(({ attachment }) => {
        if (rejectedIds.has(attachment.id) && attachment.previewUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(attachment.previewUrl)
        }
      })
      setAttachments((current) => {
        const next = current.filter((attachment) => !rejectedIds.has(attachment.id))
        if (next.length === 0 && current.length > 0) queueMicrotask(() => maybeSignalDrained())
        return next
      })
    }

    // Removal can happen while upload-policy validation is in flight. Do not
    // resurrect or upload a candidate the user has already dismissed.
    const accepted = preparedCandidates.filter(({ attachment }) => {
      if (rejectedIds.has(attachment.id)) {
        removedAttachmentIds.current.delete(attachment.id)
        return false
      }
      if (!removedAttachmentIds.current.has(attachment.id)) return true
      removedAttachmentIds.current.delete(attachment.id)
      return false
    })
    if (!accepted.length) return 0
    toast.success(
      t(accepted.length === 1 ? 'composer.attachedSingle' : 'composer.attachedMultiple', { count: accepted.length }),
    )
    // Upload immediately so parsing/ingestion starts the moment the file is
    // attached (the user sees progress and can't send until it's ready). On the
    // home screen ensureConversationId lazily creates the scope WITHOUT navigating
    // away. A failed reservation must stop every upload, including images.
    let scopeId = conversationId
    if (!scopeId && ensureConversationId) {
      try {
        scopeId = await ensureConversationId()
        if (!scopeId) throw new Error(t('composer.documentScopeRequired'))
      } catch (error) {
        const rejected = new Set(accepted.map(({ attachment }) => attachment.id))
        for (const { attachment } of accepted) {
          removedAttachmentIds.current.delete(attachment.id)
          if (attachment.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(attachment.previewUrl)
        }
        setAttachments((current) => current.filter((attachment) => !rejected.has(attachment.id)))
        toast.error(t('composer.uploadFailed'), conversationDraftErrorMessage(error))
        return 0
      }
    }
    const results: Array<PendingAttachment | null> = []
    if (!Number.isFinite(inflight) || inflight <= 0) {
      results.push(
        ...(await Promise.all(
          accepted.map(({ file, attachment }) =>
            uploadAttachment(file, attachment, scopeId),
          ),
        )),
      )
    } else {
      const queue = [...accepted]
      const workers = Array.from({ length: Math.min(inflight, queue.length) }, async () => {
        for (;;) {
          const next = queue.shift()
          if (!next) return
          results.push(await uploadAttachment(next.file, next.attachment, scopeId))
        }
      })
      await Promise.all(workers)
    }
    return results.filter(Boolean).length
  }
  // Keep the window-level drag listeners calling the current closure (it reads
  // conversationId / kbIds / ensureConversationId), without re-subscribing them.
  handleAttachRef.current = handleAttach

  /**
   * Open the folder picker and upload whatever it returns.
   *
   * Prefers the File System Access API: it yields real directory handles, so
   * every file's relative path is correct by construction. `<input
   * webkitdirectory>` is the fallback, and it is the only option on hosts that
   * do not implement the modern picker.
   */
  async function pickAndAttachFolder(): Promise<void> {
    if (!canUploadFolder || folderUpload) return
    if (folderPickPending.current) return
    folderPickPending.current = true
    try {
      const picked = await pickFolderWithFileSystemApi()
      if (picked === null) {
        // No File System Access API: the hidden `webkitdirectory` input is the
        // only remaining way to choose a directory.
        folderFileRef.current?.click()
        return
      }
      if (picked.truncated || picked.failed.length) {
        toast.error(
          t('composer.folderWalkIncomplete', {
            defaultValue: 'Only part of “{{folder}}” could be read',
            folder: picked.name,
          }),
          [
            picked.truncated
              ? t('composer.folderWalkTruncated', { defaultValue: 'Stopped at the depth or file-count limit.' })
              : '',
            picked.failed.length
              ? t('composer.folderWalkFailed', {
                  defaultValue: '{{count}} file(s) could not be read.',
                  count: picked.failed.length,
                })
              : '',
          ]
            .filter(Boolean)
            .join(' '),
        )
        return
      }
      await handleFolderAttach(picked.files, picked.name)
    } catch (error) {
      // A dismissed picker is not a failure — the user simply changed their mind.
      if (!isPickerCancellation(error)) {
        toast.error(
          t('composer.folderPickFailed', { defaultValue: "Couldn't read that folder" }),
          error instanceof Error ? error.message : undefined,
        )
      }
    } finally {
      folderPickPending.current = false
    }
  }

  /** Upload original folder bytes to the conversation sandbox in one request. */
  async function handleFolderAttach(
    picked: FileList | readonly PickedFolderFile[] | null,
    knownFolder = '',
  ): Promise<number> {
    if (!picked) return 0
    if (!canUploadFolder || folderUpload) {
      toast.error(t('composer.folderSandboxUnavailable', { defaultValue: 'Configure and enable the sandbox to upload folders.' }))
      return 0
    }
    const entries: PickedFolderFile[] = Array.isArray(picked)
      ? [...(picked as readonly PickedFolderFile[])]
      : Array.from(picked as FileList).map((file) => ({
          file,
          path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
        }))
    const selection = prepareSandboxFolderUpload(entries, knownFolder)
    if (!selection.ok && selection.reason === 'empty') {
      toast.error(t('composer.folderNothingToUpload', { defaultValue: 'This folder is empty', folder: knownFolder }))
      return 0
    }
    if (!selection.ok && selection.reason === 'paths') {
      toast.error(
        t('composer.folderPathsUnavailable', {
          defaultValue: "Couldn't read the folder's file paths",
          folder: knownFolder || undefined,
        }),
        t('composer.folderPathsUnavailableHint', {
          defaultValue: 'Choose the folder in a supported browser, or attach files individually.',
        }),
      )
      return 0
    }
    if (!selection.ok) {
      toast.error(
        t('composer.folderLimitExceeded', { defaultValue: 'Folder exceeds the upload limits' }),
      )
      return 0
    }
    const { folder: folderName, paths, files } = selection
    let scopeId = conversationId
    if (!scopeId && ensureConversationId) {
      try {
        scopeId = await ensureConversationId()
      } catch (error) {
        toast.error(t('composer.folderSandboxUploadFailed'), conversationDraftErrorMessage(error))
        return 0
      }
    }
    if (!scopeId) {
      toast.error(t('composer.documentScopeRequired'))
      return 0
    }
    const form = new FormData()
    form.append('folder_name', folderName)
    form.append('paths', JSON.stringify(paths))
    files.forEach((file) => form.append('file', file))
    setFolderUpload({ name: folderName, progress: 0 })
    try {
      await conversationsApi.uploadSandboxFolder(scopeId, form, (progress) => {
        setFolderUpload({ name: folderName, progress: progress.percent ?? 0 })
      })
      toast.success(t('composer.folderSandboxUploaded', {
        defaultValue: '{{folder}} is ready in the sandbox', folder: folderName,
      }))
      useSandboxFiles.getState().openDrawer(scopeId)
      return entries.length
    } catch (error) {
      toast.error(
        t('composer.folderSandboxUploadFailed', { defaultValue: 'Folder upload failed' }),
        error instanceof Error ? error.message : undefined,
      )
      return 0
    } finally {
      setFolderUpload(null)
    }
  }

  // Codex-style long-text overflow (§4.11-B3): text past MAX_LEN becomes a .txt
  // attachment instead of being blocked. The backend line-gates it — small
  // files are injected in full, huge ones are embedded and retrieved — so the
  // model still sees the content either way. Document uploads need a
  // conversation scope, so this is only offered where one exists or can be
  // lazily created (all current composer mounts qualify).
  const canAttachLongText = canUploadFiles && Boolean(conversationId || ensureConversationId)
  async function attachTextAsFile(text: string): Promise<boolean> {
    const d = new Date()
    const pad = (n: number, w = 2) => String(n).padStart(w, '0')
    // Millisecond suffix so two conversions in the same second don't share a name.
    const name = `pasted-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}${pad(d.getMilliseconds(), 3)}.txt`
    // Phrased as in-progress, not success — the upload can still fail (quota,
    // allowlist), in which case the error toast + draft restore tell the truth.
    toast.info(
      t('composer.longTextAttachedTitle', { defaultValue: 'Attaching long text as a file' }),
      t('composer.longTextAttachedBody', {
        defaultValue: 'Text over {{max}} characters is being uploaded as {{name}}.',
        max: MAX_LEN.toLocaleString(),
        name,
      }),
    )
    const dt = new DataTransfer()
    dt.items.add(new File([text], name, { type: 'text/plain' }))
    return (await handleAttach(dt.files)) > 0
  }

  function removeAttachment(id: string) {
    const target = attachments.find((a) => a.id === id)
    if (target?.uploading) {
      removedAttachmentIds.current.add(id)
      activeUploadControllers.current.get(id)?.abort()
    }
    setAttachments((s) => {
      if (target?.previewUrl && target.previewUrl.startsWith('blob:')) URL.revokeObjectURL(target.previewUrl)
      return s.filter((a) => a.id !== id)
    })
    if (target?.uploadScopeId && !target.uploading) {
      void conversationsApi.removeFile(target.uploadScopeId, target.id).catch(() => {
        // Removal is best-effort from the composer. The conversation-files drawer
        // still exposes retryable deletion for already-sent attachments.
      })
    }
    // Removed the last chip → let the page discard a draft conversation that
    // existed only to scope these uploads (the "Untitled ghost" fix), but only
    // once the server's draft file set is confirmed empty (Fix7 gate).
    if (!attachments.some((a) => a.id !== id)) {
      maybeSignalDrained()
    }
  }

  // Turn-feature list (composer "+" menu). Fast/image turns retain their existing
  // fixed behavior and hide it. Deep Research forces enabled; selecting it from
  // any other policy updates both values atomically in the preference store.
  const researchActive = effectiveMode === 'deep-research'
  const featureItems: FeatureItem[] = []
  const showTurnFeatures = !isImageMode && !effectiveFast
  // A workspace-wide tool ban still leaves a useful, explicit one-option mode
  // control: users can see that the effective mode is Off, while the tool
  // picker itself is disabled below. This also reconciles stale per-chat
  // preferences instead of making the UI appear to silently ignore them.
  const showToolUseSelector = showTurnFeatures && (toolModeSelectionAllowed || !workspaceCaps.toolCalling)
  if (showTurnFeatures) {
    if (researchEnabled) {
      featureItems.push({
        key: 'deep-research',
        icon: <Telescope size={16} aria-hidden />,
        label: t('composer.research'),
        active: researchActive,
        toggle: () => setMode(researchActive ? 'default' : 'deep-research'),
      })
    }
    if (verifyAvailable) {
      featureItems.push({
        key: 'verify',
        icon: <ShieldCheck size={16} aria-hidden />,
        label: t('composer.verify', { defaultValue: 'Verify' }),
        active: verify,
        toggle: () => setVerify(!verify),
      })
    }
  }

  const toolModeLabel = t('composer.features.toolMode', { defaultValue: 'Tool use' })
  const toolsLabel = t('composer.features.tools', { defaultValue: 'Tools' })
  const hasCustomToolSelection = selectedToolIds !== undefined
  const toolSelectionSummary = hasCustomToolSelection
    ? t('composer.toolSelection.summaryCount', {
        count: selectedToolIds.length,
        defaultValue: '{{count}} selected',
      })
    : t('composer.toolSelection.summaryDefault', { defaultValue: 'Model default' })
  const toolModeItems: ToolModeAction[] = visibleToolModes(toolModeCapabilities).map((itemMode) => {
    const modeKey =
      itemMode === 'auto'
        ? 'Auto'
        : itemMode === 'enabled'
          ? 'Enabled'
          : 'Disabled'
    const icon =
      itemMode === 'auto' ? (
        <Sparkles size={15} aria-hidden />
      ) : itemMode === 'enabled' ? (
        <Wrench size={15} aria-hidden />
      ) : (
        <Ban size={15} aria-hidden />
      )
    return {
      mode: itemMode,
      icon,
      label: t(`composer.features.toolMode${modeKey}`, {
        defaultValue: itemMode === 'auto' ? 'Automatic' : itemMode === 'enabled' ? 'On' : 'Off',
      }),
      selected: availableToolMode === itemMode,
      onSelect: () => {
        if (workspaceId && !workspacePolicyResolved) return
        setToolMode(toolModeScope, workspaceCaps.toolCalling ? itemMode : 'disabled')
      },
    }
  })
  const toolModeSummary =
    toolModeItems.find((item) => item.mode === availableToolMode)?.label ??
    t('composer.features.toolModeAuto', { defaultValue: 'Automatic' })
  const toolUseConfigured = hasCustomToolSelection || (!researchActive && hasToolModeOverride)

  const webSearchItem: FeatureItem | undefined =
    showToolUseSelector && searchAvailableForTurn && availableToolMode === 'disabled'
      ? {
          key: 'web-search',
          icon: <Globe size={16} aria-hidden />,
          label: t('composer.features.webSearch', { defaultValue: 'Search before answering' }),
          active: forceWebSearch,
          enter: true,
          toggle: () => {
            if (workspaceId && !workspacePolicyResolved) return
            if (!workspaceCaps.toolCalling) {
              setForceWebSearch(toolModeScope, false)
              return
            }
            setForceWebSearch(toolModeScope, !forceWebSearch)
          },
        }
      : undefined

  // Tool policy and tool selection are one composer concept. Keep a single
  // removable chip even when an older persisted policy is still non-default.
  const toolUseOverride: FeatureItem | undefined =
    showToolUseSelector &&
    (hasCustomToolSelection || (hasToolModeOverride && !researchActive))
      ? {
          key: 'tool-use',
          icon: <Wrench size={16} aria-hidden />,
          label: toolModeLabel,
          chipText: hasCustomToolSelection ? String(selectedToolIds.length) : undefined,
          active: true,
          clearLabel: t('composer.toolSelection.resetToolUse', { defaultValue: 'Reset tool use' }),
          toggle: () => {
            if ((workspaceId && !workspacePolicyResolved) || !workspaceCaps.toolCalling) return
            if (!researchActive) clearToolMode(toolModeScope)
            if (hasCustomToolSelection) handleSelectedToolIdsChange(undefined)
          },
        }
      : undefined

  const canManageSkills = canUseWorkspaceSkills && !isImageMode
  const boundSkills = effectiveFast ? [] : currentModel?.bound_skills ?? []
  const defaultSkillsEnabled = workspaceCaps.toolCalling && effectiveToolMode !== 'disabled' && currentModel?.tool_mode !== 'none' &&
    (selectedToolIds !== undefined ? selectedToolIds.includes('builtin:use_skill') : currentModel?.skills_default_enabled !== false)
  const activeSkillCount = selectedSkills.length + boundSkills.filter(skill =>
    defaultSkillsEnabled && !disabledModelSkillIds.includes(skill.id) && !selectedSkills.some(item => item.source_skill_id === skill.id),
  ).length

  function addManualSkill(skill: ApiUserSkill) {
    if (!canUseWorkspaceSkills) return
    setSelectedSkills(current => addSelectedUserSkill(current, skill))
    // An explicit selection overrides an excluded default for this turn only.
    // Keep the saved exclusion so sending does not reactivate it next turn.
  }

  function removeManualSkill(skill: ApiUserSkill) {
    setSelectedSkills(current => current.filter(item => item.id !== skill.id))
    // Removing a manual override must not silently reactivate the same default.
    if (skill.source_skill_id && boundSkills.some(item => item.id === skill.source_skill_id)) {
      setDisabledModelSkillIds(skillPreferenceScope, [...new Set([...disabledModelSkillIds, skill.source_skill_id])])
    }
  }

  const featureList = (onAfter?: () => void) => toolUsePanel === 'skills' ? (
    <div data-composer-menu="skills" onKeyDown={event => {
      if (event.key === 'ArrowLeft' && !(event.target instanceof HTMLInputElement)) {
        event.preventDefault()
        setToolUsePanel('root')
      }
    }}>
      <div className="mb-1 flex min-h-9 items-center gap-2 px-1">
        <button ref={skillMenuBackRef} type="button" onClick={() => setToolUsePanel('root')} aria-label={t('actions.back', { ns: 'common' })} className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--color-fg-muted)] interactive hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"><ArrowLeft size={14} aria-hidden /></button>
        <span className="text-[13px] font-medium">{t('composer.skills.title')}</span>
      </div>
      <ComposerSkillMenu defaults={boundSkills} available={librarySkills} selected={selectedSkills} disabledIds={disabledModelSkillIds} defaultsEnabled={defaultSkillsEnabled} loading={libraryLoading} failed={libraryLoadFailed} onRetry={() => void loadLibrary()} onToggleDefault={skill => {
        const manual = selectedSkills.filter(item => item.source_skill_id === skill.id)
        if (!defaultSkillsEnabled && manual.length === 0) {
          const candidate = librarySkills.find(item => item.source_skill_id === skill.id)
          if (candidate) addManualSkill(candidate)
          return
        }
        const active = manual.length > 0 || !disabledModelSkillIds.includes(skill.id)
        setSelectedSkills(current => current.filter(item => item.source_skill_id !== skill.id))
        setDisabledModelSkillIds(skillPreferenceScope, active ? [...disabledModelSkillIds.filter(id => id !== skill.id), skill.id] : disabledModelSkillIds.filter(id => id !== skill.id))
      }} onToggleManual={skill => {
        if (selectedSkills.some(item => item.id === skill.id)) removeManualSkill(skill)
        else addManualSkill(skill)
      }} />
    </div>
  ) : toolUsePanel === 'knowledge-bases' ? (
    <div data-composer-menu="knowledge-bases" onKeyDown={(event) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        setToolUsePanel('root')
      }
    }}>
      <div className="mb-1 flex min-h-9 items-center gap-2 px-1">
        <button ref={kbMenuBackRef} type="button" onClick={() => setToolUsePanel('root')} aria-label={t('actions.back', { ns: 'common' })} className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--color-fg-muted)] interactive hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
          <ArrowLeft size={14} aria-hidden />
        </button>
        <span className="text-[13px] font-medium">{t('composer.knowledgeBases')}</span>
      </div>
      {kbChecklist}
    </div>
  ) : (
    <div className="flex flex-col gap-0.5">
      {showToolUseSelector ? (
        <ToolUseSelector
          rootLabel={toolsLabel}
          label={toolModeLabel}
          modeSummary={toolModeSummary}
          active={toolUseConfigured}
          menuOpen={isMobile ? moreOpen : featuresOpen}
          rootItems={featureItems}
          modeItems={toolModeItems}
          secondaryItems={webSearchItem ? [webSearchItem] : undefined}
          toolSelection={{
            label: t('composer.toolSelection.entry', { defaultValue: 'Choose tools' }),
            summary: toolSelectionSummary,
            count: hasCustomToolSelection ? selectedToolIds.length : undefined,
            custom: hasCustomToolSelection,
            disabled: !workspaceCaps.toolCalling,
            onOpen: () => {
              if (!workspaceCaps.toolCalling) return
              setMoreOpen(false)
              setFeaturesOpen(false)
              setToolUsePanel('root')
              setToolSelectionOpen(true)
            },
          }}
          panel={toolUsePanel === 'tools' ? 'tools' : 'root'}
          onPanelChange={setToolUsePanel}
          onAfter={onAfter}
        />
      ) : (
        featureItems.map((item) => <FeatureRow key={item.key} item={item} onAfter={onAfter} />)
      )}
      {toolUsePanel === 'root' && canManageSkills ? (
        <button ref={skillMenuEntryRef} type="button" aria-label={t('composer.skills.title')} onClick={() => setToolUsePanel('skills')} className="flex min-h-9 w-full min-w-0 items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] font-medium text-[var(--color-fg)] interactive hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
          <SkillIcon name="Sparkles" size={16} className="shrink-0 text-[var(--color-fg-muted)]" aria-hidden />
          <span className="min-w-0 flex-1">{t('composer.skills.title')}</span>
          {activeSkillCount > 0 ? <span className="text-xs tabular-nums text-[var(--color-tool-selection-text)]">{activeSkillCount}</span> : null}
          <ChevronRight size={14} className="shrink-0 text-[var(--color-fg-subtle)]" aria-hidden />
        </button>
      ) : null}
      {toolUsePanel === 'root' && canUploadFolder ? (
        <button type="button" disabled={Boolean(folderUpload)} onClick={() => {
          setMoreOpen(false)
          setFeaturesOpen(false)
          void pickAndAttachFolder()
        }} className="flex min-h-9 w-full min-w-0 items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] font-medium text-[var(--color-fg)] interactive hover:bg-[var(--color-bg-muted)] disabled:cursor-wait disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
          <FolderUp size={16} className="shrink-0 text-[var(--color-fg-muted)]" aria-hidden />
          {t('composer.attachFolder', { defaultValue: 'Upload folder' })}
        </button>
      ) : null}
      {toolUsePanel === 'root' && canSelectKnowledgeBases ? (
        <button ref={kbMenuEntryRef} type="button" aria-label={t('composer.knowledgeBases')} onClick={() => {
          setToolUsePanel('knowledge-bases')
          void loadKBList()
        }} className="flex min-h-9 w-full min-w-0 items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] font-medium text-[var(--color-fg)] interactive hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
          <BookOpen size={16} className="shrink-0 text-[var(--color-fg-muted)]" aria-hidden />
          <span className="min-w-0 flex-1">{t('composer.knowledgeBases')}</span>
          {selectedKnowledgeBaseIds.length > 0 && <span className="text-xs tabular-nums text-[var(--color-tool-selection-text)]">{selectedKnowledgeBaseIds.length}</span>}
          <ChevronRight size={14} className="shrink-0 text-[var(--color-fg-subtle)]" aria-hidden />
        </button>
      ) : null}
    </div>
  )

  // Active-feature chips shown right before the model picker: icon + name + an
  // × to turn the feature off. Unavailable overrides never enter this list.
  const activeChips = [
    ...featureItems.filter((it) => it.active),
    ...(webSearchItem?.active ? [webSearchItem] : []),
    ...(toolUseOverride ? [toolUseOverride] : []),
  ]
  const anyFeatureActive = activeChips.length > 0
  const canSelectKnowledgeBases = canUseKnowledgeBases && Boolean(onKBChange) && !isImageMode
  useEffect(() => {
    setToolUsePanel((panel) =>
      (panel === 'skills' && !canManageSkills) || (panel === 'knowledge-bases' && !canSelectKnowledgeBases) || (panel === 'tools' && !showToolUseSelector)
        ? 'root'
        : panel,
    )
  }, [canManageSkills, canSelectKnowledgeBases, showToolUseSelector])
  const featureMenuAvailable = showToolUseSelector || featureItems.length > 0 || canUploadFolder || canSelectKnowledgeBases || canManageSkills
  const hasActiveParamControl = useMemo(
    () =>
      parseControls(visibleParamControls).some((control) => {
        if (
          control.show_if &&
          Object.entries(control.show_if).some(([key, expected]) => paramValues[key] !== expected)
        ) {
          return false
        }
        if (control.type === 'toggle') {
          return Boolean(paramValues[control.key] ?? control.default ?? false)
        }
        const current = String(
          paramValues[control.key] ?? control.default ?? '',
        )
        return control.default !== undefined ? current !== String(control.default) : Boolean(current)
      }),
    [paramValues, visibleParamControls],
  )

  // Keep the "+" affordance visibly active when a persistent choice is set.
  // Hidden KB/tool policies must not leak into image or fast turns.
  const knowledgeBaseSelection = useMemo(
    () =>
      knowledgeBaseSelectionContext(
        canUseKnowledgeBases ? kbList : [],
        canUseKnowledgeBases ? kbIds ?? [] : [],
        canUseKnowledgeBases ? projectKBId : undefined,
      ),
    [canUseKnowledgeBases, kbIds, kbList, projectKBId],
  )
  const {
    options: selectableKnowledgeBases,
    selectedIds: selectedKnowledgeBaseIds,
  } = knowledgeBaseSelection
  const selectedKnowledgeBaseRows = useMemo(
    () =>
      selectedKnowledgeBaseIds
        .map((id) => kbList.find((knowledgeBase) => knowledgeBase.id === id))
        .filter((knowledgeBase): knowledgeBase is ApiKnowledgeBase => Boolean(knowledgeBase)),
    [kbList, selectedKnowledgeBaseIds],
  )
  const hasActiveTool =
    anyFeatureActive || selectedSkills.length > 0 || disabledModelSkillIds.length > 0 ||
    hasActiveParamControl ||
    (canUseKnowledgeBases && !isImageMode && Boolean(onKBChange) && selectedKnowledgeBaseIds.length > 0)

  const openKnowledgeBaseManager = () => {
    setMoreOpen(false)
    setFeaturesOpen(false)
    setToolUsePanel('root')
    navigate('/kb')
  }

  // KB checklist — the same "+" submenu on desktop and mobile.
  // Retrieval compatibility is authoritative server behavior. The user-facing
  // selector only handles library identity and selection.
  const kbChecklist =
    kbLoading || !kbLoaded ? (
      <div
        role="status"
        aria-live="polite"
        className="flex min-h-16 items-center gap-2 px-2 py-3 text-sm text-[var(--color-fg-muted)]"
      >
        <Loader2 size={15} aria-hidden className="shrink-0 animate-spin" />
        <span>{t('composer.knowledgeBasesLoading')}</span>
      </div>
    ) : kbLoadFailed ? (
      <div role="alert" className="px-2 py-2">
        <div className="flex items-start gap-2 text-sm leading-snug text-[var(--color-danger)]">
          <AlertTriangle size={15} aria-hidden className="mt-0.5 shrink-0" />
          <span>{t('composer.knowledgeBasesLoadFailed')}</span>
        </div>
        <button
          type="button"
          onClick={() => void loadKBList()}
          className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-[8px] px-2 text-xs font-medium text-[var(--color-fg-muted)] interactive hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
        >
          <RefreshCw size={13} aria-hidden />
          {t('composer.retryKnowledgeBases')}
        </button>
      </div>
    ) : selectableKnowledgeBases.length === 0 ? (
      <div className="px-2 py-2">
        <p className="text-sm text-[var(--color-fg-muted)]">{t('composer.noKnowledgeBases')}</p>
        <button
          type="button"
          onClick={openKnowledgeBaseManager}
          className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-[8px] px-2 text-xs font-medium text-[var(--color-accent)] interactive hover:bg-[var(--color-accent-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
        >
          <Plus size={13} aria-hidden />
          {t('composer.manageKnowledgeBases')}
        </button>
      </div>
    ) : (
      <div className="max-h-64 overflow-y-auto overscroll-contain scrollbar-thin">
        {selectableKnowledgeBases.map((kb) => {
          const checked = selectedKnowledgeBaseIds.includes(kb.id)
          return (
            <button
              key={kb.id}
              type="button"
              role="checkbox"
              aria-checked={checked}
              aria-label={kb.name}
              onClick={() =>
                onKBChange?.(
                  checked
                    ? selectedKnowledgeBaseIds.filter((id) => id !== kb.id)
                    : [...selectedKnowledgeBaseIds, kb.id],
                )
              }
              className={cn(
                'flex w-full items-start gap-2 rounded-[8px] px-2 py-1.5 text-left text-sm interactive',
                'text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
              )}
            >
              <span
                className={cn(
                  'mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded border',
                  checked
                    ? 'border-[var(--color-tool-selection)] bg-[var(--color-tool-selection)] text-[var(--color-tool-selection-fg)]'
                    : 'border-[var(--color-border-strong)]',
                )}
              >
                {checked ? <Check size={11} aria-hidden /> : null}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{kb.name}</span>
              </span>
            </button>
          )
        })}
      </div>
    )

  const commandKey = commandQuery
    ? `${commandQuery.trigger}:${commandQuery.from}:${commandQuery.to}:${commandQuery.query}`
    : ''
  const commandOpen = Boolean(
    commandQuery &&
      commandKey !== dismissedCommandKey &&
      (commandQuery.trigger === '/' || (!isImageMode && Boolean(onKBChange))),
  )
  const commandItems = useMemo<ComposerCommandItem[]>(() => {
    if (!commandQuery) return []
    const query = commandQuery.query.trim().toLocaleLowerCase()
    const matches = (name: string, description: string) =>
      !query || name.toLocaleLowerCase().includes(query) || description.toLocaleLowerCase().includes(query)
    if (commandQuery.trigger === '@') {
      return selectableKnowledgeBases
        .filter((knowledgeBase) => !selectedKnowledgeBaseIds.includes(knowledgeBase.id))
        .filter((knowledgeBase) => matches(knowledgeBase.name, knowledgeBase.description))
        .map((knowledgeBase) => ({
            kind: 'knowledge-base' as const,
            id: knowledgeBase.id,
            name: knowledgeBase.name,
            description: knowledgeBase.description,
            knowledgeBase,
          }))
        .slice(0, 10)
    }
    const skillItems: ComposerCommandItem[] = librarySkills
      .filter(() => canUseWorkspaceSkills)
      .filter((skill) => !selectedSkills.some((selected) => selected.id === skill.id))
      .filter((skill) => matches(skill.name, skillDisplayDescription(skill)))
      .map((skill) => ({
        kind: 'skill' as const,
        id: skill.id,
        name: skill.name,
        description: skillDisplayDescription(skill),
        skill,
      }))
    const promptItems: ComposerCommandItem[] = libraryPrompts
      .filter(() => canUseWorkspacePrompts)
      .filter((prompt) => matches(prompt.name, prompt.description))
      .map((prompt) => ({
        kind: 'prompt' as const,
        id: prompt.id,
        name: prompt.name,
        description: prompt.description,
        prompt,
      }))
    const compactItem: ComposerCommandItem = {
      kind: 'command',
      id: 'compact',
      name: '/compact',
      description: t('composer.commands.compactDescription'),
    }
    const matchedCommands = commandsEnabled && conversationId && matches(compactItem.name, compactItem.description) ? [compactItem] : []
    const limit = 10
    // A matching command always owns one slot, so a full skill catalog cannot
    // hide /compact. Remaining rows keep the requested skill -> command -> prompt order.
    const libraryLimit = Math.max(0, limit - matchedCommands.length)
    const visibleSkills = skillItems.slice(0, libraryLimit)
    const visiblePrompts = promptItems.slice(0, libraryLimit - visibleSkills.length)
    return [...visibleSkills, ...matchedCommands, ...visiblePrompts]
  }, [
    commandQuery,
    libraryPrompts,
    librarySkills,
    selectableKnowledgeBases,
    selectedKnowledgeBaseIds,
    selectedSkills,
    commandsEnabled,
    conversationId,
    canUseWorkspacePrompts,
    canUseWorkspaceSkills,
    t,
  ])

  const enabledCommandIndices = useMemo(
    () => commandItems.map((_, index) => index),
    [commandItems],
  )

  useEffect(() => {
    setCommandIndex(enabledCommandIndices[0] ?? -1)
  }, [commandKey, enabledCommandIndices])

  useEffect(() => {
    const shouldLoadForMention = commandQuery?.trigger === '@' && canUseKnowledgeBases && !isImageMode && Boolean(onKBChange)
    const shouldLoadSelectedNames = canUseKnowledgeBases && !isImageMode && Boolean(onKBChange) && selectedKnowledgeBaseIds.length > 0
    if ((shouldLoadForMention || shouldLoadSelectedNames) && !kbLoaded && !kbLoading) {
      void loadKBList()
    }
  }, [
    commandQuery?.trigger,
    canUseKnowledgeBases,
    isImageMode,
    kbLoaded,
    kbLoading,
    loadKBList,
    onKBChange,
    selectedKnowledgeBaseIds.length,
  ])

  useEffect(() => {
    if (!commandOpen) {
      setCommandPosition(null)
      return
    }
    const preferredPlacement = pathname === '/' || pathname === '/chat' ? 'down' : 'up'
    let frame = 0
    const update = () => {
      const root = composerRootRef.current
      if (!root) return
      const anchor = root.getBoundingClientRect()
      const viewport = readVisualViewport()
      setCommandPosition((previous) => composerCommandPosition(anchor, viewport, preferredPlacement, previous))
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(update)
    }
    update()
    const unsubscribe = subscribeAppViewport(schedule)
    // Follow the animated shell while retaining mobile viewport positioning.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    if (composerRootRef.current) observer?.observe(composerRootRef.current)
    if (composerRootRef.current?.parentElement) observer?.observe(composerRootRef.current.parentElement)
    return () => {
      cancelAnimationFrame(frame)
      unsubscribe()
      observer?.disconnect()
    }
  }, [commandOpen, pathname])

  useEffect(() => {
    const menu = commandMenuRef.current
    const active = menu?.querySelector<HTMLElement>(`[data-command-index="${commandIndex}"]`)
    if (menu && active) scrollCommandItemIntoView(menu, active)
  }, [commandIndex, commandPosition])

  async function runCompactCommand() {
    const targetConversationId = conversationId
    if (!commandsEnabled || !targetConversationId) {
      toast.info(t('composer.commands.noConversation'))
      return
    }
    if (streaming) {
      toast.warning(t('composer.commands.inProgress'))
      return
    }
    const started = compactCommandGateRef.current.begin(targetConversationId)
    if (!started) return
    const active = compactCommandRunRef.current
    if (started.replaced && active?.token === started.replaced.token) {
      // The same Composer instance may survive a /chat/:id route change. The
      // old request may finish server-side, but it no longer owns this surface.
      useToastStore.getState().dismiss(active.progressToast)
      compactCommandRunRef.current = null
    }
    const { token } = started.run
    const progressToast = toast.custom({
      title: t('composer.commands.compacting'),
      variant: 'info',
      duration: 0,
    })
    const run = { conversationId: targetConversationId, token, progressToast }
    // Set the ref synchronously before the first await. React state alone has a
    // same-tick window where a double click or repeated Enter starts two POSTs.
    compactCommandRunRef.current = run
    setExecutingCommand({ kind: 'compact', conversationId: targetConversationId, token })
    const stillOwnsSurface = () =>
      commandConversationIdRef.current === targetConversationId &&
      compactCommandGateRef.current.owns(started.run) &&
      compactCommandRunRef.current?.token === token &&
      compactCommandRunRef.current.conversationId === targetConversationId
    try {
      const result = await conversationsApi.compact(targetConversationId)
      if (!stillOwnsSurface()) return
      if (result.compacted) {
        toast.success(t('composer.commands.compacted', { count: result.dropped_messages }))
      } else {
        toast.info(t('composer.commands.nothingToCompact'))
      }
    } catch (error) {
      if (!stillOwnsSurface()) return
      if (error instanceof ApiError) {
        const reason = (error.body as { reason?: string } | null)?.reason
        if (reason === 'disabled') {
          toast.warning(t('composer.commands.disabled'))
        } else if (reason === 'generation_in_progress') {
          toast.warning(t('composer.commands.inProgress'))
        } else if (reason === 'conversation_changed') {
          toast.warning(t('composer.commands.conversationChanged'))
        } else {
          // compaction_failed, persistence_failed and timed_out are all
          // terminal failures. Their stable reason remains available to callers
          // while this compact surface keeps one localized failure message.
          toast.error(t('composer.commands.failed'))
        }
      } else {
        toast.error(t('composer.commands.failed'))
      }
    } finally {
      if (stillOwnsSurface()) {
        useToastStore.getState().dismiss(progressToast)
        compactCommandGateRef.current.release(started.run)
        compactCommandRunRef.current = null
        setExecutingCommand((current) => (current?.token === token ? null : current))
      }
    }
  }

  function chooseCommand(item: ComposerCommandItem) {
    const query = commandQuery
    if (!query) return
    if (item.kind === 'skill') {
      if (!canUseWorkspaceSkills) return
      ref.current?.replaceRange(query.from, query.to, '')
      addManualSkill(item.skill)
      setDismissedCommandKey('')
    } else if (item.kind === 'command') {
      ref.current?.replaceRange(query.from, query.to, '')
      setDismissedCommandKey('')
      void runCompactCommand()
    } else if (item.kind === 'prompt') {
      if (!canUseWorkspacePrompts) return
      ref.current?.replaceRange(query.from, query.to, item.prompt.content)
      setDismissedCommandKey(commandKey)
    } else {
      ref.current?.replaceRange(query.from, query.to, '')
      onKBChange?.([...selectedKnowledgeBaseIds, item.knowledgeBase.id])
      setDismissedCommandKey('')
    }
    setCommandQuery(null)
  }

  function handleCommandKeyDown(event: KeyboardEvent): boolean {
    if (!commandOpen) return false
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setCommandIndex((current) => {
        if (enabledCommandIndices.length === 0) return 0
        const position = enabledCommandIndices.indexOf(current)
        return enabledCommandIndices[(position + 1 + enabledCommandIndices.length) % enabledCommandIndices.length]
      })
      return true
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setCommandIndex((current) => {
        if (enabledCommandIndices.length === 0) return 0
        const position = enabledCommandIndices.indexOf(current)
        const previous = position < 0 ? enabledCommandIndices.length - 1 : position - 1
        return enabledCommandIndices[(previous + enabledCommandIndices.length) % enabledCommandIndices.length]
      })
      return true
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      const item = commandItems[commandIndex]
      if (!item) {
        if (event.key === 'Enter') {
          event.preventDefault()
          return true
        }
        setDismissedCommandKey(commandKey)
        return false
      }
      event.preventDefault()
      chooseCommand(item)
      return true
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      setDismissedCommandKey(commandKey)
      return true
    }
    return false
  }

  // One primary action owns the right edge, matching the familiar ChatGPT
  // composer pattern: stop while generating, voice while the draft is empty,
  // and send once text or a chat image exists. Keep voice in control until live/recorded speech
  // fully settles; a streaming transcript can populate `value` before the mic
  // has actually stopped, and must not strand the user without a stop action.
  const hasDraftText = value.trim().length > 0
  const showVoiceAction = canUseVoice && (voiceActive || (!hasDraftText && !hasDraftImage))
  const voiceStatusLabel = transcribing
    ? t('composer.voiceTranscribing')
    : recording
      ? t('composer.voiceStop')
      : streamConnecting || voiceStarting
        ? t('composer.voiceConnecting')
        : voiceEnabled
          ? t('composer.voice')
          : t('composer.voiceUnavailable')
  // Keep a 44px touch target on phones while reducing the visible circle to
  // 32px. The hit area preserves mobile ergonomics without making the action
  // visually dominate the composer.
  const primaryActionHitArea = cn(
    'inline-flex shrink-0 items-center justify-center size-9 max-sm:size-11 rounded-full interactive',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
  )
  // Each action variant below carries its own key, so switching between them
  // (voice ⇄ send ⇄ stop) remounts the surface and replays this scale-in.
  const primaryActionSurface = 'inline-flex size-8 items-center justify-center rounded-full animate-[action-swap_160ms_var(--ease-out)]'
  const queuedSummary = queuedTurn
    ? queuedTurn.text.trim() || queuedTurn.attachments.map((attachment) => attachment.name).join(', ')
    : ''

  const primaryAction = canQueue ? (
    <Tooltip key="queue" content={t('composer.queue')}>
      <button
        type="button"
        onClick={() => void handleSubmit()}
        aria-label={t('composer.queue')}
        data-composer-action="queue"
        className={cn(primaryActionHitArea, 'hover:opacity-90')}
      >
        <span className={cn(primaryActionSurface, 'bg-[var(--color-fg)] text-[var(--color-fg-inverted)]')}>
          <ListPlus size={15} aria-hidden />
        </span>
      </button>
    </Tooltip>
  ) : streaming ? (
    <Tooltip key="stop" content={t('composer.stop')}>
      <button
        type="button"
        onClick={onStop}
        aria-label={t('composer.stop')}
        data-composer-action="stop"
        className={cn(primaryActionHitArea, 'hover:opacity-90')}
      >
        <span className={cn(primaryActionSurface, 'bg-[var(--color-fg)] text-[var(--color-fg-inverted)]')}>
          <StopCircle size={15} aria-hidden />
        </span>
      </button>
    </Tooltip>
  ) : queuedTurn ? (
    <Tooltip
      key="queued"
      content={queuedTurn.status === 'dispatching' ? t('composer.queuedSending') : t('composer.queued')}
    >
      <button
        type="button"
        disabled
        aria-label={queuedTurn.status === 'dispatching' ? t('composer.queuedSending') : t('composer.queued')}
        data-composer-action="queue-pending"
        className={cn(
          primaryActionHitArea,
          queuedTurn.status === 'dispatching' ? 'cursor-wait' : 'cursor-default',
        )}
      >
        <span className={cn(primaryActionSurface, 'bg-[var(--color-bg-muted)] text-[var(--color-fg-subtle)]')}>
          {queuedTurn.status === 'dispatching' ? (
            <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden />
          ) : (
            <Clock3 size={15} aria-hidden />
          )}
        </span>
      </button>
    </Tooltip>
  ) : showVoiceAction ? (
    <Tooltip key="voice" content={voiceStatusLabel}>
      <button
        type="button"
        onClick={() => void toggleVoice()}
        disabled={transcribing || !voiceEnabled}
        aria-label={
          transcribing
            ? voiceStatusLabel
            : recording || streamConnecting || voiceStarting
              ? t('composer.voiceStop')
              : voiceStatusLabel
        }
        aria-pressed={recording || streamConnecting || voiceStarting}
        aria-busy={transcribing || streamConnecting || voiceStarting || undefined}
        data-composer-action={transcribing ? 'transcribing' : recording ? 'voice-recording' : streamConnecting ? 'voice-connecting' : voiceStarting ? 'voice-starting' : voiceEnabled ? 'voice' : 'voice-disabled'}
        className={cn(
          primaryActionHitArea,
          voiceEnabled && !recording && !streamConnecting && !voiceStarting && 'hover:opacity-90',
          !voiceEnabled && 'cursor-not-allowed',
          transcribing && 'cursor-wait opacity-60',
        )}
      >
        <span
          className={cn(
            primaryActionSurface,
            recording
              ? 'bg-[var(--color-danger-soft)] text-[var(--color-danger)]'
              : streamConnecting || voiceStarting
                ? 'bg-[var(--color-secondary-soft)] text-[var(--color-secondary)]'
                : voiceEnabled
                  ? 'bg-[var(--color-fg)] text-[var(--color-fg-inverted)]'
                  : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-faint)]',
          )}
        >
          {transcribing ? (
            <Loader2 size={15} className="animate-spin" aria-hidden />
          ) : (
            <AudioWaveform
              size={16}
              strokeWidth={2.1}
              className={cn((recording || streamConnecting || voiceStarting) && 'animate-[streaming-pulse_1600ms_ease-in-out_infinite]')}
              aria-hidden
            />
          )}
        </span>
      </button>
    </Tooltip>
  ) : (
    <Tooltip
      key="send"
      content={
        selectedModelUnavailable
          ? t('modelPicker.unavailableHint', {
              defaultValue: 'This model is no longer available. Choose another model.',
            })
          : imagePermissionDenied
            ? t('messages.error.drawingPermission', {
                defaultValue: 'Your user group no longer has permission to use drawing models or image-generation tools.',
              })
            : imagePromptRequired
              ? t('composer.imagePromptRequired')
              : t('composer.send', { kbd: modKey() })
      }
    >
      <button
        type="button"
        onClick={handleSubmit}
        disabled={!canSubmit}
        aria-label={t('actions.send', { ns: 'common' })}
        data-composer-action="send"
        className={cn(
          primaryActionHitArea,
          canSubmit ? 'hover:opacity-90' : 'cursor-not-allowed',
        )}
      >
        <span
          className={cn(
            primaryActionSurface,
            canSubmit
              ? 'bg-[var(--color-fg)] text-[var(--color-fg-inverted)]'
              : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-faint)]',
          )}
        >
          {uploading || executingCurrentCommand ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <ArrowUp size={15} aria-hidden />}
        </span>
      </button>
    </Tooltip>
  )

  return (
    <div
      ref={composerRootRef}
      data-drag-over={dragOver ? 'true' : undefined}
      data-vt-composer={viewTransitionAnchor ? '' : undefined}
      className={cn(
        'chat-composer-shell relative isolate min-w-0 w-full max-w-full',
        'rounded-popup border-0 bg-[var(--color-surface)]',
      )}
    >
      {illustrated && <SceneOrnament surface="composer" />}
      {/* Full-screen drag-and-drop overlay — shown while a file is dragged
          anywhere over the window. Portalled to <body> so it stays viewport-fixed
          even when an ancestor (e.g. ChatHome's GSAP-animated wrapper) carries an
          inline transform that would otherwise become the fixed containing block.
          pointer-events-none: the window listeners own the drop, and the overlay
          must never intercept it. */}
      {canUploadFiles && dragOver &&
        createPortal(
          <div className="pointer-events-none fixed inset-0 z-[var(--z-max)] grid place-items-center bg-[var(--color-overlay)] p-6 backdrop-blur-[2px] animate-[fade-in_var(--duration-base)_var(--ease-out)]">
            <div className="flex flex-col items-center gap-3 rounded-popup border-2 border-dashed border-[var(--color-accent)] bg-[var(--color-surface)]/95 px-8 py-7 shadow-[var(--shadow-lg)]">
              <span className="grid size-12 place-items-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
                <ImageIcon size={22} aria-hidden />
              </span>
              <span className="text-[15px] font-medium text-[var(--color-fg)]">
                {t('composer.dropAnywhere', { defaultValue: 'Drop anywhere to attach' })}
              </span>
            </div>
          </div>,
          document.body,
        )}

      {commandOpen && commandPosition
        ? createPortal(
            <div
              ref={commandMenuRef}
              role="listbox"
              aria-label={
                commandQuery?.trigger === '@'
                  ? t('composer.knowledgeBaseMentionLabel')
                  : t('library:title')
              }
              data-command-placement={commandPosition.placement}
              className={cn(
                'fixed z-[var(--z-popover)] overflow-y-auto overscroll-contain rounded-popup bg-[var(--color-surface-raised)] p-1 shadow-[var(--shadow-md)] scrollbar-thin',
                commandPosition.placement === 'down'
                  ? 'animate-[slide-down_160ms_var(--ease-out)]'
                  : 'animate-[slide-up_160ms_var(--ease-out)]',
              )}
              style={{
                left: commandPosition.left,
                top: commandPosition.top,
                translate: commandPosition.placement === 'up' ? '0 -100%' : undefined,
                width: commandPosition.width,
                maxHeight: commandPosition.maxHeight,
              }}
            >
              {commandQuery?.trigger === '@' && !canUseKnowledgeBases ? (
                <div role="alert" className="flex items-start gap-2 px-2.5 py-2 text-[13px] leading-snug text-[var(--color-fg-muted)]">
                  <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0 text-[var(--color-warning)]" />
                  <span>
                    {t('composer.permissions.knowledgeBases', {
                      defaultValue: 'Your user group does not have knowledge-base access.',
                    })}
                  </span>
                </div>
              ) : commandQuery?.trigger === '@' && (kbLoading || !kbLoaded) ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-2 px-2.5 py-2 text-[13px] text-[var(--color-fg-muted)]"
                >
                  <Loader2 size={14} className="animate-spin" aria-hidden />
                  {t('composer.knowledgeBasesLoading')}
                </div>
              ) : commandQuery?.trigger === '@' && kbLoadFailed ? (
                <div role="alert" className="px-2.5 py-2">
                  <div className="flex items-start gap-2 text-[13px] leading-snug text-[var(--color-danger)]">
                    <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
                    <span>{t('composer.knowledgeBasesLoadFailed')}</span>
                  </div>
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void loadKBList()}
                    className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-[8px] px-2 text-xs font-medium text-[var(--color-fg-muted)] interactive hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                  >
                    <RefreshCw size={13} aria-hidden />
                    {t('composer.retryKnowledgeBases')}
                  </button>
                </div>
              ) : commandItems.length === 0 && !(commandQuery?.trigger === '/' && libraryLoading) ? (
                <p className="px-2.5 py-2 text-[13px] text-[var(--color-fg-muted)]">
                  {commandQuery?.trigger === '@'
                    ? t('composer.knowledgeBaseMentionEmpty')
                    : t('library:command.empty')}
                </p>
              ) : (
                <>
                  {(commandQuery?.trigger === '@'
                    ? (['knowledge-base'] as const)
                    : (['skill', 'command', 'prompt'] as const)
                  ).map((kind) => {
                  const items = commandItems
                    .map((item, index) => ({ item, index }))
                    .filter(({ item }) => item.kind === kind)
                  if (items.length === 0) return null
                  const labelId = `composer-command-${kind}`
                  return (
                    <div key={kind} role="group" aria-labelledby={labelId} className="mt-0.5 first:mt-0">
                      <p
                        id={labelId}
                        className="px-2.5 pb-0.5 pt-1 text-[10.5px] font-medium tracking-normal text-[var(--color-fg-subtle)]"
                      >
                        {kind === 'knowledge-base'
                          ? t('composer.knowledgeBaseMentionLabel')
                          : kind === 'command'
                            ? t('library:command.commands')
                            : t(`library:command.${kind === 'skill' ? 'skills' : 'prompts'}`)}
                      </p>
                      {items.map(({ item, index }) => {
                        const active = index === commandIndex
                        return (
                          <button
                            key={`${item.kind}:${item.id}`}
                            type="button"
                            role="option"
                            aria-selected={active}
                            data-command-index={index}
                            onMouseDown={(event) => event.preventDefault()}
                            onMouseEnter={() => setCommandIndex(index)}
                            onClick={() => chooseCommand(item)}
                            disabled={item.kind === 'command' && Boolean(executingCurrentCommand)}
                            aria-busy={item.kind === 'command' && executingCurrentCommand === item.id ? true : undefined}
                            className={cn(
                              'flex min-h-9 w-full min-w-0 items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-left interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] max-sm:min-h-10',
                              item.kind === 'command' && executingCurrentCommand && 'cursor-wait opacity-60',
                              active
                                ? 'bg-[var(--color-bg-muted)]'
                                : 'hover:bg-[var(--color-bg-muted)]',
                            )}
                          >
                            <span
                              className={cn(
                                'inline-flex size-5 shrink-0 items-center justify-center',
                                item.kind === 'skill'
                                  ? 'text-[var(--color-accent)]'
                                  : item.kind === 'knowledge-base'
                                    ? 'text-[var(--color-tool-selection-text)]'
                                    : item.kind === 'command'
                                      ? 'text-[var(--color-fg-muted)]'
                                      : 'text-[var(--color-secondary)]',
                              )}
                              data-command-icon
                            >
                              {item.kind === 'skill' ? (
                                <SkillIcon name={item.skill.icon} size={16} aria-hidden />
                              ) : item.kind === 'knowledge-base' ? (
                                <BookOpen size={16} aria-hidden />
                              ) : item.kind === 'command' ? (
                                executingCurrentCommand === item.id ? (
                                  <Loader2 size={16} className="animate-spin" aria-hidden />
                                ) : (
                                  <PackageOpen size={16} aria-hidden />
                                )
                              ) : (
                                <FileText size={16} aria-hidden />
                              )}
                            </span>
                            <span className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
                              <span
                                className="max-w-[55%] shrink-0 truncate text-[13px] font-medium text-[var(--color-fg)]"
                                data-command-name
                              >
                                {item.name}
                              </span>
                              {item.description ? (
                                <span
                                  className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--color-fg-subtle)]"
                                  data-command-description
                                >
                                  {item.description}
                                </span>
                              ) : null}
                            </span>
                            {active ? <Check size={14} className="shrink-0 text-[var(--color-accent)]" aria-hidden /> : null}
                          </button>
                        )
                      })}
                    </div>
                  )
                  })}
                  {commandQuery?.trigger === '/' && libraryLoading ? (
                    <div
                      role="status"
                      aria-live="polite"
                      className="flex items-center gap-2 px-2.5 py-2 text-[13px] text-[var(--color-fg-muted)]"
                    >
                      <Loader2 size={14} className="animate-spin" aria-hidden />
                      {t('library:command.loading')}
                    </div>
                  ) : null}
                </>
              )}
            </div>,
            document.body,
          )
        : null}

      <div ref={composerBodyRef} className="chat-composer-body min-w-0 flow-root">
      {queuedTurn ? (
        <div
          className="mx-3 mt-2 flex min-h-10 min-w-0 items-center gap-2 border-b border-[var(--color-divider)] px-0.5 text-sm"
        >
          <Clock3 size={14} className="shrink-0 text-[var(--color-fg-subtle)]" aria-hidden />
          <span
            role="status"
            aria-live="polite"
            className="flex min-w-0 flex-1 items-center gap-2"
          >
            <span className="shrink-0 text-xs font-medium text-[var(--color-fg-muted)]">
              {queuedTurn.status === 'dispatching'
                ? t('composer.queuedSending')
                : t('composer.queued')}
            </span>
            <span className="min-w-0 flex-1 truncate text-[var(--color-fg)]" title={queuedSummary}>
              {queuedSummary}
            </span>
          </span>
          <Tooltip content={t('composer.withdrawQueued')}>
            <button
              type="button"
              onClick={withdrawQueuedMessage}
              disabled={queuedTurn.status === 'dispatching'}
              aria-label={t('composer.withdrawQueued')}
              className={cn(
                'inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--color-fg-muted)] interactive hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] max-sm:size-10',
                queuedTurn.status === 'dispatching' && 'cursor-wait opacity-55',
              )}
            >
              {queuedTurn.status === 'dispatching' ? (
                <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden />
              ) : (
                <Undo2 size={14} aria-hidden />
              )}
            </button>
          </Tooltip>
        </div>
      ) : null}

      {/* Attachments preview. The armed-mode (research) state is shown by the
          toolbar button below, so we don't repeat a chip above the input.
          ≤4 chips share the row (they may shrink); >4 stop shrinking — the rail
          scrolls horizontally (wheel deltas translated via chipsRailRef) and
          chip width is sized to ~4.5 per row so a half chip peeks at the edge
          as the scroll affordance. */}
      {folderUpload ? (
        <div aria-live="polite" className="flex items-center gap-2 px-3 pb-1 pt-2.5 text-xs text-[var(--color-fg-muted)]">
          <ProgressRing value={folderUpload.progress} size={20} strokeWidth={2} label={folderUpload.name} />
          <span className="truncate">{folderUpload.name}</span>
        </div>
      ) : null}
      {attachments.length > 0 && (
        <div ref={chipsRailRef} className="flex items-stretch gap-1.5 overflow-x-auto px-3 pb-1 pt-2.5 scrollbar-none">
          {/* A folder upload is hundreds of files that the user thinks of as ONE
              thing, so the rail shows one node per folder and keeps the files
              behind it. Members remain ordinary attachments for sending, and the
              rail keeps each folder where its first file was attached. */}
          {chipRail.map((item) =>
            item.type === 'folder' ? (
              <FolderChip
                key={`folder:${item.folder}`}
                folder={item.folder}
                members={item.members}
                compact={manyAttachments}
                onRemoveMember={removeAttachment}
                onRemoveFolder={(ids) => ids.forEach((id) => removeAttachment(id))}
              />
            ) : (
              <AttachmentChip
                key={item.attachment.id}
                attachment={item.attachment}
                manyAttachments={manyAttachments}
                onRemove={removeAttachment}
                onRetryIngest={retryAttachmentIngest}
                onCancelRecognition={cancelRecognition}
              />
            ),
          )}
        </div>
      )}

      {selectedSkills.length > 0 || selectedKnowledgeBaseRows.length > 0 ? (
        <div className="flex items-center gap-1.5 overflow-x-auto px-3 pb-1 pt-2.5 scrollbar-none">
          {selectedSkills.map((skill) => (
            <span
              key={`skill:${skill.id}`}
              className="inline-flex h-7 max-w-[15rem] shrink-0 items-center gap-1.5 px-0.5 text-[12px] font-medium text-[var(--color-accent)]"
            >
              <SkillIcon name={skill.icon} size={13} className="shrink-0" aria-hidden />
              <span className="truncate">{skill.name}</span>
              <span className="shrink-0 text-[10px] font-normal text-[var(--color-fg-faint)]">
                {t('composer.skillThisTurn')}
              </span>
              <button
                type="button"
                onClick={() => removeManualSkill(skill)}
                aria-label={t('library:command.removeSkill', { name: skill.name })}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[var(--color-fg-faint)] interactive hover:text-[var(--color-fg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] max-sm:size-8"
              >
                <X size={12} aria-hidden />
              </button>
            </span>
          ))}
          {selectedKnowledgeBaseRows.map((knowledgeBase) => (
            <span
              key={`knowledge-base:${knowledgeBase.id}`}
              className="inline-flex h-7 max-w-[15rem] shrink-0 items-center gap-1.5 px-0.5 text-[12px] font-medium text-[var(--color-tool-selection-text)]"
            >
              <BookOpen size={13} className="shrink-0" aria-hidden />
              <span className="truncate">{knowledgeBase.name}</span>
              <button
                type="button"
                onClick={() =>
                  onKBChange?.(
                    selectedKnowledgeBaseIds.filter((id) => id !== knowledgeBase.id),
                  )
                }
                aria-label={t('composer.removeKnowledgeBase', { name: knowledgeBase.name })}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[var(--color-fg-faint)] interactive hover:text-[var(--color-fg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] max-sm:size-8"
              >
                <X size={12} aria-hidden />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {/* Plain text and atomic KaTeX nodes share one ProseMirror surface. The
          canonical value remains a string so drafts/API/provider behavior is
          unchanged, while users never have to edit raw LaTeX in the composer. */}
      <RichComposerEditor
        ref={ref}
        value={value}
        onChange={updateValue}
        onSubmit={handleSubmit}
        onFormulaClick={openExistingFormula}
        onCommandQueryChange={setCommandQuery}
        onCommandKeyDown={handleCommandKeyDown}
        onPasteFiles={(files) => {
          if (!canUploadFiles) return
          const dt = new DataTransfer()
          files.forEach((file) => dt.items.add(file))
          void handleAttach(dt.files)
        }}
        onLongPaste={(pasted) => {
          if (!canUploadFiles) {
            const current = valueRef.current
            updateValue(current ? `${current}\n${pasted}` : pasted)
            return
          }
          void attachTextAsFile(pasted).then((ok) => {
            // Upload failed (quota / allowlist) — put the text back into the
            // draft so nothing is lost; the error toast explains what happened.
            if (!ok) {
              const current = valueRef.current
              updateValue(current ? `${current}\n${pasted}` : pasted)
            }
          })
        }}
        canAttachLongText={canAttachLongText}
        maxLength={MAX_LEN}
        placeholder={effectivePlaceholder}
        ariaLabel={t('composer.inputLabel', { defaultValue: 'Type a message' })}
        formulaEditLabel={t('composer.formula.editTitle')}
        compact={compact}
        mobile={isMobile}
      />

      {/* Toolbar row. The file input is shared by both layouts. On phones every
          secondary action collapses into a single "+" menu (Gemini/ChatGPT-mobile
          pattern); on ≥sm screens they sit inline in a scrollable left zone. */}
      {canUploadFiles ? (
        <>
          <input
            type="file"
            ref={fileRef}
            hidden
            multiple
            onChange={(e) => {
              void handleAttach(e.currentTarget.files)
              e.currentTarget.value = ''
            }}
          />
          <input
            type="file"
            ref={imageFileRef}
            hidden
            multiple
            accept="image/*,.heic,.heif,.avif"
            onChange={(e) => {
              void handleAttach(e.currentTarget.files)
              e.currentTarget.value = ''
            }}
          />
          <input
            type="file"
            ref={cameraFileRef}
            hidden
            accept="image/*"
            capture="environment"
            aria-label={t('composer.takePhoto')}
            onChange={(e) => {
              void handleAttach(e.currentTarget.files)
              e.currentTarget.value = ''
            }}
          />
          {/* Fallback directory picker. The primary path is the File System
              Access API (see `pickAndAttachFolder`); `webkitdirectory` is a
              non-standard attribute, so this input is what remains on a host
              that does not implement it. It can only be opened from a real user
              gesture, which is why the folder button drives it directly. */}
          {canUploadFolder ? <input
            type="file"
            ref={folderFileRef}
            hidden
            multiple
            // React has no typed prop for the directory attributes; they are
            // set as-is on the DOM node.
            {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
            onChange={(e) => {
              void handleFolderAttach(e.currentTarget.files)
              e.currentTarget.value = ''
            }}
          /> : null}
        </>
      ) : null}

      {isMobile ? (
        /* ── Mobile: fixed [+] + scroll-safe context + fixed primary action ── */
        <div data-vt-part="toolbar" className="flex min-w-0 items-center gap-1 px-2 pb-2.5 pt-1">
          <Popover
            open={moreOpen}
            onOpenChange={(o) => {
              setMoreOpen(o)
              if (!o) setToolUsePanel('root')
            }}
          >
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={t('composer.more', { defaultValue: 'More' })}
                aria-pressed={hasActiveTool}
                className={cn(
                  'relative inline-flex size-11 shrink-0 items-center justify-center rounded-full interactive',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                )}
              >
                <span
                  className={cn(
                    'relative inline-flex size-8 items-center justify-center rounded-full',
                    hasActiveTool
                      ? 'bg-[var(--color-tool-selection-soft)] text-[var(--color-tool-selection-text)] hover:bg-[var(--color-tool-selection)]/15'
                      : 'bg-[var(--color-tool-idle)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
                  )}
                  >
                  <Plus size={16} aria-hidden />
                </span>
              </button>
            </PopoverTrigger>
            <PopoverContent
              side={menuSide}
              align="start"
              sideOffset={10}
              collisionPadding={12}
              onCloseAutoFocus={event => { if (formulaOpen) event.preventDefault() }}
              className="min-w-0 overflow-y-auto overscroll-contain p-1.5 scrollbar-thin"
              style={{
                width: 'min(20rem, calc(100vw - var(--safe-left) - var(--safe-right) - 1.5rem))',
                maxWidth: 'calc(100vw - var(--safe-left) - var(--safe-right) - 1.5rem)',
                maxHeight: 'min(62dvh, var(--radix-popover-content-available-height), calc(100dvh - var(--safe-top) - var(--safe-bottom) - 1.5rem))',
              }}
            >
              {toolUsePanel === 'root' ? (
                <>
                  {canUploadFiles ? (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false)
                        fileRef.current?.click()
                      }}
                      className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-[15px] text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)] active:bg-[var(--color-bg-muted)]"
                    >
                      <Paperclip size={18} className="shrink-0 text-[var(--color-fg-muted)]" aria-hidden />
                      {t('composer.attach')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false)
                      openNewFormula()
                    }}
                    className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-[15px] text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)] active:bg-[var(--color-bg-muted)]"
                  >
                    <Sigma size={18} className="shrink-0 text-[var(--color-fg-muted)]" aria-hidden />
                    {t('composer.formula.action')}
                  </button>
                  {canUploadFiles ? (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false)
                        imageFileRef.current?.click()
                      }}
                      className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-[15px] text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)] active:bg-[var(--color-bg-muted)]"
                    >
                      <ImageIcon size={18} className="shrink-0 text-[var(--color-fg-muted)]" aria-hidden />
                      {t('composer.addImage')}
                    </button>
                  ) : null}
                  {canUploadFiles ? (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false)
                        cameraFileRef.current?.click()
                      }}
                      className="flex min-h-11 w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-[15px] text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)] active:bg-[var(--color-bg-muted)]"
                    >
                      <Camera size={18} className="shrink-0 text-[var(--color-fg-muted)]" aria-hidden />
                      {t('composer.takePhoto')}
                    </button>
                  ) : null}
                </>
              ) : null}
              {featureMenuAvailable ? (
                <>
                  {toolUsePanel === 'root' ? <div className="my-1 h-1" aria-hidden /> : null}
                  {featureList()}
                </>
              ) : null}

              {toolUsePanel === 'root' && visibleParamControls ? (
                <>
                  <div className="my-1 h-1" aria-hidden />
                  <div className="px-1.5 py-1">
                    <ParamControls
                      key={modelId || 'default-model'}
                      controls={visibleParamControls}
                      values={paramValues}
                      onChange={handleParamValuesChange}
                    />
                  </div>
                </>
              ) : null}
            </PopoverContent>
          </Popover>

          {/* Context controls can outgrow a 320px phone (image style + a long
              model name). They get the only shrinkable/scrollable lane so the
              two 44px edge actions never leave the viewport. */}
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-x-contain scrollbar-none">
            {isImageMode ? (
              <Tooltip content={t(optimizeImagePrompt ? 'composer.imagePromptOptimizationOn' : 'composer.imagePromptOptimizationOff')}>
                <button
                  type="button"
                  aria-label={t('composer.imagePromptOptimization')}
                  aria-pressed={optimizeImagePrompt}
                  onClick={() => setOptimizeImagePrompt(!optimizeImagePrompt)}
                  className={cn(
                    'inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                    optimizeImagePrompt
                      ? 'bg-[var(--color-tool-selection-soft)] text-[var(--color-tool-selection-text)] hover:bg-[var(--color-tool-selection)]/15'
                      : 'bg-[var(--color-tool-idle)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
                  )}
                >
                  <Sparkles size={15} aria-hidden />
                </button>
              </Tooltip>
            ) : null}
            {isImageMode ? <StylePicker value={imageStyleId} onChange={setImageStyleId} workspaceId={workspaceId} side={menuSide} className="min-w-0 max-w-[42vw] shrink" /> : null}

            {/* On phones the header already carries the model picker (ChatThread),
                so we drop the composer's to keep the row uncluttered. New-chat
                (ChatHome) has no header picker, so it keeps this one. */}
            {!modelPickerInHeader ? (
            <ModelPicker value={modelId} onChange={onModelChange} fast={fast} onFastChange={onFastChange} workspaceId={workspaceId} menuSide={menuSide} className="min-w-0 max-w-full shrink" />
            ) : null}
          </div>

          {primaryAction}
        </div>
      ) : (
        /* ── Desktop: inline scrollable left zone + pinned right zone ── */
        <div className="flex items-center gap-1 px-2.5 pb-2.5 pt-1">
          <div data-vt-part="tools" className="-my-1.5 flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto py-1.5 scrollbar-none">
            {featureMenuAvailable ? (
              <Popover open={featuresOpen} onOpenChange={(open) => {
                setFeaturesOpen(open)
                if (!open) setToolUsePanel('root')
              }}>
                <Tooltip content={t('composer.features.title', { defaultValue: 'Turn features' })}>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      aria-label={t('composer.features.title', { defaultValue: 'Turn features' })}
                      aria-pressed={anyFeatureActive || selectedSkills.length > 0 || disabledModelSkillIds.length > 0 || (canSelectKnowledgeBases && selectedKnowledgeBaseIds.length > 0)}
                      className={cn(
                        'relative mx-1 inline-flex size-8 items-center justify-center rounded-[8px] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                        anyFeatureActive || selectedSkills.length > 0 || disabledModelSkillIds.length > 0 || (canSelectKnowledgeBases && selectedKnowledgeBaseIds.length > 0)
                          ? 'bg-[var(--color-tool-selection-soft)] text-[var(--color-tool-selection-text)] hover:bg-[var(--color-tool-selection)]/15'
                          : 'bg-[var(--color-tool-idle)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
                      )}
                    >
                      <Plus size={16} aria-hidden />
                    </button>
                  </PopoverTrigger>
                </Tooltip>
                <PopoverContent
                  align="start"
                  side={menuSide}
                  sideOffset={10}
                  className="max-h-[min(70vh,var(--radix-popover-content-available-height))] w-72 overflow-y-auto overscroll-contain p-1.5 scrollbar-thin"
                >
                  {featureList()}
                </PopoverContent>
              </Popover>
            ) : null}

            {canUploadFiles ? (
              <Tooltip content={t('composer.attach')}>
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  aria-label={t('composer.attach')}
                  className="inline-flex items-center justify-center size-8 rounded-[8px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                >
                  <Paperclip size={15} aria-hidden />
                </button>
              </Tooltip>
            ) : null}

            <Tooltip content={t('composer.formula.action')}>
              <button
                type="button"
                onClick={openNewFormula}
                aria-label={t('composer.formula.action')}
                className="inline-flex items-center justify-center size-8 rounded-[8px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
              >
                <Sigma size={15} aria-hidden />
              </button>
            </Tooltip>

            {canUploadFiles ? (
              <Tooltip content={t('composer.addImage')}>
                <button
                  type="button"
                  onClick={() => imageFileRef.current?.click()}
                  aria-label={t('composer.addImage')}
                  className="inline-flex items-center justify-center size-8 rounded-[8px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                >
                  <ImageIcon size={15} aria-hidden />
                </button>
              </Tooltip>
            ) : null}

            {canUploadFiles && isTouchDevice ? (
              <Tooltip content={t('composer.takePhoto')}>
                <button
                  type="button"
                  onClick={() => cameraFileRef.current?.click()}
                  aria-label={t('composer.takePhoto')}
                  className="inline-flex size-11 shrink-0 items-center justify-center rounded-[8px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                >
                  <Camera size={18} aria-hidden />
                </button>
              </Tooltip>
            ) : null}

            <div className="mx-1 w-1 shrink-0" aria-hidden />

            {isImageMode ? (
              <Tooltip content={t(optimizeImagePrompt ? 'composer.imagePromptOptimizationOn' : 'composer.imagePromptOptimizationOff')}>
                <button
                  type="button"
                  aria-label={t('composer.imagePromptOptimization')}
                  aria-pressed={optimizeImagePrompt}
                  onClick={() => setOptimizeImagePrompt(!optimizeImagePrompt)}
                  className={cn(
                    'inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                    optimizeImagePrompt
                      ? 'bg-[var(--color-tool-selection-soft)] text-[var(--color-tool-selection-text)] hover:bg-[var(--color-tool-selection)]/15'
                      : 'bg-[var(--color-tool-idle)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
                  )}
                >
                  <Sparkles size={15} aria-hidden />
                </button>
              </Tooltip>
            ) : null}

            {isImageMode ? <StylePicker value={imageStyleId} onChange={setImageStyleId} workspaceId={workspaceId} side={menuSide} /> : null}

            {/* Per-model param_controls (§2.3-G). Picked values flow up via onSubmit(). */}
            {visibleParamControls ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <ParamControls
                  key={modelId || 'default-model'}
                  controls={visibleParamControls}
                  values={paramValues}
                  onChange={handleParamValuesChange}
                />
              </div>
            ) : null}

          </div>

          {/* Active-feature chips — icon-only (name on hover). In their own
              shrinkable, horizontally-scrollable track so that even many chips
              (or a long model name) can never push the model picker / send
              button off the composer edge. */}
          {activeChips.length > 0 ? (
            <div className="flex min-w-0 shrink items-center gap-1 overflow-x-auto scrollbar-none pl-1">
              {activeChips.map((chip) => (
                <Tooltip key={chip.key} content={chip.label}>
                  <span className="group inline-flex h-7 shrink-0 items-center gap-0.5 rounded-full bg-[var(--color-tool-selection-soft)] pl-1.5 pr-1 text-[var(--color-tool-selection-text)] interactive hover:bg-[var(--color-tool-selection)]/15">
                    <span className="inline-flex shrink-0" aria-hidden>
                      {chip.icon}
                    </span>
                    {chip.chipText ? (
                      <span className="min-w-[1ch] pr-0.5 text-[11px] font-semibold tabular-nums">
                        {chip.chipText}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={chip.toggle}
                      aria-label={
                        chip.clearLabel ??
                        t('composer.features.disable', { defaultValue: 'Turn off {{name}}', name: chip.label })
                      }
                      className="inline-flex size-5 items-center justify-center rounded-full text-[var(--color-tool-selection-text)] hover:bg-[var(--color-tool-selection)]/15 interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                    >
                      <X size={13} aria-hidden />
                    </button>
                  </span>
                </Tooltip>
              ))}
            </div>
          ) : null}
          {/* Pinned — model picker + send/stop, always visible (never shrinks). */}
          <div data-vt-part="actions" className="flex min-w-0 max-w-[70%] shrink-0 items-center gap-1.5 pl-1">
            <ModelPicker value={modelId} onChange={onModelChange} fast={fast} onFastChange={onFastChange} workspaceId={workspaceId} menuSide={menuSide} className="shrink" />
            {primaryAction}
          </div>
        </div>
      )}

      </div>

      <FormulaEditorDialog
        open={formulaOpen}
        initialLatex={formulaTarget?.latex ?? ''}
        editing={Boolean(formulaTarget)}
        onOpenChange={handleFormulaOpenChange}
        onAfterClose={() => ref.current?.focus()}
        onConfirm={(latex) => {
          ref.current?.setFormula(latex, formulaTarget, formulaSelectionRef.current)
          formulaSelectionRef.current = null
        }}
      />
      <ToolSelectionDialog
        open={toolSelectionOpen}
        onOpenChange={setToolSelectionOpen}
        modelId={modelId}
        workspaceId={workspaceId}
        selectedIds={selectedToolIds}
        onChange={handleSelectedToolIdsChange}
      />
    </div>
  )
}
