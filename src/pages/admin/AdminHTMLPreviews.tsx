import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, AppWindow, Check, Copy, ExternalLink, Trash2 } from '@/components/icons'

import { ApiError } from '@/api'
import { artifactPublicUrl, webArtifactsApi, type AdminPublishedArtifactsPage, type PublishedArtifact } from '@/api/web-artifacts'
import { EmptyState } from '@/components/ui/empty-state'
import { Button } from '@/components/ui/button'
import { AdminTable } from '@/components/admin/AdminTable'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Pagination } from '@/components/ui/pagination'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip } from '@/components/ui/tooltip'
import { toast } from '@/hooks/use-toast'
import { copyText, formatBytes } from '@/lib/utils'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { AdminListToolbar } from '@/components/admin/admin-list-toolbar'

const PAGE_SIZE = 50

function ownerLabel(item: PublishedArtifact): string {
  return item.user_name || item.user_email || item.user_id || '—'
}

const previewUrl = (item: PublishedArtifact) => artifactPublicUrl(item.url)

/** Artifacts members published (from chat or work mode), and older single-page preview links. */
export default function AdminHTMLPreviews() {
  const { t, i18n } = useTranslation(['admin', 'common'])
  const [search, setSearch] = useState('')
  const [searchDebounced, setSearchDebounced] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<AdminPublishedArtifactsPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copiedID, setCopiedID] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<PublishedArtifact | null>(null)
  const [deleting, setDeleting] = useState(false)
  const requestRef = useRef(0)
  const copyTimerRef = useRef<number | null>(null)
  const deletingRef = useRef(false)

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchDebounced(search.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [search])

  useEffect(() => {
    setPage(1)
  }, [searchDebounced])

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
  }, [])

  const load = useCallback(async () => {
    const request = ++requestRef.current
    setLoading(true)
    setError('')
    try {
      const result = await webArtifactsApi.adminList({
        q: searchDebounced,
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      })
      if (request === requestRef.current) setData(result)
    } catch (cause) {
      if (request === requestRef.current) {
        setError(cause instanceof ApiError ? cause.message : t('admin:htmlPreviews.loadFailed'))
      }
    } finally {
      if (request === requestRef.current) setLoading(false)
    }
  }, [page, searchDebounced, t])

  useEffect(() => {
    void load()
  }, [load])

  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE))
  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(i18n.language || undefined, { dateStyle: 'medium', timeStyle: 'short' }),
    [i18n.language],
  )

  function formatDate(value: number): string {
    if (!value) return '—'
    return dateFormatter.format(new Date(value > 1_000_000_000_000 ? value : value * 1000))
  }

  async function copyLink(item: PublishedArtifact) {
    if (!(await copyText(previewUrl(item)))) {
      toast.error(t('admin:htmlPreviews.copyFailed'))
      return
    }
    setCopiedID(item.id)
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopiedID(''), 1800)
    toast.success(t('admin:htmlPreviews.copied'))
  }

  async function remove() {
    if (!deleteTarget || deletingRef.current) return
    deletingRef.current = true
    setDeleting(true)
    try {
      await webArtifactsApi.adminRevoke(deleteTarget.id)
      toast.success(t('admin:htmlPreviews.deleted'))
      setDeleteTarget(null)
      if ((data?.items.length ?? 0) === 1 && page > 1) setPage((current) => current - 1)
      else await load()
    } catch (cause) {
      toast.error(cause instanceof ApiError ? cause.message : t('admin:htmlPreviews.deleteFailed'))
    } finally {
      deletingRef.current = false
      setDeleting(false)
    }
  }

  return (
    <div className="min-w-0">
      <AdminPageHeader
        title={t('admin:htmlPreviews.title')}
        description={t('admin:htmlPreviews.lead')}
      />
      <AdminListToolbar
        search={search}
        onSearchChange={setSearch}
        placeholder={t('admin:htmlPreviews.searchPlaceholder')}
      />

      <section className="mt-4 overflow-hidden rounded-[12px] bg-[var(--color-surface)]" aria-label={t('admin:htmlPreviews.title')}>
        <div className="flex min-h-11 items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
          <span className="text-[12.5px] tabular-nums text-[var(--color-fg-subtle)]">
            {t('admin:htmlPreviews.total', { count: data?.total ?? 0 })}
          </span>
          {loading && data ? <span className="text-[12px] text-[var(--color-fg-subtle)]">{t('admin:common.loading')}</span> : null}
        </div>

        {loading && !data ? (
          <div className="space-y-1 p-2" aria-label={t('admin:common.loading')}>
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="flex min-h-20 items-center gap-3 px-3 py-3">
                <Skeleton className="size-9 shrink-0" />
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton shape="line" className="w-2/5" />
                  <Skeleton shape="line" className="w-4/5" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="flex flex-col items-center px-6 py-16 text-center" role="alert">
            <AlertCircle size={24} className="text-[var(--color-danger)]" aria-hidden />
            <p className="mt-3 max-w-md text-sm text-[var(--color-fg-muted)]">{error}</p>
            <Button variant="secondary" size="sm" className="mt-4" onClick={() => void load()}>
              {t('common:actions.tryAgain')}
            </Button>
          </div>
        ) : data && data.items.length > 0 ? (
          <div className={loading ? 'pointer-events-none opacity-60 transition-opacity' : 'transition-opacity'}>
            <AdminTable
              items={data.items}
              rowKey={(item) => item.id}
              label={t('admin:htmlPreviews.title')}
              embedded
              columns={[
                { id: 'artifact', header: t('admin:htmlPreviews.table.artifact'), width: 340, render: (item) => (
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]"><AppWindow size={16} aria-hidden /></span>
                    <div className="min-w-0">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-medium" title={item.title}>{item.title || t('admin:htmlPreviews.untitled')}</span>
                        {item.kind === 'legacy' && <span className="shrink-0 rounded-full bg-[var(--color-bg-muted)] px-1.5 py-px text-[11px] text-[var(--color-fg-muted)]">{t('admin:htmlPreviews.legacy')}</span>}
                      </span>
                      <code className="block truncate font-mono text-[11.5px] text-[var(--color-fg-subtle)]" title={previewUrl(item)}>{previewUrl(item)}</code>
                    </div>
                  </div>
                ) },
                { id: 'contents', header: t('admin:htmlPreviews.table.contents'), width: 190, render: (item) => (
                  <div className="min-w-0 text-[12.5px]">
                    <span className="block tabular-nums">{t('admin:htmlPreviews.files', { count: item.file_count || 1 })}{item.size_bytes ? ` · ${formatBytes(item.size_bytes)}` : ''}</span>
                    <span className="block text-[12px] text-[var(--color-fg-muted)]">{t(`admin:htmlPreviews.source.${item.kind === 'legacy' ? 'chat' : item.source}`)}</span>
                  </div>
                ) },
                { id: 'creator', header: t('admin:htmlPreviews.table.creator'), width: 240, render: (item) => <div className="min-w-0"><span className="block truncate font-medium" title={[item.user_name, item.user_email, item.user_id].filter(Boolean).join(' / ')}>{ownerLabel(item)}</span>{item.user_email && item.user_name ? <span className="block truncate text-[12px] text-[var(--color-fg-muted)]">{item.user_email}</span> : null}</div> },
                { id: 'created', header: t('admin:htmlPreviews.table.created'), width: 170, render: (item) => <time className="text-[12px] tabular-nums text-[var(--color-fg-muted)]">{formatDate(item.created_at)}</time> },
                { id: 'actions', header: t('admin:common.actions'), width: 168, align: 'right', render: (item) => <RowActions item={item} url={previewUrl(item)} copied={copiedID === item.id} onCopy={copyLink} onDelete={setDeleteTarget} t={t} /> },
              ]}
            />

            <Pagination page={page} pageCount={pageCount} onPage={setPage} className="pb-4" />
          </div>
        ) : (
          <EmptyState size="panel"
            icon={<AppWindow size={21} aria-hidden />}
            title={t(searchDebounced ? 'admin:htmlPreviews.emptyFiltered' : 'admin:htmlPreviews.empty')}
            description={searchDebounced ? undefined : t('admin:htmlPreviews.emptyLead')}
          />
        )}
      </section>

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && !deleting && setDeleteTarget(null)}>
        <DialogContent size="sm" closeDisabled={deleting}>
          <DialogHeader>
            <DialogTitle>{t('admin:htmlPreviews.deleteTitle')}</DialogTitle>
            <DialogDescription>{t('admin:htmlPreviews.deleteDescription')}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <code className="block break-all rounded-[8px] bg-[var(--color-surface-sunken)] px-3 py-2.5 font-mono text-[12px] text-[var(--color-fg-muted)]">
              {deleteTarget ? previewUrl(deleteTarget) : ''}
            </code>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              {t('common:actions.cancel')}
            </Button>
            <Button variant="destructive" leadingIcon={<Trash2 size={14} aria-hidden />} loading={deleting} onClick={() => void remove()}>
              {t('common:actions.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

interface RowActionsProps {
  item: PublishedArtifact
  url: string
  copied: boolean
  onCopy: (item: PublishedArtifact) => Promise<void>
  onDelete: (item: PublishedArtifact) => void
  t: ReturnType<typeof useTranslation>['t']
  mobile?: boolean
}

function RowActions({ item, url, copied, onCopy, onDelete, t, mobile = false }: RowActionsProps) {
  return (
    <>
      <Tooltip content={copied ? t('common:actions.copied') : t('common:actions.copy')}>
        <Button variant="ghost" size="icon-sm" className={mobile ? 'size-11' : undefined} aria-label={t('admin:htmlPreviews.copyLabel')} onClick={() => void onCopy(item)}>
          {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
        </Button>
      </Tooltip>
      <Tooltip content={t('admin:htmlPreviews.open')}>
        <Button asChild variant="ghost" size="icon-sm" className={mobile ? 'size-11' : undefined}>
          <a href={url} target="_blank" rel="noreferrer" aria-label={t('admin:htmlPreviews.open')}>
            <ExternalLink size={13} aria-hidden />
          </a>
        </Button>
      </Tooltip>
      <Tooltip content={t('common:actions.delete')}>
        <Button variant="ghost" size="icon-sm" className={`${mobile ? 'size-11 ' : ''}text-[var(--color-fg-subtle)] hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)]`} aria-label={t('admin:htmlPreviews.deleteLabel')} onClick={() => onDelete(item)}>
          <Trash2 size={13} aria-hidden />
        </Button>
      </Tooltip>
    </>
  )
}
