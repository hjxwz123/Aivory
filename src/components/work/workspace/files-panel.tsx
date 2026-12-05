import { lazy, Suspense, useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AppWindow, ArrowLeft, ChevronRight, Copy, ExternalLink, FileSearch as FileSearchIcon, Folder, FolderOpen, Image as ImageIcon, Loader2, MoreHorizontal, Pencil, Search, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { toast } from '@/hooks/use-toast'
import { AgentError } from '@/lib/desktop-agent'
import { isLocalPreviewAddress, requestWorkPreview, workPreviewBridge } from '@/lib/work-preview'
import { fileIconFor } from '@/lib/file-icon'
import { cn } from '@/lib/utils'
import type { EditedContent } from '@/components/files/editors/editor-types'
import { workErrorMessage } from '../work-errors'
import { WorkEmptyState, WorkGitLetter, WorkIconButton, WorkNotice, WorkPathLabel, WorkSegmented } from '../work-ui'
import { resolveWorkspaceLink } from './workspace-links'
import { workspaceCall, type FileEntry, type FileList, type FileRead, type FileSearch, type FileStatus, type WorkspacePanelProps } from './workspace-api'

const Editor = lazy(() => import('@/components/files/editors/codemirror-editor'))
const DocumentPreview = lazy(() => import('@/components/files/document-preview').then((module) => ({ default: module.DocumentPreview })))
const Markdown = lazy(() => import('@/components/chat/markdown').then((module) => ({ default: module.Markdown })))
const SandboxedHtmlFrame = lazy(() => import('@/components/html/sandboxed-html-frame').then((module) => ({ default: module.SandboxedHtmlFrame })))

/** Files shown rendered: text ones (with a source view) and binary documents. */
type Rendering = 'markdown' | 'html' | 'svg' | 'document'
const RENDERED: Record<string, Rendering> = {
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
  html: 'html', htm: 'html', xhtml: 'html', svg: 'svg',
  pdf: 'document', docx: 'document', pptx: 'document', xlsx: 'document', xlsm: 'document',
}
function renderingOf(path: string): Rendering | undefined {
  const name = path.split('/').pop() ?? path
  const dot = name.lastIndexOf('.')
  return dot > 0 ? RENDERED[name.slice(dot + 1).toLowerCase()] : undefined
}

const MARKDOWN_IMAGE = /(!\[[^\]]*\]\()(\s*<?)([^)\s>]+)(>?)/g
const MAX_INLINE_IMAGES = 12
const MAX_INLINE_IMAGE_BYTES = 3 * 1024 * 1024

function base64Buffer(data: string): ArrayBuffer {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes.buffer
}

const STATE_LETTER: Record<string, string> = { added: 'A', modified: 'M', deleted: 'D', untracked: '?', conflict: 'U' }

