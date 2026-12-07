/**
 * AdminFiles lists every stored upload with the same frame as the other admin
 * data pages (Artifacts, shared conversations): a search toolbar with filters,
 * one surface holding the table, and row actions. A file opens in a large
 * preview dialog, so the table keeps its width and its selection.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AppWindow, Database, Download, Eye, FolderOpen, MessageSquare, Trash2, X } from '@/components/icons'
import { adminApi, ApiError } from '@/api'
import type { ApiAdminFile } from '@/api/types'
import { AdminTable } from '@/components/admin/AdminTable'
import { AdminListFilter, AdminListToolbar } from '@/components/admin/admin-list-toolbar'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { DocumentPreview } from '@/components/files/document-preview'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Pagination } from '@/components/ui/pagination'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip } from '@/components/ui/tooltip'
import { toast } from '@/hooks/use-toast'
import { envNum } from '@/lib/env-config'
import { fileTypeIcon, fileTypeTileClass } from '@/lib/file-icon'
import { documentPreviewByteLimit, documentPreviewKind, type FileTypeFilter } from '@/lib/file-preview-kind'
import { cn, formatBytes } from '@/lib/utils'
import { useConversations } from '@/store/conversations'

const PAGE_SIZE = envNum('VITE_AIVORY_PAGE_SIZE', 50)
const ALL = 'all'
const SORTS = ['created_at:desc', 'created_at:asc', 'size_bytes:desc', 'size_bytes:asc'] as const
const SORT_LABEL: Record<(typeof SORTS)[number], string> = {
  'created_at:desc': 'newest',
  'created_at:asc': 'oldest',
  'size_bytes:desc': 'largest',
  'size_bytes:asc': 'smallest',
}
const FILE_TYPES: FileTypeFilter[] = ['all', 'pdf', 'document', 'presentation', 'spreadsheet', 'image', 'text', 'other']

function typeLabel(file: ApiAdminFile): string {
  const mime = file.mime_type.toLowerCase()
  if (mime.startsWith('image/')) return mime.slice(6).split(';', 1)[0].toUpperCase()
  const name = file.filename.split(/[?#]/, 1)[0]
  const ext = name.includes('.') ? name.split('.').pop() ?? '' : ''
  return ext ? ext.toUpperCase() : mime || '—'
}

function ownerTitle(file: ApiAdminFile): string {
  return [file.user_name, file.user_email, file.user_id].filter(Boolean).join(' / ')
}

function rowKey(file: ApiAdminFile): string {
  return `${file.source}:${file.id}`
}

interface PreviewState {
  key: string
  file: ApiAdminFile
  loading: boolean
  data?: ArrayBuffer
  url?: string
  error?: string
  retryable?: boolean
}

export default function AdminFiles() {
  const { t, i18n } = useTranslation(['admin', 'files', 'common'])
  const [search, setSearch] = useState('')
  const [searchDebounced, setSearchDebounced] = useState('')
  const [userQ, setUserQ] = useState('')
  const [userQDebounced, setUserQDebounced] = useState('')
  const [origin, setOrigin] = useState(ALL)
  const [fileType, setFileType] = useState<FileTypeFilter>('all')
  const [sortKey, setSortKey] = useState<(typeof SORTS)[number]>('created_at:desc')

  const [rows, setRows] = useState<ApiAdminFile[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState('')
  const [page, setPage] = useState(1)

  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirmDelete, setConfirmDelete] = useState<ApiAdminFile[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [downloadingKey, setDownloadingKey] = useState('')

  const listRequestRef = useRef(0)
  const previewRequestRef = useRef(0)
  const previewUrlRef = useRef<string | null>(null)
  const previewAbortRef = useRef<AbortController | null>(null)
  const downloadingKeyRef = useRef('')
  const selectAllRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const id = window.setTimeout(() => setSearchDebounced(search.trim()), 350)
    return () => window.clearTimeout(id)
  }, [search])

  useEffect(() => {
    const id = window.setTimeout(() => setUserQDebounced(userQ.trim()), 350)
    return () => window.clearTimeout(id)
  }, [userQ])

  const releasePreviewResources = useCallback(() => {
    previewAbortRef.current?.abort()
    previewAbortRef.current = null
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = null
    }
  }, [])

  useEffect(() => releasePreviewResources, [releasePreviewResources])

  const closePreview = useCallback(() => {
    previewRequestRef.current += 1
    releasePreviewResources()
    setPreview(null)
  }, [releasePreviewResources])

  async function downloadFile(file: ApiAdminFile): Promise<void> {
    const key = rowKey(file)
    if (downloadingKeyRef.current) return
    downloadingKeyRef.current = key
    setDownloadingKey(key)
    let temporaryUrl = ''
    try {
      let url = preview?.key === key ? preview.url : undefined
      if (!url) {
        const blob = preview?.key === key && preview.data
          ? new Blob([preview.data], { type: file.mime_type })
          : await adminApi.fileContentBlob(file.source, file.id)
        temporaryUrl = URL.createObjectURL(blob)
        url = temporaryUrl
      }
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = file.filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
    } finally {
      if (temporaryUrl) window.setTimeout(() => URL.revokeObjectURL(temporaryUrl), 1000)
      downloadingKeyRef.current = ''
      setDownloadingKey('')
    }
  }

  const [sort, order] = sortKey.split(':') as [string, 'desc' | 'asc']

  const load = useCallback(async () => {
    const request = ++listRequestRef.current
    setLoading(true)
    setListError('')
    // Selection is page-scoped. Clear it as soon as the page/filter request
    // changes so stale rows cannot be deleted while the next page is loading.
    setSelected(new Set())
    try {
      const response = await adminApi.files({
        search: searchDebounced,
        user: userQDebounced,
        origin,
        type: fileType,
        sort,
        order,
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      })
      if (request !== listRequestRef.current) return
      setTotal(response.total)
      const lastPage = Math.max(1, Math.ceil(response.total / PAGE_SIZE))
      if (page > lastPage) {
        setRows([])
        setPage(lastPage)
        return
      }
      setRows(response.files)
    } catch (error) {
      if (request !== listRequestRef.current) return
      const message = error instanceof ApiError ? error.message : t('common:actions.failed')
      setListError(message)
      toast.error(message)
    } finally {
      if (request === listRequestRef.current) setLoading(false)
    }
  }, [fileType, order, origin, page, searchDebounced, sort, t, userQDebounced])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setPage(1)
  }, [searchDebounced, userQDebounced, origin, fileType, sortKey])

  const openPreview = useCallback(async (file: ApiAdminFile) => {
    const key = rowKey(file)
    const request = ++previewRequestRef.current
    releasePreviewResources()
    const kind = documentPreviewKind(file.filename, file.mime_type)
    const byteLimit = documentPreviewByteLimit(kind)
    if (byteLimit === 0) {
      setPreview({ key, file, loading: false })
      return
    }
    if (byteLimit !== null && file.size_bytes > byteLimit) {
      setPreview({ key, file, loading: false, error: t('files:preview.tooLarge'), retryable: false })
      return
    }
    const controller = new AbortController()
    previewAbortRef.current = controller
    setPreview({ key, file, loading: true })
    try {
      const blob = await adminApi.fileContentBlob(file.source, file.id, controller.signal)
      if (controller.signal.aborted || request !== previewRequestRef.current) return
      if (kind === 'image') {
        const url = URL.createObjectURL(blob)
        previewUrlRef.current = url
        setPreview({ key, file, loading: false, url })
        return
      }
      const data = await blob.arrayBuffer()
      if (controller.signal.aborted || request !== previewRequestRef.current) return
      setPreview({ key, file, loading: false, data })
    } catch (error) {
      if (controller.signal.aborted || request !== previewRequestRef.current) return
      setPreview({ key, file, loading: false, error: error instanceof ApiError ? error.message : t('files:preview.failed') })
    } finally {
      if (previewAbortRef.current === controller) previewAbortRef.current = null
    }
  }, [releasePreviewResources, t])

  const runDelete = async (items: ApiAdminFile[]) => {
    setBusy(true)
    try {
      const response = await adminApi.deleteFiles(items.map((file) => ({ source: file.source, id: file.id })))
      for (const file of items) {
        useConversations.getState().markAttachmentsDeleted([file.id], file.conversation_id || undefined)
      }
      if (preview && items.some((file) => rowKey(file) === preview.key)) closePreview()
      toast.success(t('admin:files.deleted', { count: response.deleted }))
      setConfirmDelete(null)
      await load()
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('common:actions.failed'))
      // The server deletes batch items one by one: a failed response may still
      // have removed earlier items, so reconcile the inventory before a retry.
      await load()
    } finally {
      setBusy(false)
    }
  }

  const dateFormat = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }),
    [i18n.language],
  )
  const formatDate = (seconds: number) => dateFormat.format(new Date(seconds * 1000))

  const selectedRows = rows.filter((file) => selected.has(rowKey(file)))
  const allChecked = rows.length > 0 && selectedRows.length === rows.length
  const partiallyChecked = selectedRows.length > 0 && !allChecked
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const filtersActive = Boolean(searchDebounced || userQDebounced) || origin !== ALL || fileType !== 'all'
  const activeFilterCount =
    (userQ.trim() ? 1 : 0) + (fileType !== 'all' ? 1 : 0) + (origin !== ALL ? 1 : 0) + (sortKey !== 'created_at:desc' ? 1 : 0)
  const firstLoad = loading && rows.length === 0 && !listError

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = partiallyChecked
  }, [partiallyChecked])

  const toggleOne = (file: ApiAdminFile) => {
    setSelected((current) => {
      const next = new Set(current)
      const key = rowKey(file)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const sourceOf = (file: ApiAdminFile) => {
    if (file.origin === 'kb') return { Icon: Database, label: file.kb_name || t('admin:files.origin.kb') }
    if (file.origin === 'artifact') return { Icon: AppWindow, label: t('admin:files.origin.artifact') }
    return { Icon: MessageSquare, label: t('admin:files.origin.conversation') }
  }

  return (
    <div className="min-w-0">
      <AdminPageHeader title={t('admin:files.title')} description={t('admin:files.lead')} />
      <AdminListToolbar
        search={search}
        onSearchChange={setSearch}
        placeholder={t('admin:files.filters.searchPlaceholder')}
        activeFilterCount={activeFilterCount}
        onResetFilters={() => {
          setUserQ('')
          setFileType('all')
          setOrigin(ALL)
          setSortKey('created_at:desc')
        }}
        filters={<>
          <Input
            value={userQ}
            onChange={(event) => setUserQ(event.target.value)}
            placeholder={t('admin:files.filters.userSearchPlaceholder')}
            aria-label={t('admin:files.filters.user')}
            wrapperClassName="h-9 w-48 rounded-[8px] max-sm:h-11 max-sm:w-full"
            className="text-[13px]"
          />
          <AdminListFilter
            label={t('files:filters.typeLabel')}
            value={fileType}
            onValueChange={(value) => setFileType(value as FileTypeFilter)}
            options={FILE_TYPES.map((value) => ({ value, label: t(`files:types.${value}`) }))}
          />
          <AdminListFilter
            label={t('admin:files.filters.origin')}
            value={origin}
            onValueChange={setOrigin}
            options={[ALL, 'conversation', 'kb', 'artifact'].map((value) => ({ value, label: t(`admin:files.origin.${value}`) }))}
          />
          <AdminListFilter
            label={t('admin:files.filters.sort')}
            value={sortKey}
            onValueChange={(value) => setSortKey(value as (typeof SORTS)[number])}
            options={SORTS.map((value) => ({ value, label: t(`admin:files.sort.${SORT_LABEL[value]}`) }))}
          />
        </>}
      />

      <section className="mt-4 overflow-hidden rounded-[12px] bg-[var(--color-surface)]" aria-label={t('files:accessibility.fileList')} aria-busy={loading}>
        <div className="flex min-h-12 items-center gap-2 px-3 py-2 sm:px-4">
          <label className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-[8px] hover:bg-[var(--color-bg-muted)] has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
            <Checkbox
              ref={selectAllRef}
              checked={allChecked}
              onChange={() => setSelected(allChecked ? new Set() : new Set(rows.map(rowKey)))}
              aria-label={t(allChecked ? 'admin:files.deselectAll' : 'admin:files.selectAll')}
              disabled={loading || busy || rows.length === 0}
            />
          </label>
          {selectedRows.length > 0 ? (
            <>
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium tabular-nums" role="status" aria-live="polite" aria-atomic="true">
                {t('admin:files.selectedCount', { count: selectedRows.length })}
              </span>
              <Button variant="ghost" size="sm" leadingIcon={<X size={14} aria-hidden />} disabled={busy} onClick={() => setSelected(new Set())}>
                {t('admin:files.clearSelection')}
              </Button>
              <Button variant="destructive" size="sm" leadingIcon={<Trash2 size={14} aria-hidden />} disabled={busy} onClick={() => setConfirmDelete(selectedRows)}>
                {t('admin:files.deleteSelected', { count: selectedRows.length })}
              </Button>
            </>
          ) : (
            <span className="min-w-0 flex-1 truncate text-[12.5px] tabular-nums text-[var(--color-fg-subtle)]">
              {t('admin:files.total', { count: total })}
            </span>
          )}
          {loading && rows.length > 0 ? <span className="shrink-0 text-[12px] text-[var(--color-fg-subtle)]">{t('admin:common.loading')}</span> : null}
        </div>

        {firstLoad ? (
          <div className="space-y-1 p-2" aria-label={t('admin:common.loading')}>
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="flex min-h-16 items-center gap-3 px-3 py-3">
                <Skeleton className="size-9 shrink-0" />
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton shape="line" className="w-2/5" />
                  <Skeleton shape="line" className="w-1/4" />
                </div>
              </div>
            ))}
          </div>
        ) : listError && rows.length === 0 ? (
          <ErrorState size="panel" description={listError} retry={() => void load()} />
        ) : rows.length === 0 ? (
          <EmptyState
            size="panel"
            icon={<FolderOpen size={21} aria-hidden />}
            title={filtersActive ? t('files:list.emptyFilteredTitle') : t('admin:files.empty')}
            description={filtersActive ? t('files:list.emptyFilteredBody') : undefined}
          />
        ) : (
          <div className={loading ? 'pointer-events-none opacity-60 transition-opacity' : 'transition-opacity'}>
            <AdminTable
              items={rows}
              rowKey={rowKey}
              embedded
              label={t('files:accessibility.fileList')}
              renderRow={(file, _index, cells) => (
                <tr key={rowKey(file)} data-active={selected.has(rowKey(file)) || preview?.key === rowKey(file) ? 'true' : undefined}>{cells}</tr>
              )}
              columns={[
                { id: 'select', header: <span className="sr-only">{t('admin:files.selectAll')}</span>, width: 48, render: (file) => (
                  <Checkbox checked={selected.has(rowKey(file))} onChange={() => toggleOne(file)} aria-label={t('admin:files.selectOne', { name: file.filename })} disabled={busy} />
                ) },
                { id: 'file', header: t('admin:files.table.filename'), width: 320, render: (file) => {
                  const Icon = fileTypeIcon(file.filename, file.mime_type)
                  return (
                    <div className="flex min-w-0 items-center gap-3">
                      <span aria-hidden className={cn('inline-flex size-9 shrink-0 items-center justify-center rounded-[8px]', fileTypeTileClass(file.filename, file.mime_type))}>
                        <Icon size={16} />
                      </span>
                      <div className="min-w-0">
                        <button type="button" className="admin-table-link block max-w-full truncate text-left font-medium" title={file.filename} onClick={() => void openPreview(file)}>
                          {file.filename}
                        </button>
                        <span className="block truncate text-[12px] tabular-nums text-[var(--color-fg-subtle)]">
                          {typeLabel(file)} · {formatBytes(file.size_bytes)}
                        </span>
                      </div>
                    </div>
                  )
                } },
                { id: 'owner', header: t('admin:files.table.user'), width: 230, render: (file) => (
                  <div className="min-w-0" title={ownerTitle(file)}>
                    <span className="block truncate font-medium">{file.user_name || file.user_email || file.user_id || '—'}</span>
                    {file.user_name && file.user_email ? <span className="block truncate text-[12px] text-[var(--color-fg-muted)]">{file.user_email}</span> : null}
                  </div>
                ) },
                { id: 'origin', header: t('admin:files.table.origin'), width: 170, render: (file) => {
                  const { Icon, label } = sourceOf(file)
                  return (
                    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-[12.5px] text-[var(--color-fg-muted)]" title={label}>
                      <Icon size={13} className="shrink-0" aria-hidden />
                      <span className="truncate">{label}</span>
                    </span>
                  )
                } },
                { id: 'uploaded', header: t('admin:files.table.uploaded'), width: 170, render: (file) => (
                  <time className="text-[12px] tabular-nums text-[var(--color-fg-muted)]">{formatDate(file.created_at)}</time>
                ) },
                { id: 'actions', header: t('admin:common.actions'), width: 132, align: 'right', render: (file) => (
                  <>
                    <Tooltip content={t('admin:files.view')}>
                      <Button variant="ghost" size="icon-sm" aria-label={`${t('admin:files.view')}: ${file.filename}`} onClick={() => void openPreview(file)}>
                        <Eye size={14} aria-hidden />
                      </Button>
                    </Tooltip>
                    <Tooltip content={t('admin:files.download')}>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${t('admin:files.download')}: ${file.filename}`}
                        loading={downloadingKey === rowKey(file)}
                        disabled={Boolean(downloadingKey) && downloadingKey !== rowKey(file)}
                        onClick={() => void downloadFile(file)}
                      >
                        <Download size={14} aria-hidden />
                      </Button>
                    </Tooltip>
                    <Tooltip content={t('common:actions.delete')}>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-[var(--color-fg-subtle)] hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)]"
                        aria-label={`${t('common:actions.delete')}: ${file.filename}`}
                        disabled={busy}
                        onClick={() => setConfirmDelete([file])}
                      >
                        <Trash2 size={14} aria-hidden />
                      </Button>
                    </Tooltip>
                  </>
                ) },
              ]}
            />
            {listError ? <ErrorState size="inline" className="mx-3 mb-3" description={listError} retry={() => void load()} /> : null}
            {pageCount > 1 ? <Pagination page={page} pageCount={pageCount} onPage={setPage} className="pb-4" /> : null}
          </div>
        )}
      </section>

      <Dialog open={preview !== null} onOpenChange={(open) => !open && closePreview()}>
        <DialogContent size="full" mobilePresentation="fullscreen" className="sm:h-[min(88dvh,56rem)]">
          {preview ? (
            <>
              <DialogHeader className="pr-14">
                <DialogTitle className="truncate" title={preview.file.filename}>{preview.file.filename}</DialogTitle>
                <DialogDescription className="truncate tabular-nums" title={ownerTitle(preview.file)}>
                  {typeLabel(preview.file)} · {formatBytes(preview.file.size_bytes)} · {formatDate(preview.file.created_at)} · {preview.file.user_email || preview.file.user_name || preview.file.user_id} · {sourceOf(preview.file).label}
                </DialogDescription>
              </DialogHeader>
              <DialogBody className="min-h-0 flex-1 overflow-hidden p-0 sm:px-0">
                <div className="h-full min-h-[50dvh] overflow-hidden bg-[color-mix(in_oklch,var(--color-bg-muted)_55%,transparent)] sm:mx-6 sm:rounded-[10px]">
                  <DocumentPreview
                    key={preview.key}
                    name={preview.file.filename}
                    mimeType={preview.file.mime_type}
                    data={preview.data}
                    objectUrl={preview.url}
                    loading={preview.loading}
                    error={preview.error}
                    onRetry={preview.retryable === false ? undefined : () => void openPreview(preview.file)}
                  />
                </div>
              </DialogBody>
              <DialogFooter>
                <Button
                  variant="ghost"
                  className="mr-auto text-[var(--color-danger)] hover:bg-[var(--color-danger-soft)]"
                  leadingIcon={<Trash2 size={14} aria-hidden />}
                  onClick={() => setConfirmDelete([preview.file])}
                >
                  {t('common:actions.delete')}
                </Button>
                <Button
                  variant="secondary"
                  leadingIcon={<Download size={14} aria-hidden />}
                  loading={downloadingKey === preview.key}
                  disabled={preview.loading || Boolean(downloadingKey)}
                  onClick={() => void downloadFile(preview.file)}
                >
                  {t('admin:files.download')}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={confirmDelete !== null} onOpenChange={(open) => !open && !busy && setConfirmDelete(null)}>
        <DialogContent size="sm" closeDisabled={busy}>
          <DialogHeader>
            <DialogTitle>{t('admin:files.confirmTitle', { count: confirmDelete?.length ?? 0 })}</DialogTitle>
            <DialogDescription>
              {t('admin:files.confirmBody')}
              {confirmDelete?.some((file) => file.origin === 'artifact') ? (
                <span className="mt-2 block">{t('files:artifactFolderNote')}</span>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <ul className="max-h-40 space-y-1 overflow-y-auto rounded-[8px] bg-[var(--color-surface-sunken)] px-3 py-2.5 text-[13px] text-[var(--color-fg-muted)]">
              {(confirmDelete ?? []).slice(0, 12).map((file) => (
                <li key={rowKey(file)} className="break-words [overflow-wrap:anywhere]" title={file.filename}>
                  {file.filename}
                </li>
              ))}
              {(confirmDelete?.length ?? 0) > 12 ? (
                <li className="text-[var(--color-fg-subtle)]">
                  {t('admin:files.confirmMore', { count: (confirmDelete?.length ?? 0) - 12 })}
                </li>
              ) : null}
            </ul>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmDelete(null)} disabled={busy}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="destructive"
              loading={busy}
              leadingIcon={<Trash2 size={14} aria-hidden />}
              onClick={() => confirmDelete && void runDelete(confirmDelete)}
            >
              {t('common:actions.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
