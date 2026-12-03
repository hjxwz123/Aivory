import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, Brain, Cpu, KeyRound, Paperclip, Square, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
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

const PILL = 'h-8 w-auto max-w-[16rem] gap-1.5 rounded-[8px] border-transparent bg-transparent px-2.5 text-[12.5px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus:bg-[var(--color-bg-muted)]'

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
      className="rounded-[16px] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-sm)] transition-colors focus-within:border-[var(--color-border-strong)]"
    >
      {attachments.length > 0 && <ul className="flex flex-wrap gap-2 px-3 pt-3">
        {attachments.map((item) => <li key={item.id} className="relative">
          <img className="size-14 rounded-lg border border-[var(--color-border)] object-cover" src={`data:${item.mimeType};base64,${item.data}`} alt={item.name} />
          <button type="button" disabled={sending} aria-label={t('attachments.remove', { name: item.name })}
            className="absolute -right-1 -top-1 rounded-full bg-[var(--color-surface-raised)] p-0.5 shadow-sm"
            onClick={() => setAttachments((items) => items.filter(({ id }) => id !== item.id))}><X size={13} /></button>
        </li>)}
      </ul>}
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
        className="block max-h-60 min-h-[3rem] w-full resize-none bg-transparent px-4 pb-1.5 pt-3.5 text-[15px] leading-6 text-[var(--color-fg)] outline-none placeholder:text-[var(--color-fg-subtle)]"
      />
      <div className="flex items-center gap-2 px-2 pb-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
          <input ref={fileInput} type="file" accept={IMAGE_TYPES.join(',')} multiple hidden onChange={(event) => {
            void addFiles(Array.from(event.target.files ?? []))
            event.target.value = ''
          }} />
          <Button size="icon" variant="ghost" aria-label={t('attachments.add')} title={t('attachments.add')}
            disabled={disabled || running || sending || reading || attachments.length >= MAX_IMAGES}
            onClick={() => fileInput.current?.click()}><Paperclip size={15} /></Button>
          {accessories}
        </div>
        {running ? (
          <Button variant="secondary" size="icon" aria-label={t('session.stop')} title={t('session.stop')} onClick={onStop} className="rounded-full">
            <Square size={12} aria-hidden className="fill-current" />
          </Button>
        ) : (
          <Button size="icon" aria-label={t('session.send')} title={t('session.send')} disabled={!canSend} loading={sending} onClick={() => void submit()} className="rounded-full">
            <ArrowUp size={16} aria-hidden />
          </Button>
        )}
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
      <button type="button" onClick={onConfigure} className={cn('inline-flex items-center', PILL, 'text-[var(--color-accent)]')}>
        <KeyRound size={14} aria-hidden />
        {t('home.configureModels')}
      </button>
    )
  }
  const groups = new Map<string, WorkModel[]>()
  for (const model of models) groups.set(model.provider, [...(groups.get(model.provider) ?? []), model])
  const selected = models.find((model) => modelKey(model) === modelKey(value))
  return (
    <Select
      value={selected ? modelKey(selected) : undefined}
      onValueChange={(key) => {
        const model = models.find((item) => modelKey(item) === key)
        if (model) onChange(model)
      }}
      disabled={disabled}
    >
      <SelectTrigger aria-label={t('session.model')} className={PILL}>
        <Cpu size={14} aria-hidden className="shrink-0" />
        <SelectValue placeholder={t('session.chooseModel')}>{selected?.name}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {[...groups.entries()].map(([provider, items]) => (
          <SelectGroup key={provider}>
            <SelectLabel>{provider}</SelectLabel>
            {items.map((model) => (
              <SelectItem key={modelKey(model)} value={modelKey(model)}>{model.name}</SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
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
    <Select value={value ?? undefined} onValueChange={(level) => onChange(level as WorkThinkingLevel)} disabled={disabled}>
      <SelectTrigger aria-label={t('session.thinkingLevel')} className={PILL}>
        <Brain size={14} aria-hidden className="shrink-0" />
        <SelectValue placeholder={t('session.thinkingLevel')}>{value ? t(`session.thinkingLevels.${value}`) : null}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {levels.map((level) => (
          <SelectItem key={level} value={level}>{t(`session.thinkingLevels.${level}`)}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
