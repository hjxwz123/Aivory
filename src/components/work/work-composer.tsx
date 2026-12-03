import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, Brain, Check, ChevronDown, Folder, FolderOpen, KeyRound, Loader2, Paperclip, Plus, StopCircle } from '@/components/icons'
import { AttachmentChip } from '@/components/chat/composer-attachment-chip'
import { ModelIcon } from '@/components/chat/model-icon'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip } from '@/components/ui/tooltip'
import type { WorkImage, WorkModel, WorkThinkingLevel } from '@/lib/desktop-agent'
import { COMPOSER_CHIP } from './work-format'
import { modelKey } from './work-model'
import { toast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_TOTAL_BYTES = 20 * 1024 * 1024
const MAX_IMAGES = 10

type Attachment = WorkImage & { id: string; name: string; size: number }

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
  /** Resolves true when the text was accepted; the draft is kept otherwise. */
  onSubmit: (text: string, images: WorkImage[]) => Promise<boolean>
  onStop?: () => void
  /** Chips after the attach button (folder, permission). */
  leading?: ReactNode
  /** Controls pinned beside the send button (context, thinking, model). */
  trailing?: ReactNode
  /** Replaces the draft, e.g. from a suggestion; change `key` to apply again. */
  prefill?: { text: string; key: number }
}

