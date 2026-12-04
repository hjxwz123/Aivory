import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ChevronRight, FileText, Puzzle, ShieldAlert, ShieldCheck } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toast } from '@/hooks/use-toast'
import type { WorkExtension, WorkTaskExtensions } from '@/lib/desktop-agent'
import { setExtensionTrust } from '@/lib/work-extensions'
import { cn, formatBytes } from '@/lib/utils'

const STATUS_TONE: Record<WorkExtension['status'], string> = {
  trusted: 'bg-[var(--color-success-soft)] text-[var(--color-success)]',
  changed: 'bg-[var(--color-warning-soft)] text-[var(--color-warning)]',
  new: 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]',
  invalid: 'bg-[var(--color-danger-soft)] text-[var(--color-danger)]',
}

/** One extension: where it is, its files and what approving it means; the actions are the caller's. */
export function ExtensionItem({ item, action }: { item: WorkExtension; action?: ReactNode }) {
  const { t } = useTranslation('work')
  const [open, setOpen] = useState(false)
  return (
    <div data-work-extension={item.name} data-state={item.status} className="rounded-[16px] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]">
      <div className="flex min-w-0 items-center gap-3 px-3 py-2.5">
        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]">
          <Puzzle size={15} aria-hidden />
        </span>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          className="interactive min-w-0 flex-1 rounded-[8px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[13px] font-medium text-[var(--color-fg)]">{item.name}</span>
            <span className={cn('shrink-0 rounded-full px-1.5 text-[10.5px] font-medium leading-[18px]', STATUS_TONE[item.status])}>{t(`extensions.status.${item.status}`)}</span>
            <ChevronRight size={13} aria-hidden className={cn('shrink-0 text-[var(--color-fg-faint)] transition-transform duration-200', open && 'rotate-90')} />
          </span>
          <span className="block truncate font-mono text-[11px] text-[var(--color-fg-subtle)]" title={item.path}>{item.path}</span>
        </button>
        {action}
      </div>
      {open && (
        <div className="flex flex-col gap-2 px-3 pb-3 pl-14 text-[12px]">
          {item.error ? <p className="text-[var(--color-danger)]">{item.error}</p> : (
            <p className="text-[var(--color-fg-muted)]">
              {t('extensions.files', { count: item.fileCount, size: formatBytes(item.size) })}
              <span className="ml-1.5 font-mono text-[11px] text-[var(--color-fg-faint)]" title={item.hash}>sha256 {item.hash.slice(0, 12)}</span>
            </p>
          )}
          {item.files.length > 0 && (
            <ul className="max-h-40 overflow-y-auto rounded-[12px] bg-[var(--color-bg-muted)] px-2.5 py-1.5">
              {item.files.map((file) => (
                <li key={file.path} className="flex min-w-0 items-center gap-2 py-0.5">
                  <FileText size={12} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
                  <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[var(--color-fg)]">{file.path}</span>
                  <span className="shrink-0 tabular-nums text-[11px] text-[var(--color-fg-subtle)]">{formatBytes(file.size)}</span>
                </li>
              ))}
            </ul>
          )}
          {item.dependencies && (
            <p className="flex items-start gap-1.5 text-[var(--color-warning)]"><AlertTriangle size={12} aria-hidden className="mt-0.5 shrink-0" />{t('extensions.dependencies')}</p>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Reviewing the extensions a task found but did not load (new, or changed
 * since they were approved). Approving reloads the task with them.
 */
function ExtensionReviewDialog({ open, items, onClose, onReload }: {
  open: boolean
  items: WorkExtension[]
  onClose: () => void
  onReload: () => Promise<void>
}) {
  const { t } = useTranslation('work')
  const [approved, setApproved] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const approve = async (item: WorkExtension) => {
    setBusy(item.id)
    try {
      if (await setExtensionTrust(item, true, t)) setApproved((current) => new Set(current).add(item.id))
    } finally { setBusy(null) }
  }
  const finish = async () => {
    setBusy('reload')
    try {
      if (approved.size) await onReload()
      onClose()
    } finally { setBusy(null) }
  }
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) void finish() }}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{t('extensions.reviewTitle')}</DialogTitle>
          <DialogDescription>{t('extensions.reviewBody')}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <p className="flex items-start gap-2 rounded-[14px] bg-[var(--color-warning-soft)] px-3 py-2.5 text-[12.5px] leading-relaxed text-[var(--color-fg)]">
            <ShieldAlert size={15} aria-hidden className="mt-0.5 shrink-0 text-[var(--color-warning)]" />
            {t('extensions.warning')}
          </p>
          <div className="flex flex-col gap-1.5 rounded-[20px] bg-[var(--color-bg-muted)] p-1.5" data-work-extension-review>
            {items.map((item) => {
              const done = approved.has(item.id)
              return (
                <ExtensionItem key={item.id} item={done ? { ...item, status: 'trusted' } : item} action={done ? (
                  <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-[var(--color-success)]"><ShieldCheck size={13} aria-hidden />{t('extensions.approved')}</span>
                ) : item.status === 'invalid' ? null : (
                  <Button size="xs" variant="secondary" loading={busy === item.id} disabled={busy !== null} onClick={() => void approve(item)} data-work-extension-trust={item.name}>
                    {t('extensions.trust')}
                  </Button>
                )} />
              )
            })}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" disabled={busy !== null} onClick={onClose}>{t('extensions.later')}</Button>
          <Button disabled={busy !== null && busy !== 'reload'} loading={busy === 'reload'} onClick={() => void finish()} data-work-extension-reload>
            {approved.size ? t('extensions.reload') : t('extensions.done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Above the composer: what loaded extensions show (status chips, text
 * widgets), load errors, and a prompt to review extensions waiting for approval.
 */
export function WorkExtensionBar({ extensions, running, onReload }: {
  extensions?: WorkTaskExtensions
  running: boolean
  onReload: () => Promise<void>
}) {
  const { t } = useTranslation('work')
  const [reviewing, setReviewing] = useState(false)
  if (!extensions?.enabled) return null
  const { pending, errors, statuses, widgets } = extensions
  if (!pending.length && !errors.length && !statuses.length && !widgets.length) return null
  return (
    <div className="mb-2.5 flex flex-col gap-1.5" data-work-extension-bar>
      {widgets.map((widget) => (
        <pre key={widget.key} data-work-extension-widget={widget.key}
          className="max-h-40 overflow-auto whitespace-pre-wrap rounded-[14px] bg-[var(--color-bg-muted)] px-3 py-2 font-mono text-[11.5px] leading-relaxed text-[var(--color-fg-muted)] [overflow-wrap:anywhere]">
          {widget.lines.join('\n')}
        </pre>
      ))}
      {errors.map((error, index) => (
        <p key={index} role="alert" className="flex items-start gap-2 rounded-[14px] bg-[var(--color-danger-soft)] px-3 py-2 text-[12.5px] text-[var(--color-danger)]">
          <AlertTriangle size={13} aria-hidden className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{error.name ? t('extensions.loadFailed', { name: error.name, message: error.message }) : error.message}</span>
        </p>
      ))}
      {(pending.length > 0 || statuses.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {pending.length > 0 && (
            <button type="button" onClick={() => setReviewing(true)} data-work-extension-pending={pending.length}
              className="interactive inline-flex h-7 items-center gap-1.5 rounded-full bg-[var(--color-warning-soft)] px-2.5 text-[12px] font-medium text-[var(--color-fg)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
              <ShieldAlert size={13} aria-hidden className="text-[var(--color-warning)]" />
              {t('extensions.pending', { count: pending.length })}
              <span className="text-[var(--color-fg-muted)]">· {t('extensions.review')}</span>
            </button>
          )}
          {statuses.map((status) => (
            <span key={status.key} data-work-extension-status={status.key} title={status.key}
              className="inline-flex h-7 max-w-[18rem] items-center gap-1.5 rounded-full bg-[var(--color-bg-muted)] px-2.5 text-[12px] text-[var(--color-fg-muted)]">
              <Puzzle size={12} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
              <span className="truncate">{status.text}</span>
            </span>
          ))}
        </div>
      )}
      {reviewing && (
        <ExtensionReviewDialog open items={pending} onClose={() => setReviewing(false)} onReload={async () => {
          if (running) {
            toast.info(t('extensions.reloadAfterRun'))
            return
          }
          await onReload()
        }} />
      )}
    </div>
  )
}