function Highlight({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1
  if (at < 0) return <>{text}</>
  return <>{text.slice(0, at)}<mark className="rounded-[3px] bg-[var(--color-accent-soft)] px-px text-[var(--color-fg)]">{text.slice(at, at + query.length)}</mark>{text.slice(at + query.length)}</>
}

export default function FilesPanel({ sessionId, revision, active }: WorkspacePanelProps & { active: boolean }) {
  const { t } = useTranslation('work')
  const [expanded, setExpanded] = useState<string[]>([''])
  const [tree, setTree] = useState<Record<string, FileList>>({})
  const [status, setStatus] = useState<FileStatus>()
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<'name' | 'content'>('name')
  const [search, setSearch] = useState<FileSearch>()
  const [path, setPath] = useState<string>()
  const [preview, setPreview] = useState<FileRead>()
  const [view, setView] = useState<'rendered' | 'source'>('rendered')
  const [draft, setDraft] = useState<EditedContent | null>(null)
  const [editing, setEditing] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [saving, setSaving] = useState(false)
  const [treeError, setTreeError] = useState<unknown>()
  const [searchError, setSearchError] = useState<unknown>()
  const [previewError, setPreviewError] = useState<unknown>()
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    if (!active) return
    let valid = true
    setTreeError(undefined)
    // Bound concurrency when a session has many expanded folders.
    const load = async () => {
      const next: [string, FileList][] = []
      for (let index = 0; index < expanded.length && valid; index += 8) {
        const batch = await Promise.allSettled(expanded.slice(index, index + 8).map(async (dir): Promise<[string, FileList]> =>
          [dir, await workspaceCall<FileList>(sessionId, 'files.list', { path: dir })]))
        for (const item of batch) {
          if (item.status === 'fulfilled') next.push(item.value)
          else if (valid) setTreeError(item.reason)
        }
      }
      if (valid) setTree(Object.fromEntries(next))
    }
    void load()
    void workspaceCall<FileStatus>(sessionId, 'files.status').then(
      (value) => { if (valid) setStatus(value) },
      () => { /* Decorations are optional (no Git, or Git failed). */ },
    )
    return () => { valid = false }
  }, [sessionId, active, expanded, revision, refresh])

  useEffect(() => {
    if (!active || !query.trim()) return
    let valid = true
    const timer = window.setTimeout(() => {
      void workspaceCall<FileSearch>(sessionId, 'files.search', { query: query.trim(), mode }).then(
        (value) => { if (valid) { setSearch(value); setSearchError(undefined) } },
        (error: unknown) => { if (valid) setSearchError(error) },
      )
    }, 200)
    return () => { valid = false; window.clearTimeout(timer) }
  }, [sessionId, active, query, mode, revision, refresh])

  useEffect(() => {
    if (!active || !path || editing) return
    let valid = true
    const request = renderingOf(path) === 'document'
      ? workspaceCall<FileRead>(sessionId, 'files.document', { path })
      : workspaceCall<FileRead>(sessionId, 'files.read', { path, editor: true })
    void request.then(
      (value) => { if (valid) { setPreview(value); setPreviewError(undefined) } },
      (error: unknown) => { if (valid) setPreviewError(error) },
    )
    return () => { valid = false }
  }, [sessionId, active, path, editing, revision, refresh])

  const source = preview?.kind === 'text' ? preview.text : undefined
  const bytes = useMemo(() => source === undefined ? undefined : new TextEncoder().encode(source).buffer, [source])
  const documentData = preview?.kind === 'document' ? preview.data : undefined
  const documentBytes = useMemo(() => documentData === undefined ? undefined : base64Buffer(documentData), [documentData])
  const rendering = path ? renderingOf(path) : undefined
  const markdown = useInlineImages(sessionId, path, rendering === 'markdown' && view === 'rendered' ? source : undefined)
  const decorations = useMemo(() => new Map(status?.entries.map((item) => [item.path, item.state])), [status])
  const changedDirs = useMemo(() => {
    const dirs = new Set<string>()
    for (const entry of status?.entries ?? []) {
      if (entry.state === 'ignored') continue
      const parts = entry.path.replace(/\/$/, '').split('/')
      for (let index = 1; index < parts.length; index++) dirs.add(parts.slice(0, index).join('/'))
      if (entry.path.endsWith('/')) dirs.add(entry.path.slice(0, -1))
    }
    return dirs
  }, [status])

  const open = (next: string | undefined) => {
    if (saving || (draft && !window.confirm(t('workspace.files.discardPrompt')))) return
    setPath(next)
    setPreview(undefined)
    setView('rendered')
    setPreviewError(undefined)
    setDraft(null)
    setEditing(false)
    setConflict(false)
    setRefresh((value) => value + 1)
  }

  const save = async () => {
    if (!path || !draft || preview?.kind !== 'text' || saving) return
    setSaving(true)
    setPreviewError(undefined)
    try {
      let text = await draft.bytes.text()
      // CodeMirror normalizes line endings internally.
      if (preview.text.includes('\r\n') && !preview.text.replaceAll('\r\n', '').includes('\n')) {
        text = text.replace(/\r?\n/g, '\r\n')
      }
      const { version, size } = await workspaceCall<{ version: string; size: number }>(sessionId, 'files.write', { path, text, version: preview.version })
      setPreview({ path, kind: 'text', size, text, version })
      setDraft(null)
      setEditing(false)
      setConflict(false)
      toast.success(t('workspace.files.saved'))
      setRefresh((value) => value + 1)
    } catch (error) {
      if (error instanceof AgentError && error.code === 'conflict') setConflict(true)
      else setPreviewError(error)
    } finally { setSaving(false) }
  }

  const copyPath = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      toast.success(t('workspace.files.pathCopied'))
    } catch { /* Clipboard may be unavailable. */ }
  }

  /** Opens the file with the system's default app, or shows it in the file manager. */
  const openOutside = async (value: string, reveal: boolean) => {
    try {
      await workspaceCall(sessionId, reveal ? 'files.reveal' : 'files.open', { path: value })
    } catch (error) {
      const code = error instanceof AgentError ? error.code : ''
      toast.error(code === 'runnable_file' ? t('workspace.files.runnable')
        : code === 'open_failed' ? t('workspace.files.openFailed') : workErrorMessage(t, error))
    }
  }

  /** Links in a rendered Markdown file: workspace files open here, local servers in the preview. */
  const followLink = (event: ReactMouseEvent<HTMLElement>) => {
    if (!path || event.defaultPrevented || event.button !== 0) return
    const link = (event.target as Element | null)?.closest?.('a[href]')
    if (!(link instanceof HTMLAnchorElement)) return
    const href = link.getAttribute('href') ?? ''
    if (/^https?:/i.test(href)) {
      if (!event.metaKey && !event.ctrlKey && isLocalPreviewAddress(href) && workPreviewBridge()) {
        event.preventDefault()
        requestWorkPreview(href)
      }
      return
    }
    // Anything else would navigate the app itself.
    event.preventDefault()
    const target = resolveWorkspaceLink(path, href)
    if (target) open(target)
  }

  const toggle = (dir: string) => setExpanded((previous) => previous.includes(dir)
    ? previous.filter((item) => item !== dir && !item.startsWith(dir + '/'))
    : [...previous, dir])

  // ---- File view --------------------------------------------------------------------

  if (path) {
    const FileIcon = fileIconFor(path.split('/').pop() ?? path)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-10 min-w-0 shrink-0 items-center gap-1.5 px-3 pb-1.5">
          <WorkIconButton size="sm" label={t('workspace.back')} disabled={saving} onClick={() => open(undefined)}><ArrowLeft size={15} aria-hidden /></WorkIconButton>
          <FileIcon size={14} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
          <WorkPathLabel path={path} />
          {!editing && preview?.kind === 'text' && rendering && rendering !== 'document' && (
            <WorkSegmented label={t('workspace.files.view.label')} value={view} onChange={setView}
              options={[{ value: 'rendered', label: t('workspace.files.view.rendered') }, { value: 'source', label: t('workspace.files.view.source') }]} />
          )}
          {!editing && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <WorkIconButton size="sm" label={t('workspace.files.more')} className="data-[state=open]:bg-[var(--color-bg-muted)]">
                  <MoreHorizontal size={14} aria-hidden />
                </WorkIconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void openOutside(path, false)}>
                  <AppWindow size={14} aria-hidden />{t('workspace.files.openDefault')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void openOutside(path, true)}>
                  <FolderOpen size={14} aria-hidden />{t('workspace.files.reveal')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void copyPath(path)}>
                  <Copy size={14} aria-hidden />{t('workspace.files.copyPath')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {preview?.kind === 'text' && !editing && (
            <Button size="xs" variant="secondary" leadingIcon={<Pencil size={12} aria-hidden />} onClick={() => setEditing(true)}>{t('workspace.files.edit')}</Button>
          )}
          {editing && <>
            <Button size="xs" variant="ghost" disabled={saving} onClick={() => open(path)}>{t('settings.cancel')}</Button>
            <Button size="xs" disabled={!draft || conflict} loading={saving} onClick={() => void save()}>{t('settings.save')}</Button>
          </>}
        </div>
        <div className="flex flex-col gap-2 px-3 empty:hidden">
          {conflict && (
            <WorkNotice tone="warning" action={<Button size="xs" variant="ghost" onClick={() => open(path)}>{t('workspace.files.reload')}</Button>}>
              {t('workspace.files.conflict')}
            </WorkNotice>
          )}
          {previewError != null && <WorkNotice tone="danger">{workErrorMessage(t, previewError)}</WorkNotice>}
        </div>
        {!preview && previewError == null && <Loading />}
        {preview?.kind === 'image' && (
          <div className="mx-2 mb-2 flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-[12px] bg-[var(--color-surface)] p-4 shadow-[var(--shadow-xs)]">
            <img src={`data:${preview.mimeType};base64,${preview.data}`} alt={path} className="max-h-full max-w-full rounded-[8px] object-contain" />
          </div>
        )}
        {(preview?.kind === 'unsupported' || preview?.kind === 'too-large') && (
          <WorkEmptyState icon={preview.kind === 'unsupported' ? ImageIcon : FileSearchIcon}
            title={t(preview.kind === 'unsupported' ? 'workspace.files.unsupported' : 'workspace.files.tooLarge')}
            description={t('workspace.files.openHint')}
            action={<Button size="xs" variant="secondary" leadingIcon={<ExternalLink size={12} aria-hidden />} onClick={() => void openOutside(path, false)}>{t('workspace.files.openDefault')}</Button>} />
        )}
        {preview?.kind === 'document' && documentBytes && (
          <div data-work-file-rendered="document" className="mx-2 mb-2 min-h-0 flex-1 overflow-hidden rounded-[12px] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]">
            <Suspense fallback={<Loading />}>
              <DocumentPreview name={path.split('/').pop() ?? path} data={documentBytes} />
            </Suspense>
          </div>
        )}
        {preview?.kind === 'text' && (editing && bytes ? (
          <div className="mx-2 mb-2 min-h-0 flex-1 overflow-hidden rounded-[12px] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]" onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
              event.preventDefault()
              if (!conflict) void save()
            }
          }}>
            <Suspense fallback={<Loading />}>
              <Editor name={path} data={bytes} onChange={setDraft} />
            </Suspense>
          </div>
        ) : view === 'rendered' && rendering && rendering !== 'document' ? (
          <RenderedText rendering={rendering} path={path} text={rendering === 'markdown' ? markdown : preview.text} onClick={followLink} />
        ) : <TextViewer text={preview.text} />)}
      </div>
    )
  }

  // ---- Tree and search ------------------------------------------------------------------

  const term = query.trim()
  const renderEntry = (entry: FileEntry, depth: number): ReactNode => {
    const folder = entry.kind === 'directory'
    const isOpen = folder && expanded.includes(entry.path)
    const state = decorations.get(folder ? entry.path + '/' : entry.path)
    const Icon = folder ? (isOpen ? FolderOpen : Folder) : fileIconFor(entry.name)
    const letter = state ? STATE_LETTER[state] : undefined
    return (
      <li key={entry.path}>
        <button type="button" title={entry.path} disabled={entry.kind === 'other'} aria-expanded={folder ? isOpen : undefined}
          onClick={() => folder ? toggle(entry.path) : open(entry.path)}
          style={{ paddingLeft: `${6 + depth * 14}px` }}
          className="interactive flex h-8 w-full min-w-0 items-center gap-1.5 rounded-[9px] pr-2 text-left hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring)] disabled:opacity-50">
          <span className="inline-flex size-3.5 shrink-0 items-center justify-center text-[var(--color-fg-faint)]" aria-hidden>
            {folder && <ChevronRight size={12} className={cn('transition-transform duration-150 motion-reduce:transition-none', isOpen && 'rotate-90')} />}
          </span>
          <Icon size={14} aria-hidden className={cn('shrink-0', folder ? 'text-[var(--color-accent)] opacity-80' : 'text-[var(--color-fg-subtle)]')} />
          <span className={cn('min-w-0 flex-1 truncate text-[13px]', state === 'ignored' ? 'text-[var(--color-fg-faint)]' : 'text-[var(--color-fg)]')}>{entry.name}</span>
          {letter ? <WorkGitLetter letter={letter} title={t(`workspace.files.state.${state}`)} />
            : folder && changedDirs.has(entry.path) ? <span aria-hidden className="mr-1.5 size-1.5 shrink-0 rounded-full bg-[var(--color-warning)]" /> : null}
        </button>
        {isOpen && (
          <ul>
            {tree[entry.path]?.entries.map((child) => renderEntry(child, depth + 1))}
            {!tree[entry.path] && <li style={{ paddingLeft: `${26 + depth * 14}px` }} className="py-1 text-[12px] text-[var(--color-fg-faint)]">{t('workspace.loading')}</li>}
            {tree[entry.path]?.truncated && <li style={{ paddingLeft: `${26 + depth * 14}px` }} className="py-1 text-[12px] text-[var(--color-fg-subtle)]">{t('workspace.truncated')}</li>}
          </ul>
        )}
      </li>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 px-3 pb-2">
        <label className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-[10px] bg-[var(--color-surface)] px-2.5 shadow-[var(--shadow-xs)] focus-within:ring-2 focus-within:ring-[var(--color-ring)]">
          <Search size={13} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
          <input type="search" value={query} maxLength={200} placeholder={t('workspace.files.search')} aria-label={t('workspace.files.search')}
            onChange={(event) => { setQuery(event.target.value); setSearch(undefined); setSearchError(undefined) }}
            onKeyDown={(event) => { if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery('') } }}
            className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-[var(--color-fg)] outline-none placeholder:text-[var(--color-fg-faint)] [&::-webkit-search-cancel-button]:hidden" />
          {query && (
            <button type="button" aria-label={t('workspace.files.clearSearch')} onClick={() => setQuery('')}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[var(--color-fg-subtle)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]">
              <X size={12} aria-hidden />
            </button>
          )}
        </label>
        <WorkSegmented label={t('workspace.files.searchMode')} value={mode}
          onChange={(value) => { setMode(value); setSearch(undefined); setSearchError(undefined) }}
          options={[{ value: 'name', label: t('workspace.files.name') }, { value: 'content', label: t('workspace.files.content') }]} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-2">
        {term ? (
          <>
            {searchError != null && <WorkNotice tone="danger" className="mx-1.5">{workErrorMessage(t, searchError)}</WorkNotice>}
            {!search && searchError == null && <Loading />}
            {search && !search.results.length && <WorkEmptyState icon={FileSearchIcon} title={t('workspace.files.noResults')} />}
            <ul className="flex flex-col gap-px">{search?.results.map((item) => {
              const Icon = fileIconFor(item.path.split('/').pop() ?? item.path)
              return (
                <li key={`${item.path}:${item.line ?? ''}`}>
                  <button type="button" onClick={() => open(item.path)} title={item.path}
                    className="interactive flex w-full min-w-0 flex-col gap-0.5 rounded-[9px] px-2 py-1.5 text-left hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring)]">
                    <span className="flex w-full min-w-0 items-center gap-2">
                      <Icon size={14} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
                      <WorkPathLabel path={item.path} />
                      {item.line != null && <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--color-fg-faint)]">:{item.line}</span>}
                    </span>
                    {item.text && (
                      <span className="w-full truncate pl-[22px] font-mono text-[11.5px] text-[var(--color-fg-muted)]"><Highlight text={item.text.trim()} query={term} /></span>
                    )}
                  </button>
                </li>
              )
            })}</ul>
            {search?.truncated && <p className="px-2 pt-2 text-[12px] text-[var(--color-fg-subtle)]">{t('workspace.truncated')}</p>}
          </>
        ) : (
          <>
            {treeError != null && <WorkNotice tone="danger" className="mx-1.5">{workErrorMessage(t, treeError)}</WorkNotice>}
            {!tree[''] && treeError == null && <Loading />}
            {tree['']?.entries.length === 0 && <WorkEmptyState icon={Folder} title={t('workspace.files.empty')} />}
            <ul>{tree['']?.entries.map((entry) => renderEntry(entry, 0))}</ul>
            {(tree['']?.truncated || status?.truncated) && <p className="px-2 pt-2 text-[12px] text-[var(--color-fg-subtle)]">{t('workspace.truncated')}</p>}
          </>
        )}
      </div>
    </div>
  )
}

