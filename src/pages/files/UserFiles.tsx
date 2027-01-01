/**
 * UserFiles lists the signed-in user's stored files with the same page frame
 * as Knowledge bases and Projects: a centered column, a search strip and quiet
 * rows. A file opens in the shared right-edge Artifact panel, so the list stays
 * in place while the preview loads, exactly like a knowledge-base document.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import {
  AppWindow,
  ChevronRight,
  Database,
  Download,
  Folder as FolderIcon,
  FolderOpen,
  MessageSquare,
  Search,
  Trash2,
} from '@/components/icons'
import { openRecording, useRecordings } from '@/store/recordings'
import { recordingStatus } from '@/lib/recording'
import { authApi, apiUrl, ApiError } from '@/api'
import type { ApiAdminFile } from '@/api/types'
import { FileFiltersPopover } from '@/components/files/file-filters-popover'
import { ContentHeader } from '@/components/layout/content-header'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Pagination } from '@/components/ui/pagination'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip } from '@/components/ui/tooltip'
import { toast } from '@/hooks/use-toast'
import { envNum } from '@/lib/env-config'
import { fileTypeIcon, fileTypeTileClass } from '@/lib/file-icon'
import { fileFolderTree, type FolderTreeNode } from '@/lib/folder-attachments'
import { documentPreviewByteLimit, documentPreviewKind, type FileTypeFilter } from '@/lib/file-preview-kind'
import { cn, formatBytes } from '@/lib/utils'
import { useArtifactPanel } from '@/store/artifact-panel'
import { useConversations } from '@/store/conversations'

const PAGE_SIZE = envNum('VITE_AIVORY_PAGE_SIZE', 50)
const ALL = 'all'
/** Formats the panel cannot render are still fetched to offer a download; cap them. */
const MAX_UNSUPPORTED_PREVIEW_BYTES = 32 * 1024 * 1024

function rowKey(file: ApiAdminFile): string {
  return `${file.source}:${file.id}`
}

function fileContentUrl(file: ApiAdminFile): string {
  const query = new URLSearchParams({ source: file.source, id: file.id })
  return apiUrl(`/me/files/content?${query}`)
}

function folderFiles(node: FolderTreeNode<ApiAdminFile>): ApiAdminFile[] {
  return [...node.files, ...node.children.flatMap(folderFiles)]
}

