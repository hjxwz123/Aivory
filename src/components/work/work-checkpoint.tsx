import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, History, Loader2, Undo2 } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { WorkFileChange, WorkMessage } from '@/lib/desktop-agent'
import { fileIconFor } from '@/lib/file-icon'
import { cn } from '@/lib/utils'
import { fileName } from './work-format'
import { WorkPathLabel } from './work-ui'

const STATUS_TONE: Record<WorkFileChange['status'], string> = {
  added: 'bg-[var(--color-danger-soft)] text-[var(--color-danger)]',
  modified: 'bg-[var(--color-warning-soft)] text-[var(--color-fg-muted)]',
  deleted: 'bg-[var(--color-success-soft)] text-[var(--color-success)]',
}

function FileList({ files, total, rewind }: { files: WorkFileChange[]; total: number; rewind: boolean }) {
  const { t } = useTranslation('work')
  return (
    <ul data-work-rewind-files className={cn('flex flex-col gap-px p-1.5',
      rewind ? 'rounded-[16px] bg-[var(--color-bg-muted)]' : 'rounded-[14px] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]')}>
      {files.map((file) => {
        const Icon = fileIconFor(fileName(file.path))
        return (
          <li key={file.path} className="flex min-w-0 items-center gap-2 rounded-[10px] px-2 py-1.5">
            <Icon size={14} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
            <WorkPathLabel path={file.path} />
            <span className={cn('ml-auto inline-flex h-5 shrink-0 items-center rounded-full px-2 text-[11px] font-medium', rewind ? STATUS_TONE[file.status] : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]')}>
              {t(rewind ? `rewind.action.${file.status}` : `rewind.status.${file.status}`)}
            </span>
          </li>
        )
      })}
      {total > files.length && <li className="px-2 py-1.5 text-[12px] text-[var(--color-fg-subtle)]">{t('rewind.more', { count: total - files.length })}</li>}
    </ul>
  )
}

/**
 * Confirms putting the folder's files back as they were before a message,
 * listing what would change. The conversation stays as it is.
 */
export function WorkRewindDialog({ open, onOpenChange, load, onConfirm }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  load: () => Promise<{ files: WorkFileChange[]; total: number }>
  onConfirm: () => Promise<void>
}) {
  const { t } = useTranslation('work')
  const [preview, setPreview] = useState<{ files: WorkFileChange[]; total: number } | { error: string } | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    let alive = true
    setPreview(null)
    load().then(
      (value) => { if (alive) setPreview(value) },
      (error: unknown) => { if (alive) setPreview({ error: error instanceof Error ? error.message : String(error) }) },
    )
    return () => { alive = false }
  }, [open, load])
  const ready = preview && !('error' in preview) ? preview : null
  const confirm = async () => {
    if (busy || !ready?.total) return
    setBusy(true)
    try {
      await onConfirm()
      onOpenChange(false)
    } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next) }}>
      <DialogContent size="md" data-work-rewind-dialog>
        <DialogHeader>
          <DialogTitle>{t('rewind.title')}</DialogTitle>
          <DialogDescription>{t('rewind.body')}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-2.5">
          {preview === null ? (
            <p className="flex items-center gap-2 rounded-[16px] bg-[var(--color-bg-muted)] px-3 py-3 text-[13px] text-[var(--color-fg-muted)]">
              <Loader2 size={14} aria-hidden className="animate-spin" />{t('rewind.loading')}
            </p>
          ) : 'error' in preview ? (
            <p role="alert" className="rounded-[16px] bg-[var(--color-danger-soft)] px-3 py-3 text-[13px] text-[var(--color-danger)]">{preview.error}</p>
          ) : preview.total === 0 ? (
            <p className="rounded-[16px] bg-[var(--color-bg-muted)] px-3 py-3 text-[13px] text-[var(--color-fg-muted)]">{t('rewind.nothing')}</p>
          ) : (
            <>
              <p className="text-[12.5px] font-medium text-[var(--color-fg-muted)]">{t('rewind.count', { count: preview.total })}</p>
              <div className="max-h-[46vh] overflow-y-auto overscroll-contain scrollbar-thin">
                <FileList files={preview.files} total={preview.total} rewind />
              </div>
            </>
          )}
          <p className="text-[12px] leading-snug text-[var(--color-fg-subtle)]">{t('rewind.note')}</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>{t('rewind.cancel')}</Button>
          <Button disabled={!ready?.total} loading={busy} onClick={() => void confirm()} data-work-rewind-confirm>
            <History size={14} aria-hidden />{t('rewind.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** In the transcript: files were put back as they were (or that was undone). */
export function WorkRestoreNotice({ message, disabled, onUndo }: {
  message: WorkMessage
  disabled: boolean
  onUndo?: (entryId: string) => Promise<void>
}) {
  const { t } = useTranslation('work')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const restore = message.restore
  if (!restore) return null
  const undo = async () => {
    if (busy || !onUndo) return
    setBusy(true)
    try { await onUndo(message.id) } finally { setBusy(false) }
  }
  return (
    <section data-work-restore={restore.undo ? 'undo' : restore.undone ? 'undone' : 'restore'} aria-label={t('rewind.notice')}
      className="w-full max-w-[36rem] rounded-[18px] bg-[var(--color-bg-muted)] p-1">
      <div className="flex min-h-9 min-w-0 items-center gap-1 pl-1">
        <button type="button" aria-expanded={open} disabled={!restore.files.length} onClick={() => setOpen((value) => !value)}
          className="interactive flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-[12px] px-1.5 text-left enabled:hover:bg-[var(--color-tool-idle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
          {restore.undo ? <Undo2 size={14} aria-hidden className="shrink-0 text-[var(--color-fg-muted)]" /> : <History size={14} aria-hidden className="shrink-0 text-[var(--color-accent)]" />}
          <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--color-fg)]">
            {t(restore.undo ? 'rewind.undoneNotice' : 'rewind.restoredNotice', { count: restore.total })}
          </span>
          {restore.undone && <span className="shrink-0 text-[11.5px] text-[var(--color-fg-subtle)]">{t('rewind.wasUndone')}</span>}
          {restore.files.length > 0 && <ChevronRight size={13} aria-hidden className={cn('shrink-0 text-[var(--color-fg-faint)] transition-transform duration-150', open && 'rotate-90')} />}
        </button>
        {!restore.undo && !restore.undone && onUndo && (
          <Button size="xs" variant="ghost" disabled={disabled || busy} loading={busy} onClick={() => void undo()} data-work-restore-undo>
            <Undo2 size={12} aria-hidden />{t('rewind.undo')}
          </Button>
        )}
      </div>
      {open && <div className="mt-0.5"><FileList files={restore.files} total={restore.total} rewind={false} /></div>}
    </section>
  )
}