export function WorkComposer({ placeholder, running = false, disabled = false, autoFocus = false, onSubmit, onStop, leading, trailing, prefill }: WorkComposerProps) {
  const { t } = useTranslation('work')
  const [value, setValue] = useState('')
  const [sending, setSending] = useState(false)
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [reading, setReading] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const readingRef = useRef(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const ref = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const dragDepth = useRef(0)

  useEffect(() => {
    if (!prefill) return
    setValue(prefill.text)
    requestAnimationFrame(() => {
      const node = ref.current
      if (!node) return
      node.focus()
      node.setSelectionRange(node.value.length, node.value.length)
    })
  }, [prefill])

  const addFiles = async (files: File[]) => {
    if (disabled || running || sending || readingRef.current || !files.length) return
    readingRef.current = true
    setReading(true)
    const accepted: Attachment[] = []
    let rejected = false
    let total = attachments.reduce((sum, item) => sum + item.size, 0)
    try {
      for (const file of files) {
        if (!IMAGE_TYPES.includes(file.type) || !file.size || file.size > MAX_IMAGE_BYTES ||
            total + file.size > MAX_TOTAL_BYTES || attachments.length + accepted.length >= MAX_IMAGES) {
          rejected = true
          continue
        }
        try {
          accepted.push({ id: crypto.randomUUID(), name: file.name, size: file.size, mimeType: file.type, data: await readImage(file) })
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

  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    node.style.height = 'auto'
    node.style.height = `${Math.min(node.scrollHeight, 240)}px`
  }, [value])

  const canSend = Boolean(value.trim() || attachments.length) && !disabled && !running && !sending && !reading
  const submit = async () => {
    const text = value.trim()
    if (!canSend) return
    setSending(true)
    try {
      if (await onSubmit(text, attachments.map(({ data, mimeType }) => ({ data, mimeType })))) {
        setValue('')
        setAttachments([])
      }
    } finally {
      setSending(false)
      requestAnimationFrame(() => ref.current?.focus())
    }
  }

  const hasFiles = (event: DragEvent<HTMLDivElement>) => event.dataTransfer.types.includes('Files')
  const actionLabel = t(running ? 'session.stop' : 'session.send')

  return (
    <div
      data-work-composer
      data-drag-over={dragOver ? 'true' : undefined}
      onDragEnter={(event) => {
        if (!hasFiles(event) || disabled || running) return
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
      {attachments.length > 0 && <div className="flex items-stretch gap-1.5 overflow-x-auto px-3 pb-1 pt-2.5 scrollbar-none">
        {attachments.map((item) => <AttachmentChip key={item.id}
          attachment={{ id: item.id, name: item.name, size: item.size, kind: 'image', previewUrl: `data:${item.mimeType};base64,${item.data}` }}
          manyAttachments={attachments.length > 4}
          onRemove={(removed) => { if (!sending) setAttachments((items) => items.filter(({ id }) => id !== removed)) }}
          onRetryIngest={() => {}}
        />)}
      </div>}
      <textarea
        ref={ref}
        rows={1}
        value={value}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-label={placeholder}
        disabled={disabled}
        onChange={(event) => setValue(event.target.value)}
        onPaste={(event) => {
          const images = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith('image/'))
          if (!images.length) return
          void addFiles(images)
          if (!event.clipboardData.getData('text/plain')) event.preventDefault()
        }}
        onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={() => { composing.current = false }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || composing.current || event.nativeEvent.isComposing) return
          event.preventDefault()
          void submit()
        }}
        className="block max-h-60 min-h-[3.25rem] w-full resize-none bg-transparent px-4 pb-1.5 pt-3.5 text-[length:var(--text-chat-body)] leading-relaxed text-[var(--color-fg)] outline-none placeholder:text-[var(--color-fg-subtle)] disabled:cursor-not-allowed"
      />
      <div className="flex min-w-0 items-center gap-1 px-2 pb-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none">
          <input ref={fileInput} type="file" accept={IMAGE_TYPES.join(',')} multiple hidden onChange={(event) => {
            void addFiles(Array.from(event.target.files ?? []))
            event.target.value = ''
          }} />
          <Tooltip content={t('attachments.add')}>
            <button type="button" aria-label={t('attachments.add')}
              className="interactive inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--color-tool-idle)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:pointer-events-none disabled:opacity-40"
              disabled={disabled || running || sending || reading || attachments.length >= MAX_IMAGES}
              onClick={() => fileInput.current?.click()}>
              {reading ? <Loader2 size={15} aria-hidden className="animate-spin" /> : <Paperclip size={15} aria-hidden />}
            </button>
          </Tooltip>
          {leading}
        </div>
        <div className="flex min-w-0 max-w-[70%] shrink-0 items-center gap-0.5 pl-1">
          {trailing}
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

/** How full the model's context is, as a small ring beside the model picker. */
export function ContextMeter({ percent }: { percent: number | null | undefined }) {
  const { t } = useTranslation('work')
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return null
  const value = Math.max(0, Math.min(100, percent))
  const radius = 6.5
  const length = 2 * Math.PI * radius
  const tone = value >= 90 ? 'var(--color-danger)' : value >= 75 ? 'var(--color-warning)' : 'var(--color-fg-muted)'
  const label = t('session.context', { percent: Math.round(value) })
  return (
    <Tooltip content={label}>
      <span role="img" aria-label={label} tabIndex={0}
        className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-[8px] px-1.5 text-[11.5px] font-medium tabular-nums text-[var(--color-fg-subtle)] hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
        <svg width="17" height="17" viewBox="0 0 17 17" aria-hidden className="-rotate-90">
          <circle cx="8.5" cy="8.5" r={radius} fill="none" strokeWidth="2" stroke="var(--color-border-strong)" opacity="0.7" />
          <circle cx="8.5" cy="8.5" r={radius} fill="none" strokeWidth="2" stroke={tone} strokeLinecap="round"
            strokeDasharray={`${(value / 100) * length} ${length}`} />
        </svg>
        <span aria-hidden className="max-sm:hidden">{Math.round(value)}%</span>
      </span>
    </Tooltip>
  )
}

interface ModelPickerProps {
  models: WorkModel[]
  value: Pick<WorkModel, 'provider' | 'id'> | null
  onChange: (model: WorkModel) => void
  onConfigure: () => void
  disabled?: boolean
}

/** Model choice grouped by provider; with no usable model it opens settings. */
export function ModelPicker({ models, value, onChange, onConfigure, disabled }: ModelPickerProps) {
  const { t } = useTranslation('work')
  if (models.length === 0) {
    return (
      <button type="button" onClick={onConfigure} className={cn(PICKER, 'text-[var(--color-accent)] hover:text-[var(--color-accent)]')}>
        <KeyRound size={14} aria-hidden />
        <span className="truncate">{t('home.configureModels')}</span>
      </button>
    )
  }
  const groups = new Map<string, WorkModel[]>()
  for (const model of models) groups.set(model.provider, [...(groups.get(model.provider) ?? []), model])
  const selected = models.find((model) => modelKey(model) === modelKey(value))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={t('session.model')} disabled={disabled} className={PICKER}>
        <ModelIcon size={16} />
        <span className="min-w-0 truncate">{selected?.name ?? t('session.chooseModel')}</span>
        <ChevronDown size={13} aria-hidden className="ml-auto shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" collisionPadding={12} className="min-w-[14rem] overscroll-contain"
        style={{ maxHeight: 'min(24rem, var(--radix-popper-available-height))', overflowY: 'auto' }}>
        <DropdownMenuRadioGroup value={modelKey(selected)} onValueChange={(key) => {
          const model = models.find((item) => modelKey(item) === key)
          if (model) onChange(model)
        }}>
          {[...groups.entries()].map(([provider, items]) => (
            <div key={provider} role="group" aria-label={provider}>
              <DropdownMenuLabel>{provider}</DropdownMenuLabel>
              {items.map((model) => (
                <DropdownMenuRadioItem key={modelKey(model)} value={modelKey(model)}>
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{model.name}</span>
                    {model.reasoning && <Brain size={12} aria-label={t('session.reasoning')} className="shrink-0 text-[var(--color-fg-subtle)]" />}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </div>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onConfigure}>
          <KeyRound size={14} aria-hidden />{t('sidebar.models')}
        </DropdownMenuItem>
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