/** Signed download: the content route needs the same request signature as the API. */
async function downloadFile(file: ApiAdminFile): Promise<void> {
  const blob = await authApi.myFileContentBlob(file.source, file.id)
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = file.filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function UserFiles() {
  const { t, i18n } = useTranslation(['files', 'common', 'chat'])
  const [search, setSearch] = useState('')
  const [searchDebounced, setSearchDebounced] = useState('')
  const [origin, setOrigin] = useState(ALL)
  const [fileType, setFileType] = useState<FileTypeFilter>('all')
  const [sort, setSort] = useState('created_at')
  const [order, setOrder] = useState<'desc' | 'asc'>('desc')

  const [rows, setRows] = useState<ApiAdminFile[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState('')
  const [page, setPage] = useState(1)
  const [storage, setStorage] = useState<{ used_bytes: number; quota_bytes: number } | null>(null)

  const [confirmDelete, setConfirmDelete] = useState<ApiAdminFile | null>(null)
  // Deleting a folder is one decision, not N: the whole subtree is collected and
  // removed together, with the dialog naming how many files that is.
  const [confirmDeleteFolder, setConfirmDeleteFolder] = useState<FolderTreeNode<ApiAdminFile> | null>(null)
  const [busy, setBusy] = useState(false)
  const [downloading, setDownloading] = useState('')
  // A folder upload arrives as N rows sharing a rel_path prefix; they fold into
  // one expandable row so the list shows the folder the user actually picked.
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set())

  const listRequestRef = useRef(0)
  const openUrl = useArtifactPanel((state) => (state.open && state.source?.type === 'file' ? state.source.url : ''))

  useEffect(() => {
    const id = window.setTimeout(() => setSearchDebounced(search.trim()), 350)
    return () => window.clearTimeout(id)
  }, [search])

  const loadStorage = useCallback(() => {
    authApi
      .myStorage()
      .then(setStorage)
      .catch(() => {})
  }, [])

  const load = useCallback(async () => {
    const request = ++listRequestRef.current
    setLoading(true)
    setListError('')
    try {
      const response = await authApi.myFiles({
        search: searchDebounced,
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
      const message = error instanceof ApiError ? error.message : i18n.t('files:preview.failed')
      setListError(message)
      toast.error(message)
    } finally {
      if (request === listRequestRef.current) setLoading(false)
    }
  }, [fileType, order, origin, page, searchDebounced, sort, i18n])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    loadStorage()
  }, [loadStorage])

  useEffect(() => {
    setPage(1)
  }, [searchDebounced, origin, fileType, sort, order])

  // The panel outlives this page only while it shows one of its files.
  useEffect(() => () => {
    const panel = useArtifactPanel.getState()
    if (panel.source?.type === 'file' && panel.source.url.includes('/me/files/content')) panel.close()
  }, [])

  const handlePreviewLoadError = useCallback((status?: number) => {
    if (status !== 403 && status !== 404) return
    useArtifactPanel.getState().close()
    toast.error(t('files:preview.gone'))
    void load()
  }, [load, t])

  const hasPendingRecordings = rows.some((row) => row.recording_status && !['ready', 'failed'].includes(row.recording_status))
  useEffect(() => {
    if (!hasPendingRecordings) return
    const timer = setInterval(() => { if (!document.hidden) void load() }, 6000)
    return () => clearInterval(timer)
  }, [hasPendingRecordings, load])

  useEffect(() => useRecordings.subscribe(({ change }, prev) => {
    if (change && change !== prev.change) {
      setRows((current) => current.map((row) => row.id === change.id ? { ...row, recording_status: change.status, recording_cancelled: change.error === 'recording_cancelled' } : row))
      loadStorage()
    }
  }), [loadStorage])

  const openPreview = useCallback((file: ApiAdminFile) => {
    if (file.recording_status) return openRecording(file.id, file.filename)
    const kind = documentPreviewKind(file.filename, file.mime_type)
    const limit = documentPreviewByteLimit(kind)
    const cap = limit === 0 ? MAX_UNSUPPORTED_PREVIEW_BYTES : limit
    if (cap !== null && file.size_bytes > cap) {
      toast.error(t('files:preview.tooLarge'))
      return
    }
    useArtifactPanel.getState().openArtifact({
      type: 'file',
      name: file.filename,
      kind: 'other',
      url: fileContentUrl(file),
      authenticated: true,
      backendKind: file.mime_type,
      onLoadError: handlePreviewLoadError,
      load: (signal) => authApi.myFileContentBlob(file.source, file.id, signal),
    })
  }, [handlePreviewLoadError, t])

  const closePreviewOf = (files: ApiAdminFile[]) => {
    const panel = useArtifactPanel.getState()
    if (panel.source?.type !== 'file') return
    const url = panel.source.url
    if (files.some((file) => fileContentUrl(file) === url)) panel.close()
  }

  const download = async (file: ApiAdminFile) => {
    const key = rowKey(file)
    if (downloading) return
    setDownloading(key)
    try {
      await downloadFile(file)
    } catch (error) {
      toast.error(t('files:downloadFailed'), error instanceof ApiError ? error.message : undefined)
    } finally {
      setDownloading('')
    }
  }

  /**
   * Remove every file under a folder row in one go. The API deletes by row, so
   * the subtree is flattened and sent in chunks; the ids that did go are kept so
   * a later chunk failing does not claim the whole folder was removed.
   */
  const runDeleteFolder = async (node: FolderTreeNode<ApiAdminFile>) => {
    const files = folderFiles(node)
    if (!files.length) {
      setConfirmDeleteFolder(null)
      return
    }
    setBusy(true)
    const removedIds: string[] = []
    try {
      for (let i = 0; i < files.length; i += 50) {
        const chunk = files.slice(i, i + 50)
        await authApi.deleteMyFiles(chunk.map((file) => ({ source: file.source, id: file.id })))
        removedIds.push(...chunk.map((file) => file.id))
      }
      useConversations.getState().markAttachmentsDeleted(removedIds, node.files[0]?.conversation_id || undefined)
      closePreviewOf(files)
      toast.success(t('files:deleted'))
      setConfirmDeleteFolder(null)
      await load()
      loadStorage()
    } catch (error) {
      if (removedIds.length) {
        useConversations.getState().markAttachmentsDeleted(removedIds, node.files[0]?.conversation_id || undefined)
        closePreviewOf(files.filter((file) => removedIds.includes(file.id)))
        await load()
      }
      toast.error(error instanceof ApiError ? error.message : t('common:actions.failed'))
    } finally {
      setBusy(false)
    }
  }

  const runDelete = async (file: ApiAdminFile) => {
    setBusy(true)
    try {
      await authApi.deleteMyFiles([{ source: file.source, id: file.id }])
      useConversations.getState().markAttachmentsDeleted([file.id], file.conversation_id || undefined)
      closePreviewOf([file])
      toast.success(t('files:deleted'))
      setConfirmDelete(null)
      await load()
      loadStorage()
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('common:actions.failed'))
    } finally {
      setBusy(false)
    }
  }

  const dateFormat = useMemo(() => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }), [i18n.language])
  const fileTree = useMemo(
    () => fileFolderTree(rows, (file) => ({ relPath: file.rel_path, size: file.size_bytes })),
    [rows],
  )

  const quota = storage?.quota_bytes ?? 0
  const used = storage?.used_bytes ?? 0
  const storagePercent = quota > 0 ? Math.min(100, (used / quota) * 100) : 0
  const pageCount = Math.ceil(total / PAGE_SIZE)
  const activeFilterCount =
    (fileType !== 'all' ? 1 : 0) + (origin !== ALL ? 1 : 0) + (sort !== 'created_at' || order !== 'desc' ? 1 : 0)
  const filtersActive = Boolean(searchDebounced) || origin !== ALL || fileType !== 'all'
  // A refetch keeps the current rows visible (dimmed) instead of collapsing the
  // list back into skeletons.
  const firstLoad = loading && rows.length === 0 && !listError
  const refreshing = loading && !firstLoad
  const resetFilters = () => {
    setSearch('')
    setFileType('all')
    setOrigin(ALL)
    setSort('created_at')
    setOrder('desc')
  }

  const rowProps: Omit<RowContext, 'depth'> = {
    openUrl,
    downloading,
    dateFormat,
    expanded: expandedFolders,
    onToggle: (path) =>
      setExpandedFolders((current) => {
        const next = new Set(current)
        if (next.has(path)) next.delete(path)
        else next.add(path)
        return next
      }),
    onOpen: openPreview,
    onDownload: (file) => void download(file),
    onDelete: setConfirmDelete,
    onDeleteFolder: setConfirmDeleteFolder,
  }
  const deletingArtifact = confirmDeleteFolder
    ? folderFiles(confirmDeleteFolder).some((file) => file.origin === 'artifact')
    : confirmDelete?.origin === 'artifact'

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--color-bg)] text-[var(--color-fg)]">
      <ContentHeader
        title={t('files:title')}
        actions={
          <StorageMeter
            loaded={storage !== null}
            quota={quota}
            percent={storagePercent}
            label={
              quota > 0
                ? t('files:storage.usedOf', { used: formatBytes(used), quota: formatBytes(quota) })
                : t('files:storage.usedUnlimited', { used: formatBytes(used) })
            }
            title={t('files:storage.title')}
            hint={storagePercent >= 90 ? t('files:storage.nearFull') : t('files:storage.note')}
            percentLabel={t('files:storage.percent', { percent: Math.round(storagePercent) })}
          />
        }
      />
      <div className="relative min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[var(--layout-content-max-w)] px-5 pb-24 pt-5 sm:px-8 sm:pt-6">
          {/* Same control strip as Knowledge bases: search left, count right. */}
          <div className="flex flex-col gap-2.5 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-2 sm:max-w-sm sm:flex-1">
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                leadingIcon={<Search size={14} aria-hidden />}
                placeholder={t('files:searchPlaceholder')}
                aria-label={t('files:searchPlaceholder')}
                wrapperClassName="min-w-0 flex-1"
              />
              <FileFiltersPopover
                fileType={fileType}
                onFileTypeChange={setFileType}
                origin={origin}
                onOriginChange={setOrigin}
                sort={sort}
                order={order}
                onSortChange={(nextSort, nextOrder) => {
                  setSort(nextSort)
                  setOrder(nextOrder)
                }}
                activeCount={activeFilterCount}
                onReset={() => {
                  setFileType('all')
                  setOrigin(ALL)
                  setSort('created_at')
                  setOrder('desc')
                }}
              />
            </div>
            {firstLoad ? (
              <Skeleton shape="line" className="h-3 w-14" />
            ) : (
              <span className="text-[12.5px] tabular-nums text-[var(--color-fg-subtle)]">
                {t('files:total', { count: total })}
              </span>
            )}
          </div>

          {listError && rows.length > 0 ? (
            <ErrorState size="inline" className="mb-2" description={listError} retry={() => void load()} />
          ) : null}
          {firstLoad ? (
            <FileListSkeleton label={t('files:list.loading')} />
          ) : listError && rows.length === 0 ? (
            <ErrorState className="mt-6" description={listError} retry={() => void load()} />
          ) : rows.length === 0 ? (
            <EmptyState
              className="mt-6"
              illustrated={!filtersActive}
              icon={filtersActive ? <Search size={20} aria-hidden /> : <FolderOpen size={20} aria-hidden />}
              title={filtersActive ? t('files:list.emptyFilteredTitle') : t('files:empty.title')}
              description={filtersActive ? t('files:list.emptyFilteredBody') : t('files:empty.body')}
              action={filtersActive ? (
                <Button variant="secondary" size="sm" onClick={resetFilters}>
                  {t('files:list.clearFilters')}
                </Button>
              ) : undefined}
            />
          ) : (
            <ul
              className={cn('mt-1 flex flex-col transition-opacity duration-150', refreshing && 'opacity-60')}
              aria-busy={refreshing || undefined}
              aria-label={t('files:accessibility.fileList')}
            >
              {fileTree.folders.map((folder) => (
                <FolderRows key={`folder:${folder.path}`} node={folder} {...rowProps} depth={0} />
              ))}
              {fileTree.rootFiles.map((file) => (
                <FileRow key={rowKey(file)} file={file} {...rowProps} depth={0} />
              ))}
            </ul>
          )}

          {pageCount > 1 ? <Pagination page={page} pageCount={pageCount} onPage={setPage} className="mt-4" /> : null}
        </div>
      </div>

      <Dialog
        open={confirmDelete !== null || confirmDeleteFolder !== null}
        onOpenChange={(open) => {
          if (open || busy) return
          setConfirmDelete(null)
          setConfirmDeleteFolder(null)
        }}
      >
        <DialogContent size="sm" closeDisabled={busy}>
          <DialogHeader>
            <DialogTitle>{confirmDeleteFolder ? t('files:confirmFolderTitle') : t('files:confirmTitle')}</DialogTitle>
            <DialogDescription className="break-words">
              {confirmDeleteFolder
                ? t('files:confirmFolderBody', { count: confirmDeleteFolder.fileCount, name: confirmDeleteFolder.name })
                : confirmDelete?.recording_status ? t('chat:recording.delete', { name: confirmDelete.filename }) : t('files:confirmBody', { name: confirmDelete?.filename ?? '' })}
              {deletingArtifact ? (
                <span className="mt-2 block">{t(confirmDeleteFolder ? 'files:artifactFolderNote' : 'files:artifactFileNote')}</span>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                setConfirmDelete(null)
                setConfirmDeleteFolder(null)
              }}
              disabled={busy}
            >
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="destructive"
              loading={busy}
              leadingIcon={<Trash2 size={14} aria-hidden />}
              onClick={() => {
                if (confirmDeleteFolder) void runDeleteFolder(confirmDeleteFolder)
                else if (confirmDelete) void runDelete(confirmDelete)
              }}
            >
              {t('common:actions.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** Storage use, compact enough for the page header on every width. */
function StorageMeter({
  loaded,
  quota,
  percent,
  label,
  title,
  hint,
  percentLabel,
}: {
  loaded: boolean
  quota: number
  percent: number
  label: string
  title: string
  hint: string
  percentLabel: string
}) {
  const nearFull = quota > 0 && percent >= 90
  if (!loaded) return <Skeleton shape="line" className="h-3 w-28" />
  return (
    <Tooltip content={hint}>
      <div
        className="flex min-w-0 items-center gap-2.5 rounded-[8px] px-1 py-1 text-[12.5px] tabular-nums"
        tabIndex={0}
        aria-label={`${title}: ${label}`}
      >
        <span className={cn('truncate', nearFull ? 'text-[var(--color-danger)]' : 'text-[var(--color-fg-muted)]')}>{label}</span>
        {quota > 0 ? (
          <span
            className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-[var(--color-bg-muted)] max-[360px]:hidden"
            role="progressbar"
            aria-label={title}
            aria-valuetext={percentLabel}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(percent)}
          >
            <span
              className={cn(
                'block h-full rounded-full transition-[width] duration-300',
                nearFull ? 'bg-[var(--color-danger)]' : 'bg-[var(--color-accent)]',
              )}
              style={{ width: `${Math.max(percent, percent > 0 ? 3 : 0)}%` }}
            />
          </span>
        ) : null}
      </div>
    </Tooltip>
  )
}

/** "From: <knowledge base | conversation | Artifacts>", linking where the file lives. */
function FileSource({ file }: { file: ApiAdminFile }) {
  const { t } = useTranslation('files')
  const Icon = file.origin === 'kb' ? Database : file.origin === 'artifact' ? AppWindow : MessageSquare
  const label = file.origin === 'kb'
    ? file.kb_name || t('origin.kb')
    : file.origin === 'artifact' ? t('origin.artifact') : t('origin.conversation')
  const to = file.origin === 'kb'
    ? (file.kb_id ? `/kb/${file.kb_id}` : '')
    : file.origin === 'conversation' && file.conversation_id ? `/chat/${file.conversation_id}` : ''
  const content = (
    <>
      <Icon size={11} className="shrink-0" aria-hidden />
      <span className="truncate">{label}</span>
    </>
  )
  if (!to) return <span className="inline-flex min-w-0 items-center gap-1">{content}</span>
  return (
    <Link
      to={to}
      className="relative z-[1] inline-flex min-w-0 items-center gap-1 rounded-[4px] hover:text-[var(--color-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
    >
      {content}
    </Link>
  )
}

/** Same row geometry as FileRow so the first paint does not shift. */
function FileListSkeleton({ label }: { label: string }) {
  return (
    <div className="mt-1 space-y-0.5" role="status" aria-label={label}>
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="flex min-h-16 items-center gap-3 py-2.5">
          <Skeleton className="size-8 shrink-0 rounded-[8px]" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton shape="line" className="h-3.5" style={{ width: `${46 - (index % 3) * 8}%` }} />
            <Skeleton shape="line" className="h-3 w-24" />
          </div>
          <Skeleton shape="line" className="hidden h-3 w-32 sm:block" />
        </div>
      ))}
      <span className="sr-only">{label}</span>
    </div>
  )
}

