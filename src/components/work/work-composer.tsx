import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, Brain, ChevronDown, KeyRound, Loader2, Paperclip, StopCircle } from '@/components/icons'
import { AttachmentChip } from '@/components/chat/composer-attachment-chip'
import { ModelIcon } from '@/components/chat/model-icon'
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip } from '@/components/ui/tooltip'
import type { WorkImage, WorkModel, WorkThinkingLevel } from '@/lib/desktop-agent'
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

const PICKER = cn(
  'inline-flex h-8 w-auto min-w-0 max-w-full shrink items-center gap-1.5 rounded-[8px] px-2.5',
  'text-[13px] font-medium text-[var(--color-fg-muted)] interactive hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]',
  'focus-visible:outline-none focus-visible:bg-[var(--color-bg-muted)] focus-visible:text-[var(--color-fg)] disabled:pointer-events-none disabled:opacity-70',
)

interface WorkComposerProps {
  placeholder: string
  running?: boolean
  disabled?: boolean
  autoFocus?: boolean
  /** Resolves true when the text was accepted; the draft is kept otherwise. */
  onSubmit: (text: string, images: WorkImage[]) => Promise<boolean>
  onStop?: () => void
  accessories?: ReactNode
}

export function WorkComposer({ placeholder, running = false, disabled = false, autoFocus = false, onSubmit, onStop, accessories }: WorkComposerProps) {
  const { t } = useTranslation('work')
  const [value, setValue] = useState('')
  const [sending, setSending] = useState(false)
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [reading, setReading] = useState(false)
  const readingRef = useRef(false)
  const fileInput = useRef<HTMLInputElement>(null)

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
  const ref = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)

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

  return (
    <div
      data-work-composer
      onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
      onDrop={(event) => {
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
        className="block max-h-60 min-h-[3rem] w-full resize-none bg-transparent px-4 pb-1.5 pt-3.5 text-[length:var(--text-chat-body)] leading-relaxed text-[var(--color-fg)] outline-none placeholder:text-[var(--color-fg-subtle)]"
      />
      <div className="flex items-center gap-2 px-2 pb-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
          <input ref={fileInput} type="file" accept={IMAGE_TYPES.join(',')} multiple hidden onChange={(event) => {
            void addFiles(Array.from(event.target.files ?? []))
            event.target.value = ''
          }} />
          <Tooltip content={t('attachments.add')}>
            <button type="button" aria-label={t('attachments.add')}
              className="interactive inline-flex size-8 items-center justify-center rounded-[8px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:opacity-40"
              disabled={disabled || running || sending || reading || attachments.length >= MAX_IMAGES}
              onClick={() => fileInput.current?.click()}><Paperclip size={15} aria-hidden /></button>
          </Tooltip>
          {accessories}
        </div>
        <Tooltip key={running ? 'stop' : 'send'} content={t(running ? 'session.stop' : 'session.send')}>
          <button type="button" aria-label={t(running ? 'session.stop' : 'session.send')}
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
      <button type="button" onClick={onConfigure} className={cn(PICKER, 'text-[var(--color-accent)]')}>
        <KeyRound size={14} aria-hidden />
        {t('home.configureModels')}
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
      <DropdownMenuContent side="top" align="start" collisionPadding={12} className="overscroll-contain"
        style={{ maxHeight: 'min(22rem, var(--radix-popper-available-height))', overflowY: 'auto' }}>
        <DropdownMenuRadioGroup value={modelKey(selected)} onValueChange={(key) => {
          const model = models.find((item) => modelKey(item) === key)
          if (model) onChange(model)
        }}>
          {[...groups.entries()].map(([provider, items]) => (
            <div key={provider} role="group" aria-label={provider}>
              <DropdownMenuLabel>{provider}</DropdownMenuLabel>
              {items.map((model) => (
                <DropdownMenuRadioItem key={modelKey(model)} value={modelKey(model)}>{model.name}</DropdownMenuRadioItem>
              ))}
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
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={t('session.thinkingLevel')} disabled={disabled} className={PICKER}>
        <Brain size={14} aria-hidden className="shrink-0" />
        <span className="min-w-0 truncate">{value ? t(`session.thinkingLevels.${value}`) : t('session.thinkingLevel')}</span>
        <ChevronDown size={13} aria-hidden className="ml-auto shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start">
        <DropdownMenuRadioGroup value={value ?? undefined} onValueChange={(level) => onChange(level as WorkThinkingLevel)}>
          {levels.map((level) => (
            <DropdownMenuRadioItem key={level} value={level}>{t(`session.thinkingLevels.${level}`)}</DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