function Loading() {
  const { t } = useTranslation('work')
  return (
    <div role="status" className="flex flex-1 items-center justify-center gap-2 py-10 text-[12.5px] text-[var(--color-fg-muted)]">
      <Loader2 size={14} aria-hidden className="animate-spin" />{t('workspace.loading')}
    </div>
  )
}

/** Read-only source with a line-number gutter; two text nodes keep big files cheap. */
function TextViewer({ text }: { text: string }) {
  const { t } = useTranslation('work')
  const gutter = useMemo(() => {
    const count = text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length
    let out = ''
    for (let line = 1; line <= Math.max(1, count); line++) out += line === 1 ? '1' : `\n${line}`
    return out
  }, [text])
  return (
    <div tabIndex={0} role="region" aria-label={t('workspace.files.source')}
      className="mx-2 mb-2 min-h-0 flex-1 overflow-auto overscroll-contain rounded-[12px] bg-[var(--color-surface)] py-2 shadow-[var(--shadow-xs)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring)]">
      <div className="flex min-w-max font-mono text-[12px] leading-[1.6]">
        <pre aria-hidden className="sticky left-0 shrink-0 select-none bg-[var(--color-surface)] pl-3 pr-3 text-right text-[var(--color-fg-faint)]">{gutter}</pre>
        <pre className="pr-6 text-[var(--color-code-fg)]">{text || ' '}</pre>
      </div>
    </div>
  )
}