interface RowContext {
  depth: number
  openUrl: string
  downloading: string
  dateFormat: Intl.DateTimeFormat
  expanded: Set<string>
  onToggle: (path: string) => void
  onOpen: (file: ApiAdminFile) => void
  onDownload: (file: ApiAdminFile) => void
  onDelete: (file: ApiAdminFile) => void
  onDeleteFolder: (node: FolderTreeNode<ApiAdminFile>) => void
}

// Rows bleed into the page gutter like the knowledge-base list, so the tiles
// line up with the search field above. A nested row indents by one tile + gap.
const ROW_CLASS =
  'group/row relative grid min-h-16 items-center gap-x-3 rounded-[8px] py-2.5 pr-1.5 transition-colors -mx-2.5 sm:-mx-3 ' +
  'pl-[calc(0.625rem+var(--depth)*1.75rem)] sm:pl-[calc(0.75rem+var(--depth)*2.75rem)] ' +
  'grid-cols-[2rem_minmax(0,1fr)_auto] sm:grid-cols-[2rem_minmax(0,1fr)_auto_auto] hover:bg-[var(--color-bg-muted)]'
const ROW_TITLE_CLASS =
  'block max-w-full truncate rounded-[4px] text-left text-[14px] font-medium leading-5 text-[var(--color-fg)] ' +
  'after:absolute after:inset-0 after:rounded-[8px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-[var(--color-ring)]'
