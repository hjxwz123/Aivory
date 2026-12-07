import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, AudioWaveform, Brain, Check, ChevronDown, CircleDotDashed, Clock, FileText, Folder, FolderOpen, Github, Loader2, Minimize2, Plus, Puzzle, Send, Sparkles, StopCircle, Undo2 } from '@/components/icons'
import { AttachmentChip } from '@/components/chat/composer-attachment-chip'
import { SceneOrnament } from '@/components/chat/home-scene'
import { ModelIcon } from '@/components/chat/model-icon'
import { ACCOUNT_PROVIDER, formatContextWindow, isAccountModel, useWorkAccount } from '@/lib/work-account-state'
import { ModelMeta } from './work-account-models'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip } from '@/components/ui/tooltip'
import type { WorkCommand, WorkImage, WorkIssueList, WorkModel, WorkThinkingLevel } from '@/lib/desktop-agent'
import { joinTranscript } from '@/lib/browser-speech'
import { COMPOSER_CHIP, mentionText, withAttachedFiles } from './work-format'
import { WorkAddMenu } from './work-add-menu'
import { agentCall } from '@/lib/desktop-agent'
import { readDraft, saveDraft } from './work-drafts'
import { matchCommands, modelKey } from './work-model'
import { useWorkVoice } from './use-work-voice'
import { toast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_TOTAL_BYTES = 20 * 1024 * 1024
const MAX_IMAGES = 10

type ImageAttachment = WorkImage & { id: string; kind: 'image'; name: string; size: number }
/** A file on this computer the agent may read; only its path is sent. */
type FileAttachment = { id: string; kind: 'file'; name: string; size: number; path: string }
type Attachment = ImageAttachment | FileAttachment
const MAX_FILES = 20

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

/** Same trigger as the chat composer's model picker. */
const PICKER = cn(
  'inline-flex h-8 w-auto min-w-0 max-w-full shrink items-center gap-1.5 rounded-[8px] px-2.5',
  'text-[13px] font-medium text-[var(--color-fg-muted)] interactive hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]',
  'focus-visible:outline-none focus-visible:bg-[var(--color-bg-muted)] focus-visible:text-[var(--color-fg)] disabled:pointer-events-none disabled:opacity-70',
  'data-[state=open]:bg-[var(--color-bg-muted)] data-[state=open]:text-[var(--color-fg)]',
)


interface WorkComposerProps {
  placeholder: string
  running?: boolean
  disabled?: boolean
  autoFocus?: boolean
  illustrated?: boolean
  /**
   * Resolves true when the text was accepted; the draft is kept otherwise.
   * Attached files are listed in the text and their paths passed in `files`.
   */
  onSubmit: (text: string, images: WorkImage[], files: string[]) => Promise<boolean>
  /** While running: sends the draft to the agent's queue; resolves true when accepted. */
  onQueue?: (text: string, images: WorkImage[], files: string[]) => Promise<boolean>
  onStop?: () => void
  /** Chips after the attach button (folder, permission). */
  leading?: ReactNode
  /** Controls pinned beside the send button (context, thinking, model). */
  trailing?: ReactNode
  /** Replaces the draft (or adds to it with `append`), e.g. from a suggestion; change `key` to apply again. */
  prefill?: { text: string; key: number; append?: boolean; images?: WorkImage[] }
  /** Image attachments (paste, drop, attach button); off for text-only targets. */
  attachments?: boolean
  /** Files from this computer the agent may read (desktop only). */
  files?: boolean
  /** The connectors panel in the "+" menu. */
  connectors?: boolean
  /** Keeps unsent text under this key across task switches and restarts. */
  draftKey?: string
  /** Enables @-mentions: returns workspace paths matching the typed name. */
  searchFiles?: (query: string) => Promise<string[]>
  /** What typing "/" at the start offers: extension commands and workflow prompts. */
  commands?: WorkCommand[]
  /** Enables "#" for the folder's GitHub issues (through the GitHub CLI). */
  searchIssues?: (query: string) => Promise<WorkIssueList>
}

const MENTION = /(?:^|\s)@([^\s@"]{0,120})$/
const MAX_MENTIONS = 8
const COMMAND = /^\/([\w:.-]{0,64})$/
const ISSUE = /(?:^|\s)#([^\s#]{0,60})$/
const ISSUE_FAILED: WorkIssueList = { available: false, reason: 'gh_failed', issues: [] }


export function WorkComposer({ placeholder, running = false, disabled = false, autoFocus = false, illustrated = false, onSubmit, onQueue, onStop, leading, trailing, prefill, attachments: allowImages = true, files: allowFiles = false, connectors = false, draftKey, searchFiles, commands, searchIssues }: WorkComposerProps) {
  const { t } = useTranslation('work')
  const mentionListId = useId()
  const commandListId = useId()
  const issueListId = useId()
  // The text and the task it belongs to change together, so a task switch
  // never saves one task's text under another's key.
  const [draft, setDraft] = useState(() => ({ key: draftKey, text: readDraft(draftKey) }))
  if (draft.key !== draftKey) setDraft({ key: draftKey, text: readDraft(draftKey) })
  const value = draft.text
  const setValue = useCallback((next: string | ((current: string) => string)) => {
    setDraft((current) => ({ key: current.key, text: typeof next === 'function' ? next(current.text) : next }))
  }, [])
  const unsaved = useRef<{ key: string; text: string } | null>(null)
  useEffect(() => {
    if (!draft.key) return
    unsaved.current = { key: draft.key, text: draft.text }
    const timer = setTimeout(() => {
      if (unsaved.current) saveDraft(unsaved.current.key, unsaved.current.text)
      unsaved.current = null
    }, 300)
    return () => clearTimeout(timer)
  }, [draft])
  // Leaving a task (or the page) writes what is still pending.
  useEffect(() => () => {
    if (unsaved.current) saveDraft(unsaved.current.key, unsaved.current.text)
    unsaved.current = null
  }, [draft.key])
  const [sending, setSending] = useState(false)
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [reading, setReading] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const readingRef = useRef(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const ref = useRef<HTMLTextAreaElement>(null)
  const queueing = running && Boolean(onQueue)
  const acceptsInput = !disabled && (!running || queueing)
  const voice = useWorkVoice(acceptsInput, draftKey, (text) => {
    setDraft((current) => current.key === draftKey ? { ...current, text: joinTranscript(current.text, text) } : current)
    requestAnimationFrame(() => {
      const input = ref.current
      if (!input) return
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    })
  })
  const composing = useRef(false)
  const dragDepth = useRef(0)
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null)
  const [matches, setMatches] = useState<{ query: string; paths: string[] } | null>(null)
  const [matchIndex, setMatchIndex] = useState(0)
  const searchRef = useRef(searchFiles)
  useEffect(() => { searchRef.current = searchFiles }, [searchFiles])
  const mentionOpen = Boolean(searchFiles && mention)
  const mentionPaths = mention && matches?.query === mention.query ? matches.paths : null
  // "/" at the very start lists commands until a space or Escape.
  const [commandIndex, setCommandIndex] = useState(0)
  const [commandsDismissed, setCommandsDismissed] = useState<string | null>(null)
  const commandQuery = commands?.length && !running && commandsDismissed !== value ? COMMAND.exec(value)?.[1] ?? null : null
  const commandMatches = commandQuery === null ? [] : matchCommands(commands ?? [], commandQuery)
  // "#" after a space lists the folder's open GitHub issues.
  const [issue, setIssue] = useState<{ start: number; query: string } | null>(null)
  const [issueResult, setIssueResult] = useState<{ query: string; list: WorkIssueList } | null>(null)
  const [issueIndex, setIssueIndex] = useState(0)
  const issuesRef = useRef(searchIssues)
  useEffect(() => { issuesRef.current = searchIssues }, [searchIssues])
  const issueOpen = Boolean(searchIssues && issue) && !mentionOpen
  const issueList = issue && issueResult?.query === issue.query ? issueResult.list : null
  const issueItems = issueList?.available ? issueList.issues : []
  const commandOpen = commandMatches.length > 0 && !mentionOpen && !issueOpen
  const commandActive = commandMatches[Math.min(commandIndex, commandMatches.length - 1)]

  const pickCommand = (command: WorkCommand) => {
    const text = `/${command.name} `
    setValue(text)
    setCommandIndex(0)
    requestAnimationFrame(() => {
      ref.current?.focus()
      ref.current?.setSelectionRange(text.length, text.length)
    })
  }

  const useSkill = (name: string) => {
    setValue((text) => `/skill:${name} ${text.replace(/^\s*\/skill:\S* ?/, '')}`)
    setMention(null)
    setIssue(null)
    requestAnimationFrame(() => {
      const input = ref.current
      input?.focus()
      input?.setSelectionRange(input.value.length, input.value.length)
    })
  }

  const trackMention = (text: string, caret: number | null) => {
    if (!searchRef.current || caret === null) return setMention(null)
    const match = MENTION.exec(text.slice(0, caret))
    setMention((current) => {
      if (!match) return null
      const next = { start: caret - match[1].length - 1, query: match[1] }
      return current?.start === next.start && current.query === next.query ? current : next
    })
  }

  const trackIssue = (text: string, caret: number | null) => {
    if (!issuesRef.current || caret === null) return setIssue(null)
    const match = ISSUE.exec(text.slice(0, caret))
    setIssue((current) => {
      if (!match) return null
      const next = { start: caret - match[1].length - 1, query: match[1] }
      return current?.start === next.start && current.query === next.query ? current : next
    })
  }

  useEffect(() => {
    if (!issue) return
    let alive = true
    const timer = setTimeout(() => {
      void issuesRef.current?.(issue.query).then(
        (list) => { if (alive) { setIssueResult({ query: issue.query, list }); setIssueIndex(0) } },
        () => { if (alive) setIssueResult({ query: issue.query, list: ISSUE_FAILED }) },
      )
    }, 120)
    return () => { alive = false; clearTimeout(timer) }
  }, [issue])

  const pickIssue = (number: number) => {
    if (!issue) return
    const insert = `#${number} `
    const end = issue.start + 1 + issue.query.length
    const caret = issue.start + insert.length
    setValue((current) => current.slice(0, issue.start) + insert + current.slice(end))
    setIssue(null)
    requestAnimationFrame(() => {
      ref.current?.focus()
      ref.current?.setSelectionRange(caret, caret)
    })
  }

  useEffect(() => {
    const typed = mention?.query
    const query = typed?.trim()
    if (!typed || !query) return
    let alive = true
    const timer = setTimeout(() => {
      void searchRef.current?.(query).then(
        (paths) => { if (alive) { setMatches({ query: typed, paths: paths.slice(0, MAX_MENTIONS) }); setMatchIndex(0) } },
        () => { if (alive) setMatches({ query: typed, paths: [] }) },
      )
    }, 120)
    return () => { alive = false; clearTimeout(timer) }
  }, [mention])

  const pickMention = (path: string) => {
    if (!mention) return
    const insert = `${mentionText(path)} `
    const end = mention.start + 1 + mention.query.length
    const caret = mention.start + insert.length
    setValue((current) => current.slice(0, mention.start) + insert + current.slice(end))
    setMention(null)
    requestAnimationFrame(() => {
      ref.current?.focus()
      ref.current?.setSelectionRange(caret, caret)
    })
  }

  const appliedPrefill = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!prefill || appliedPrefill.current === prefill.key) return
    appliedPrefill.current = prefill.key
    setValue((current) => prefill.append ? [prefill.text, current].filter(Boolean).join('\n\n') : prefill.text)
    if (prefill.images?.length) {
      const restored = prefill.images.map((image, index): ImageAttachment => ({
        ...image, kind: 'image', id: crypto.randomUUID(), name: t('session.imageAlt', { index: index + 1 }),
        size: Math.floor(image.data.replace(/=+$/, '').length * 3 / 4),
      }))
      setAttachments((items) => [...restored, ...items])
    }
    requestAnimationFrame(() => {
      const node = ref.current
      if (!node) return
      node.focus()
      node.setSelectionRange(node.value.length, node.value.length)
    })
  }, [prefill, setValue, t])

  const addFiles = async (files: File[]) => {
    if (!allowImages || disabled || (running && !onQueue) || sending || readingRef.current || !files.length) return
    readingRef.current = true
    setReading(true)
    const accepted: Attachment[] = []
    let rejected = false
    const images = attachments.filter((item) => item.kind === 'image')
    let total = images.reduce((sum, item) => sum + item.size, 0)
    try {
      for (const file of files) {
        if (!IMAGE_TYPES.includes(file.type) || !file.size || file.size > MAX_IMAGE_BYTES ||
            total + file.size > MAX_TOTAL_BYTES || images.length + accepted.length >= MAX_IMAGES) {
          rejected = true
          continue
        }
        try {
          accepted.push({ id: crypto.randomUUID(), kind: 'image', name: file.name, size: file.size, mimeType: file.type, data: await readImage(file) })
          total += file.size
        } catch { rejected = true }
      }
      setAttachments((items) => [...items, ...accepted])
      if (rejected) toast.error(t('attachments.limits'))
    } finally {
      setReading(false)
      readingRef.current = false
    }
  }

  const pickFiles = async () => {
    if (!allowFiles || disabled || (running && !onQueue) || sending) return
    try {
      const picked = await agentCall<{ path: string; name: string; size: number }[]>('files.pickAttachments')
      setAttachments((items) => {
        const known = new Set(items.flatMap((item) => item.kind === 'file' ? [item.path] : []))
        const room = MAX_FILES - items.filter((item) => item.kind === 'file').length
        const added = picked.filter((file) => !known.has(file.path)).slice(0, Math.max(0, room))
        if (added.length < picked.filter((file) => !known.has(file.path)).length) toast.error(t('attachments.fileLimit'))
        return [...items, ...added.map((file) => ({ id: crypto.randomUUID(), kind: 'file' as const, ...file }))]
      })
    } catch {
      toast.error(t('attachments.fileFailed'))
    }
    requestAnimationFrame(() => ref.current?.focus())
  }

  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    node.style.height = 'auto'
    node.style.height = `${Math.min(node.scrollHeight, 240)}px`
  }, [value])

  const hasDraft = Boolean(value.trim() || attachments.length)
  const canSend = hasDraft && acceptsInput && !sending && !reading && !voice.active
  const submit = async () => {
    const text = value.trim()
    const send = running ? onQueue : onSubmit
    if (!canSend || !send) return
    setSending(true)
    try {
      const images = attachments.flatMap((item) => item.kind === 'image' ? [{ data: item.data, mimeType: item.mimeType }] : [])
      if (images.length > MAX_IMAGES || attachments.reduce((total, item) => total + (item.kind === 'image' ? item.size : 0), 0) > MAX_TOTAL_BYTES) {
        toast.error(t('attachments.limits'))
        return
      }
      const files = attachments.flatMap((item) => item.kind === 'file' ? [item.path] : [])
      if (await send(withAttachedFiles(text, files), images, files)) {
        setValue('')
        setAttachments([])
        saveDraft(draftKey, '')
        unsaved.current = null
      }
    } finally {
      setSending(false)
      requestAnimationFrame(() => ref.current?.focus())
    }
  }

  const hasFiles = (event: DragEvent<HTMLDivElement>) => event.dataTransfer.types.includes('Files')
  const actionLabel = t(running ? 'session.stop' : 'session.send')
  const attachDisabled = disabled || (running && !onQueue) || sending || reading || attachments.filter((item) => item.kind === 'image').length >= MAX_IMAGES
  const fileDisabled = disabled || (running && !onQueue) || sending || attachments.filter((item) => item.kind === 'file').length >= MAX_FILES
  const voiceLabel = t(voice.phase === 'transcribing' ? 'voice.transcribing'
    : voice.phase === 'connecting' ? 'voice.connecting'
      : voice.phase === 'recording' ? 'voice.stop' : voice.available ? 'voice.start' : 'voice.unavailable')

  return (
    <div
      data-work-composer
      data-drag-over={dragOver ? 'true' : undefined}
      onDragEnter={(event) => {
        if (!hasFiles(event) || disabled || (running && !onQueue)) return
        dragDepth.current += 1
        setDragOver(true)
      }}
      onDragLeave={(event) => {
        if (!hasFiles(event)) return
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (!dragDepth.current) setDragOver(false)
      }}
      onDragOver={(event) => { if (hasFiles(event)) event.preventDefault() }}
      onDrop={(event) => {
        dragDepth.current = 0
        setDragOver(false)
        if (!event.dataTransfer.files.length) return
        event.preventDefault()
        void addFiles(Array.from(event.dataTransfer.files))
      }}
      className="chat-composer-shell relative isolate w-full min-w-0 max-w-full rounded-popup border-0 bg-[var(--color-surface)]"
    >
      {illustrated && <SceneOrnament surface="composer" />}
      {attachments.length > 0 && <div className="relative z-[2] flex items-stretch gap-1.5 overflow-x-auto px-3 pb-1 pt-2.5 scrollbar-none">
        {attachments.map((item) => <AttachmentChip key={item.id}
          attachment={item.kind === 'image'
            ? { id: item.id, name: item.name, size: item.size, kind: 'image', previewUrl: `data:${item.mimeType};base64,${item.data}` }
            : { id: item.id, name: item.name, size: item.size, kind: 'other' }}
          manyAttachments={attachments.length > 4}
          onRemove={(removed) => { if (!sending) setAttachments((items) => items.filter(({ id }) => id !== removed)) }}
          onRetryIngest={() => {}}
        />)}
      </div>}
      {commandOpen && (
        <div className="absolute inset-x-2 bottom-full z-20 mb-2 overflow-hidden rounded-[14px] bg-[var(--color-surface)] p-1 shadow-[var(--shadow-lg)]" data-work-commands>
          <ul id={commandListId} role="listbox" aria-label={t('commands.label')}>
            {commandMatches.map((command, index) => {
              const Icon = command.kind === 'extension' ? Puzzle : Sparkles
              return (
                <li key={command.name} id={`${commandListId}-${index}`} role="option" aria-selected={command === commandActive}
                  data-work-command-option={command.name}
                  onMouseDown={(event) => { event.preventDefault(); pickCommand(command) }}
                  onMouseEnter={() => setCommandIndex(index)}
                  className={cn('flex min-w-0 cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-[13px]',
                    command === commandActive ? 'bg-[var(--color-bg-muted)] text-[var(--color-fg)]' : 'text-[var(--color-fg-muted)]')}>
                  <Icon size={14} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
                  <span className="shrink-0 font-mono text-[12.5px] font-medium text-[var(--color-fg)]">/{command.name}</span>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--color-fg-subtle)]">{command.description}</span>
                  <span className="shrink-0 rounded-full bg-[var(--color-bg-muted)] px-1.5 text-[10.5px] leading-[18px] text-[var(--color-fg-muted)]">
                    {t(command.kind === 'extension' ? 'commands.extension' : 'commands.prompt')}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {issueOpen && issue && (
        <div className="absolute inset-x-2 bottom-full z-20 mb-2 overflow-hidden rounded-[14px] bg-[var(--color-surface)] p-1 shadow-[var(--shadow-lg)]" data-work-issues>
          <p className="flex min-w-0 items-center gap-1.5 px-2.5 pb-1 pt-1.5 text-[11.5px] text-[var(--color-fg-subtle)]">
            <Github size={12} aria-hidden className="shrink-0" />
            <span className="min-w-0 truncate">{issueList?.repo ? t('issues.openIn', { repo: issueList.repo }) : t('issues.label')}</span>
          </p>
          {issueList === null ? (
            <p className="flex items-center gap-2 px-2.5 py-2 text-[12.5px] text-[var(--color-fg-subtle)]"><Loader2 size={12} aria-hidden className="animate-spin" />{t('issues.loading')}</p>
          ) : !issueList.available ? (
            <p className="px-2.5 py-2 text-[12.5px] text-[var(--color-fg-subtle)]" data-work-issues-unavailable={issueList.reason}>{t(`issues.unavailable.${issueList.reason ?? 'gh_failed'}`)}</p>
          ) : issueItems.length === 0 ? (
            <p className="px-2.5 py-2 text-[12.5px] text-[var(--color-fg-subtle)]">{t(issue.query ? 'issues.empty' : 'issues.none')}</p>
          ) : (
            <ul id={issueListId} role="listbox" aria-label={t('issues.label')} className="max-h-64 overflow-y-auto overscroll-contain scrollbar-thin">
              {issueItems.map((item, index) => (
                <li key={item.number} id={`${issueListId}-${index}`} role="option" aria-selected={index === issueIndex}
                  data-work-issue-option={item.number}
                  onMouseDown={(event) => { event.preventDefault(); pickIssue(item.number) }}
                  onMouseEnter={() => setIssueIndex(index)}
                  className={cn('flex min-w-0 cursor-pointer items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-[13px]',
                    index === issueIndex ? 'bg-[var(--color-bg-muted)] text-[var(--color-fg)]' : 'text-[var(--color-fg-muted)]')}>
                  <CircleDotDashed size={14} aria-hidden className="shrink-0 text-[var(--color-success)]" />
                  <span className="shrink-0 font-mono text-[12px] tabular-nums text-[var(--color-fg-subtle)]">#{item.number}</span>
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  {item.labels[0] && (
                    <span className="max-w-[8rem] shrink-0 truncate rounded-full bg-[var(--color-bg-muted)] px-1.5 text-[10.5px] leading-[18px] text-[var(--color-fg-muted)]">{item.labels[0]}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {mentionOpen && mention && (
        <div className="absolute inset-x-2 bottom-full z-20 mb-2 overflow-hidden rounded-[14px] bg-[var(--color-surface)] p-1 shadow-[var(--shadow-lg)]" data-work-mentions>
          {!mention.query.trim() ? (
            <p className="px-2.5 py-2 text-[12.5px] text-[var(--color-fg-subtle)]">{t('mentions.hint')}</p>
          ) : mentionPaths === null ? (
            <p className="flex items-center gap-2 px-2.5 py-2 text-[12.5px] text-[var(--color-fg-subtle)]"><Loader2 size={12} aria-hidden className="animate-spin" />{t('mentions.searching')}</p>
          ) : mentionPaths.length === 0 ? (
            <p className="px-2.5 py-2 text-[12.5px] text-[var(--color-fg-subtle)]">{t('mentions.empty')}</p>
          ) : (
            <ul id={mentionListId} role="listbox" aria-label={t('mentions.label')}>
              {mentionPaths.map((path, index) => {
                const slash = path.lastIndexOf('/')
                return (
                  <li key={path} id={`${mentionListId}-${index}`} role="option" aria-selected={index === matchIndex}
                    onMouseDown={(event) => { event.preventDefault(); pickMention(path) }}
                    onMouseEnter={() => setMatchIndex(index)}
                    className={cn('flex min-w-0 cursor-pointer items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-[13px]',
                      index === matchIndex ? 'bg-[var(--color-bg-muted)] text-[var(--color-fg)]' : 'text-[var(--color-fg-muted)]')}>
                    <FileText size={14} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
                    <span className="shrink-0 truncate font-medium">{path.slice(slash + 1)}</span>
                    {slash > 0 && <span className="min-w-0 truncate text-[12px] text-[var(--color-fg-subtle)]" dir="rtl"><bdi>{path.slice(0, slash)}</bdi></span>}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
      <textarea
        ref={ref}
        rows={1}
        value={value}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-label={placeholder}
        disabled={disabled}
        onChange={(event) => {
          setValue(event.target.value)
          trackMention(event.target.value, event.target.selectionStart)
          trackIssue(event.target.value, event.target.selectionStart)
        }}
        onSelect={(event) => {
          trackMention(event.currentTarget.value, event.currentTarget.selectionStart)
          trackIssue(event.currentTarget.value, event.currentTarget.selectionStart)
        }}
        onBlur={() => { setMention(null); setIssue(null) }}
        aria-autocomplete={searchFiles || commands?.length || searchIssues ? 'list' : undefined}
        aria-controls={mentionOpen ? mentionListId : issueOpen ? issueListId : commandOpen ? commandListId : undefined}
        aria-activedescendant={mentionOpen && mentionPaths?.length ? `${mentionListId}-${matchIndex}`
          : issueOpen && issueItems.length ? `${issueListId}-${Math.min(issueIndex, issueItems.length - 1)}`
          : commandOpen ? `${commandListId}-${commandMatches.indexOf(commandActive)}` : undefined}
        onPaste={(event) => {
          const images = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith('image/'))
          if (!images.length) return
          void addFiles(images)
          if (!event.clipboardData.getData('text/plain')) event.preventDefault()
        }}
        onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={() => { composing.current = false }}
        onKeyDown={(event) => {
          if (commandOpen && !composing.current && !event.nativeEvent.isComposing) {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setCommandsDismissed(value); return }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const step = event.key === 'ArrowDown' ? 1 : -1
              setCommandIndex((index) => (Math.min(index, commandMatches.length - 1) + step + commandMatches.length) % commandMatches.length)
              return
            }
            // A command typed out in full sends on Enter; otherwise Enter or Tab completes it.
            if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && commandActive.name !== commandQuery)) {
              event.preventDefault()
              pickCommand(commandActive)
              return
            }
          }
          if (mentionOpen && !composing.current && !event.nativeEvent.isComposing) {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setMention(null); return }
            if (mentionPaths?.length) {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const step = event.key === 'ArrowDown' ? 1 : -1
                setMatchIndex((index) => (index + step + mentionPaths.length) % mentionPaths.length)
                return
              }
              if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
                event.preventDefault()
                pickMention(mentionPaths[Math.min(matchIndex, mentionPaths.length - 1)])
                return
              }
            }
          }
          if (issueOpen && !composing.current && !event.nativeEvent.isComposing) {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setIssue(null); return }
            if (issueItems.length) {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const step = event.key === 'ArrowDown' ? 1 : -1
                setIssueIndex((index) => (Math.min(index, issueItems.length - 1) + step + issueItems.length) % issueItems.length)
                return
              }
              if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
                event.preventDefault()
                pickIssue(issueItems[Math.min(issueIndex, issueItems.length - 1)].number)
                return
              }
            }
          }
          if (event.key !== 'Enter' || event.shiftKey || composing.current || event.nativeEvent.isComposing) return
          event.preventDefault()
          void submit()
        }}
        className="relative z-[2] block max-h-60 min-h-20 w-full resize-none bg-transparent px-4 pb-1.5 pt-3.5 text-[length:var(--text-chat-body)] leading-relaxed text-[var(--color-fg)] outline-none placeholder:text-[var(--color-fg-subtle)] disabled:cursor-not-allowed"
      />
      {voice.preview && <p data-work-voice-preview className="relative z-[2] max-h-24 overflow-y-auto px-4 pb-2 text-[length:var(--text-chat-body)] leading-relaxed text-[var(--color-fg-muted)] whitespace-pre-wrap break-words">{voice.preview}</p>}
      <div className="relative z-[2] flex min-w-0 items-center gap-1 px-2 pb-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none">
          <input ref={fileInput} type="file" accept={IMAGE_TYPES.join(',')} multiple hidden onChange={(event) => {
            void addFiles(Array.from(event.target.files ?? []))
            event.target.value = ''
          }} />
          {__AIVORY_DESKTOP_AGENT__ && (
            <WorkAddMenu disabled={disabled}
              images={allowImages ? { onPick: () => fileInput.current?.click(), disabled: attachDisabled, busy: reading } : undefined}
              files={allowFiles ? { onPick: () => void pickFiles(), disabled: fileDisabled } : undefined}
              connectors={connectors}
              onUseSkill={acceptsInput ? useSkill : undefined} />
          )}
          {leading}
        </div>
        <div className="flex min-w-0 max-w-[70%] shrink-0 items-center gap-0.5 pl-1">
          {trailing}
          {voice.allowed && acceptsInput && (
            <Tooltip content={voiceLabel}>
              <button type="button" aria-label={voice.phase === 'connecting' ? t('voice.stop') : voiceLabel}
                aria-pressed={voice.active} aria-busy={voice.phase === 'connecting' || voice.phase === 'transcribing' || undefined}
                disabled={!voice.available || sending || voice.phase === 'transcribing'} data-work-action="voice"
                onClick={() => void voice.toggle()}
                className="interactive inline-flex size-9 shrink-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] enabled:hover:opacity-90 disabled:opacity-50 max-sm:size-11">
                <span className={cn('inline-flex size-8 items-center justify-center rounded-full',
                  voice.phase === 'recording' ? 'bg-[var(--color-danger-soft)] text-[var(--color-danger)]'
                    : voice.phase === 'connecting' ? 'bg-[var(--color-secondary-soft)] text-[var(--color-secondary)]'
                      : 'bg-[var(--color-tool-idle)] text-[var(--color-fg-muted)]')}>
                  {voice.phase === 'transcribing' ? <Loader2 size={15} aria-hidden className="animate-spin motion-reduce:animate-none" />
                    : <AudioWaveform size={16} strokeWidth={2.1} aria-hidden className={cn(voice.active && 'animate-[streaming-pulse_1600ms_ease-in-out_infinite] motion-reduce:animate-none')} />}
                </span>
              </button>
            </Tooltip>
          )}
          {queueing && hasDraft && (
            <Tooltip content={t('session.queueHint')}>
              <button type="button" aria-label={t('session.queue')} data-work-action="queue"
                className="interactive inline-flex size-9 shrink-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] enabled:hover:opacity-90 disabled:opacity-50 max-sm:size-11"
                disabled={!canSend} onClick={() => void submit()}>
                <span className="inline-flex size-8 items-center justify-center rounded-full bg-[var(--color-tool-idle)] text-[var(--color-fg)] animate-[action-swap_160ms_var(--ease-out)]">
                  {sending ? <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <ArrowUp size={15} aria-hidden />}
                </span>
              </button>
            </Tooltip>
          )}
          <Tooltip key={running ? 'stop' : 'send'} content={actionLabel}>
            <button type="button" aria-label={actionLabel} data-work-action={running ? 'stop' : 'send'}
              className="interactive inline-flex size-9 shrink-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] enabled:hover:opacity-90 max-sm:size-11"
              disabled={!running && !canSend} onClick={running ? onStop : () => void submit()}>
              <span className={cn('inline-flex size-8 items-center justify-center rounded-full animate-[action-swap_160ms_var(--ease-out)]',
                running || canSend ? 'bg-[var(--color-fg)] text-[var(--color-fg-inverted)]' : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-subtle)]')}>
                {running ? <StopCircle size={15} aria-hidden /> : sending ? <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <ArrowUp size={15} aria-hidden />}
              </span>
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  )
}

const compactNumber = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })

/** How full the model's context is, as a small ring beside the model picker; opens a compaction action. */
export function ContextMeter({ percent, tokens, contextWindow, limit, onCompact, onHandoff, disabled }: {
  /** Of `limit` when one applies, else of the context window. */
  percent: number | null | undefined
  tokens?: number | null
  contextWindow?: number
  /** The member's automatic compaction limit, when it is below the model's window. */
  limit?: number | null
  /** Summarizes earlier conversation to free context. */
  onCompact?: () => void
  /** Continues in a new task from a summary written for the next goal. */
  onHandoff?: () => void
  disabled?: boolean
}) {
  const { t } = useTranslation('work')
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return null
  const value = Math.max(0, Math.min(100, percent))
  const radius = 6.5
  const length = 2 * Math.PI * radius
  const tone = value >= 90 ? 'var(--color-danger)' : value >= 75 ? 'var(--color-warning)' : 'var(--color-fg-muted)'
  const label = t('session.context', { percent: Math.round(value) })
  const ring = (
    <>
      <svg width="17" height="17" viewBox="0 0 17 17" aria-hidden className="-rotate-90">
        <circle cx="8.5" cy="8.5" r={radius} fill="none" strokeWidth="2" stroke="var(--color-border-strong)" opacity="0.7" />
        <circle cx="8.5" cy="8.5" r={radius} fill="none" strokeWidth="2" stroke={tone} strokeLinecap="round"
          strokeDasharray={`${(value / 100) * length} ${length}`} />
      </svg>
      <span aria-hidden className="max-sm:hidden">{Math.round(value)}%</span>
    </>
  )
  const meter = 'inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-[8px] px-1.5 text-[11.5px] font-medium tabular-nums text-[var(--color-fg-subtle)] hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]'
  if (!onCompact) {
    return (
      <Tooltip content={label}>
        <span role="img" aria-label={label} tabIndex={0} className={meter}>{ring}</span>
      </Tooltip>
    )
  }
  const total = limit || contextWindow
  const usage = typeof tokens === 'number' && total
    ? t('session.contextTokens', { used: compactNumber.format(tokens), total: compactNumber.format(total) })
    : null
  const limitNote = limit && contextWindow
    ? t('session.contextLimit', { limit: formatContextWindow(limit), max: formatContextWindow(contextWindow) })
    : null
  return (
    <DropdownMenu>
      <Tooltip content={label}>
        <DropdownMenuTrigger aria-label={label} className={cn(meter, 'interactive data-[state=open]:bg-[var(--color-bg-muted)]')}>{ring}</DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent side="top" align="end" collisionPadding={12} className="w-[17rem] max-w-[calc(100vw-2rem)]">
        <div className="px-2 pb-2 pt-1.5">
          <p className="text-[13px] font-medium text-[var(--color-fg)]">{label}</p>
          {usage && <p className="mt-0.5 text-[12px] tabular-nums text-[var(--color-fg-muted)]">{usage}</p>}
          {limitNote && <p className="mt-0.5 text-[12px] tabular-nums text-[var(--color-fg-muted)]" data-work-context-limit>{limitNote}</p>}
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--color-bg-muted)]">
            <div className="h-full rounded-full" style={{ width: `${value}%`, background: tone }} />
          </div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={disabled} onSelect={onCompact} className="items-start py-2">
          <Minimize2 size={14} aria-hidden className="mt-0.5 shrink-0 text-[var(--color-fg-muted)]" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-[13px] font-medium">{t('session.compact')}</span>
            <span className="text-pretty text-[12px] leading-snug text-[var(--color-fg-muted)]">{t('session.compactHint')}</span>
          </span>
        </DropdownMenuItem>
        {onHandoff && (
          <DropdownMenuItem disabled={disabled} onSelect={onHandoff} className="items-start py-2" data-work-context-handoff>
            <Send size={14} aria-hidden className="mt-0.5 shrink-0 text-[var(--color-fg-muted)]" />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-[13px] font-medium">{t('handoff.title')}</span>
              <span className="text-pretty text-[12px] leading-snug text-[var(--color-fg-muted)]">{t('handoff.menuHint')}</span>
            </span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Messages sent while the agent works, docked above the composer until the agent reads them. */
export function QueuedMessages({ items, idle = false, onWithdraw }: { items: string[]; idle?: boolean; onWithdraw?: () => void }) {
  const { t } = useTranslation('work')
  if (!items.length) return null
  const shown = items.slice(0, 3)
  return (
    <section aria-label={t('session.queued', { count: items.length })} data-work-queue
      className="rounded-[16px] bg-[var(--color-bg-muted)] px-3 py-2">
      <div className="flex items-center gap-2">
        <Clock size={13} aria-hidden className="shrink-0 text-[var(--color-fg-muted)]" />
        <p className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--color-fg-muted)]">
          <span className="font-medium text-[var(--color-fg)]">{t('session.queued', { count: items.length })}</span>
          <span className="max-sm:hidden"> · {t(idle ? 'session.queuedIdleHint' : 'session.queuedHint')}</span>
        </p>
        {onWithdraw && (
          <button type="button" onClick={onWithdraw}
            className="interactive inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium text-[var(--color-fg-muted)] hover:bg-[var(--color-surface)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
            <Undo2 size={12} aria-hidden />{t('session.withdraw')}
          </button>
        )}
      </div>
      <ul className="mt-1 flex flex-col gap-1 pl-[21px]">
        {shown.map((item, index) => (
          <li key={index} className="truncate text-[13px] leading-6 text-[var(--color-fg)]">{item || t('session.imagePlaceholder')}</li>
        ))}
        {items.length > shown.length && <li className="text-[12px] text-[var(--color-fg-subtle)]">{t('session.queuedMore', { count: items.length - shown.length })}</li>}
      </ul>
    </section>
  )
}

interface ModelPickerProps {
  models: WorkModel[]
  value: Pick<WorkModel, 'provider' | 'id'> | null
  onChange: (model: WorkModel) => void
  disabled?: boolean
  /** Display names by provider id. */
  providerNames?: Record<string, string>
}

/** Model choice grouped by provider. */
export function ModelPicker({ models, value, onChange, disabled, providerNames }: ModelPickerProps) {
  const { t } = useTranslation('work')
  const account = useWorkAccount()
  if (models.length === 0) return null
  const groups = new Map<string, WorkModel[]>()
  for (const model of models) groups.set(model.provider, [...(groups.get(model.provider) ?? []), model])
  const selected = models.find((model) => modelKey(model) === modelKey(value))
  const accountOf = (model: WorkModel | undefined) => model && isAccountModel(model) ? account.byId.get(model.id) : undefined
  const groupName = (provider: string) => provider === ACCOUNT_PROVIDER ? t('account.group') : providerNames?.[provider] ?? provider
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={t('session.model')} disabled={disabled} className={PICKER}>
        <ModelIcon icon={accountOf(selected)?.icon} size={16} />
        <span className="min-w-0 truncate">{selected?.name ?? t('session.chooseModel')}</span>
        <ChevronDown size={13} aria-hidden className="ml-auto shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" collisionPadding={12} className="w-[19rem] max-w-[calc(100vw-1.5rem)] overscroll-contain"
        style={{ maxHeight: 'min(26rem, var(--radix-popper-available-height))', overflowY: 'auto' }} data-work-model-menu>
        <DropdownMenuRadioGroup value={modelKey(selected)} onValueChange={(key) => {
          const model = models.find((item) => modelKey(item) === key)
          if (model) onChange(model)
        }}>
          {[...groups.entries()].map(([provider, items]) => (
            <div key={provider} role="group" aria-label={groupName(provider)} data-work-model-group={provider}>
              <DropdownMenuLabel className="flex items-center gap-1.5">
                <span className="truncate">{groupName(provider)}</span>
                {provider === ACCOUNT_PROVIDER && <span className="rounded-full bg-[var(--color-accent-soft)] px-1.5 text-[10.5px] font-medium leading-4 text-[var(--color-accent)]">{t('account.default')}</span>}
              </DropdownMenuLabel>
              {items.map((model) => {
                const priced = accountOf(model)
                return (
                  <DropdownMenuRadioItem key={modelKey(model)} value={modelKey(model)} className="py-1.5">
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      {priced && <ModelIcon icon={priced.icon} size={16} className="shrink-0" />}
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="min-w-0 truncate">{model.name}</span>
                          {model.reasoning && <Brain size={12} aria-label={t('session.reasoning')} className="shrink-0 text-[var(--color-fg-subtle)]" />}
                        </span>
                        <ModelMeta contextWindow={priced?.context_window || model.contextWindow} account={priced} />
                      </span>
                    </span>
                  </DropdownMenuRadioItem>
                )
              })}
            </div>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface ThinkingPickerProps {
  levels: WorkThinkingLevel[]
  value: WorkThinkingLevel | null
  onChange: (level: WorkThinkingLevel) => void
  disabled?: boolean
}

export function ThinkingPicker({ levels, value, onChange, disabled }: ThinkingPickerProps) {
  const { t } = useTranslation('work')
  if (levels.length <= 1) return null
  const off = !value || value === 'off'
  return (
    <DropdownMenu>
      <Tooltip content={t('session.thinkingLevel')}>
        <DropdownMenuTrigger aria-label={t('session.thinkingLevel')} disabled={disabled} className={cn(PICKER, 'px-2')}>
          <Brain size={14} aria-hidden className={cn('shrink-0', !off && 'text-[var(--color-accent)]')} />
          <span className="min-w-0 truncate max-sm:hidden">{value ? t(`session.thinkingLevels.${value}`) : t('session.thinkingLevel')}</span>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent side="top" align="end" className="min-w-[10rem]">
        <DropdownMenuLabel>{t('session.thinkingLevel')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value ?? undefined} onValueChange={(level) => onChange(level as WorkThinkingLevel)}>
          {levels.map((level) => (
            <DropdownMenuRadioItem key={level} value={level}>{t(`session.thinkingLevels.${level}`)}</DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export interface WorkspaceOption { path: string; name: string; exists: boolean }

/** The folder a new task runs in, as a composer chip. */
export function FolderChip({ current, workspaces, onSelect, onPick, disabled }: {
  current: { path: string; name: string } | null
  workspaces: WorkspaceOption[]
  onSelect: (path: string | null) => void
  onPick: () => void
  disabled?: boolean
}) {
  const { t } = useTranslation('work')
  const recent = workspaces.filter((workspace) => workspace.exists)
  return (
    <DropdownMenu>
      <Tooltip content={current?.path ?? t('home.noWorkspaceHint')}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button type="button" aria-label={t('home.chooseWorkspace')}
            className={cn(COMPOSER_CHIP, current
              ? 'bg-[var(--color-tool-selection-soft)] text-[var(--color-tool-selection-text)] hover:bg-[var(--color-tool-selection)]/15'
              : 'bg-[var(--color-tool-idle)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]')}>
            {current ? <FolderOpen size={14} aria-hidden className="shrink-0" /> : <Folder size={14} aria-hidden className="shrink-0" />}
            <span className="min-w-0 truncate">{current?.name ?? t('home.noWorkspace')}</span>
            <ChevronDown size={12} aria-hidden className="shrink-0 opacity-70" />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent side="top" align="start" collisionPadding={12} className="w-[20rem] max-w-[calc(100vw-2rem)]">
        <DropdownMenuItem onSelect={() => onSelect(null)}>
          <Folder size={14} aria-hidden />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{t('home.noWorkspace')}</span>
            <span className="truncate text-[12px] text-[var(--color-fg-subtle)]">{t('home.noWorkspaceHint')}</span>
          </span>
          {!current && <Check size={14} aria-hidden className="shrink-0" />}
        </DropdownMenuItem>
        {recent.length > 0 && <DropdownMenuLabel>{t('home.recentWorkspaces')}</DropdownMenuLabel>}
        <div className="max-h-64 overflow-y-auto">
          {recent.map((workspace) => (
            <DropdownMenuItem key={workspace.path} onSelect={() => onSelect(workspace.path)}>
              <FolderOpen size={14} aria-hidden />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{workspace.name}</span>
                <span className="truncate text-[12px] text-[var(--color-fg-subtle)]" dir="rtl"><bdi>{workspace.path}</bdi></span>
              </span>
              {workspace.path === current?.path && <Check size={14} aria-hidden className="shrink-0" />}
            </DropdownMenuItem>
          ))}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onPick}>
          <Plus size={14} aria-hidden />
          {t(recent.length ? 'home.otherWorkspace' : 'home.chooseWorkspace')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