/** Markdown, HTML and SVG files as they look, beside their source. */
function RenderedText({ rendering, path, text, onClick }: { rendering: Exclude<Rendering, 'document'>; path: string; text: string; onClick: (event: ReactMouseEvent<HTMLElement>) => void }) {
  const { t } = useTranslation('work')
  const frame = 'mx-2 mb-2 min-h-0 flex-1 rounded-[12px] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]'
  if (rendering === 'svg') {
    return (
      <div data-work-file-rendered="svg" className={cn(frame, 'flex items-center justify-center overflow-auto p-4')}>
        {/* As an image, an SVG's scripts never run. */}
        <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`} alt={path} className="max-h-full max-w-full object-contain" />
      </div>
    )
  }
  if (rendering === 'html') {
    return (
      <div data-work-file-rendered="html" className={cn(frame, 'overflow-hidden')}>
        <Suspense fallback={<Loading />}>
          <SandboxedHtmlFrame doc={text} title={path} className="h-full w-full" />
        </Suspense>
      </div>
    )
  }
  return (
    // Clicks are delegated to the links inside the rendered Markdown.
    <article data-work-file-rendered="markdown" aria-label={t('workspace.files.view.rendered')} onClick={onClick}
      className={cn(frame, 'overflow-auto overscroll-contain px-5 pb-5 pt-0.5')}>
      <Suspense fallback={<Loading />}>
        <Markdown content={text} className="prose-full" />
      </Suspense>
    </article>
  )
}

/**
 * The Markdown with its workspace images (e.g. README screenshots) inlined, as
 * the app cannot load them by path. Returns the text unchanged until they load.
 */
function useInlineImages(sessionId: string, path: string | undefined, text: string | undefined): string {
  const [inlined, setInlined] = useState<{ source: string; text: string }>()
  useEffect(() => {
    if (!path || text === undefined) return
    const wanted = new Set<string>()
    for (const match of text.matchAll(MARKDOWN_IMAGE)) {
      const target = resolveWorkspaceLink(path, match[3])
      if (target && wanted.size < MAX_INLINE_IMAGES) wanted.add(target)
    }
    if (!wanted.size) return
    let valid = true
    void Promise.allSettled([...wanted].map(async (target) => {
      const file = await workspaceCall<FileRead>(sessionId, 'files.read', { path: target })
      return file.kind === 'image' && file.size <= MAX_INLINE_IMAGE_BYTES ? [target, `data:${file.mimeType};base64,${file.data}`] as const : null
    })).then((results) => {
      if (!valid) return
      const urls = new Map(results.flatMap((result) => result.status === 'fulfilled' && result.value ? [result.value] : []))
      if (!urls.size) return
      const next = text.replace(MARKDOWN_IMAGE, (whole, start: string, open: string, href: string, close: string) => {
        const target = resolveWorkspaceLink(path, href)
        const url = target ? urls.get(target) : undefined
        return url ? `${start}${open}${url}${close}` : whole
      })
      setInlined({ source: text, text: next })
    })
    return () => { valid = false }
  }, [sessionId, path, text])
  return text === undefined ? '' : inlined?.source === text ? inlined.text : text
}