// Actions sit above the stretched title button. With a fine pointer they show on
// hover/focus; on touch they are always visible.
const ROW_ACTIONS_CLASS =
  'relative z-[1] flex min-w-16 items-center justify-end [@media(pointer:coarse)]:min-w-[5.5rem] [@media(hover:hover)_and_(pointer:fine)]:opacity-0 ' +
  '[@media(hover:hover)_and_(pointer:fine)]:group-hover/row:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-focus-within/row:opacity-100'
const ICON_BUTTON_CLASS = 'text-[var(--color-fg-subtle)] [@media(pointer:coarse)]:size-11'

function depthStyle(depth: number): CSSProperties {
  return { '--depth': depth } as CSSProperties
}

function FileRow({ file, depth, openUrl, downloading, dateFormat, onOpen, onDownload, onDelete }: RowContext & { file: ApiAdminFile }) {
  const { t } = useTranslation(['files', 'common', 'chat'])
  const Icon = fileTypeIcon(file.filename, file.mime_type)
  const selected = openUrl === fileContentUrl(file)
  const size = formatBytes(file.size_bytes)
  const date = dateFormat.format(new Date(file.created_at * 1000))
  return (
    <li>
      <div className={cn(ROW_CLASS, selected && 'bg-[var(--color-bg-muted)]')} style={depthStyle(depth)}>
        <span
          aria-hidden
          className={cn('inline-flex size-8 shrink-0 items-center justify-center rounded-[8px]', fileTypeTileClass(file.filename, file.mime_type))}
        >
          <Icon size={15} />
        </span>
        <div className="min-w-0">
          <button
            type="button"
            className={ROW_TITLE_CLASS}
            title={file.filename}
            aria-current={selected || undefined}
            onClick={() => onOpen(file)}
          >
            {file.filename}
          </button>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px] leading-4 text-[var(--color-fg-subtle)]">
            <span className="shrink-0 tabular-nums sm:hidden">{size}</span>
            <span aria-hidden className="opacity-50 sm:hidden">·</span>
            {file.recording_status && <span className="truncate">{recordingStatus(t, file.recording_status, file.recording_cancelled ? 'recording_cancelled' : undefined)} · </span>}
            <FileSource file={file} />
          </div>
        </div>
        <span className="hidden whitespace-nowrap pl-4 text-[12px] tabular-nums text-[var(--color-fg-subtle)] sm:block">
          {size} · {date}
        </span>
        <div className={ROW_ACTIONS_CLASS}>
          <Tooltip content={t('files:preview.download')}>
            <Button
              variant="ghost"
              size="icon-sm"
              className={ICON_BUTTON_CLASS}
              loading={downloading === rowKey(file)}
              aria-label={`${t('files:preview.download')}: ${file.filename}`}
              onClick={() => onDownload(file)}
            >
              <Download size={15} aria-hidden />
            </Button>
          </Tooltip>
          <Tooltip content={t('common:actions.delete')}>
            <Button
              variant="ghost"
              size="icon-sm"
              className={cn(ICON_BUTTON_CLASS, 'hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)]')}
              aria-label={`${t('common:actions.delete')}: ${file.filename}`}
              onClick={() => onDelete(file)}
            >
              <Trash2 size={15} aria-hidden />
            </Button>
          </Tooltip>
        </div>
      </div>
    </li>
  )
}

/**
 * A directory row plus, when open, its subdirectories and files. This is what
 * turns an uploaded folder back into the one thing the user picked.
 */
function FolderRows({ node, ...context }: RowContext & { node: FolderTreeNode<ApiAdminFile> }) {
  const { t } = useTranslation(['files', 'common', 'chat'])
  const { depth, expanded, onToggle, onDeleteFolder } = context
  const open = expanded.has(node.path)
  const summary = t('files:folderSummary', { count: node.fileCount, size: formatBytes(node.size) })
  return (
    <li className="flex flex-col">
      <div className={ROW_CLASS} style={depthStyle(depth)}>
        <span
          aria-hidden
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-[var(--color-warning-soft)] text-[var(--color-warning)]"
        >
          {open ? <FolderOpen size={15} /> : <FolderIcon size={15} />}
        </span>
        <div className="min-w-0">
          <button
            type="button"
            className={cn(ROW_TITLE_CLASS, 'inline-flex items-center gap-1')}
            title={node.path}
            aria-expanded={open}
            aria-label={t(open ? 'files:folder.collapse' : 'files:folder.expand', { folder: node.name })}
            onClick={() => onToggle(node.path)}
          >
            <span className="truncate">{node.name}</span>
            <ChevronRight
              size={14}
              aria-hidden
              className={cn('shrink-0 text-[var(--color-fg-subtle)] transition-transform duration-150 motion-reduce:transition-none', open && 'rotate-90')}
            />
          </button>
          <p className="mt-0.5 truncate text-[12px] leading-4 tabular-nums text-[var(--color-fg-subtle)] sm:hidden">{summary}</p>
        </div>
        <span className="hidden whitespace-nowrap pl-4 text-[12px] tabular-nums text-[var(--color-fg-subtle)] sm:block">{summary}</span>
        <div className={ROW_ACTIONS_CLASS}>
          <Tooltip content={t('files:folder.remove', { folder: node.name })}>
            <Button
              variant="ghost"
              size="icon-sm"
              className={cn(ICON_BUTTON_CLASS, 'hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)]')}
              aria-label={t('files:folder.remove', { folder: node.name })}
              onClick={() => onDeleteFolder(node)}
            >
              <Trash2 size={15} aria-hidden />
            </Button>
          </Tooltip>
        </div>
      </div>
      {open ? (
        <ul className="flex flex-col">
          {node.children.map((child) => (
            <FolderRows key={`folder:${child.path}`} node={child} {...context} depth={depth + 1} />
          ))}
          {node.files.map((file) => (
            <FileRow key={rowKey(file)} file={file} {...context} depth={depth + 1} />
          ))}
        </ul>
      ) : null}
    </li>
  )
}
