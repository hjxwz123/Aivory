import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight, Folder, Search } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { AgentError } from '@/lib/desktop-agent'
import { fileIconFor } from '@/lib/file-icon'
import type { EditedContent } from '@/components/files/editors/editor-types'
import { workErrorMessage } from '../work-errors'
import { workspaceCall, type FileEntry, type FileList, type FileRead, type FileSearch, type FileStatus, type WorkspacePanelProps } from './workspace-api'

const Editor = lazy(() => import('@/components/files/editors/codemirror-editor'))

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
      (error: unknown) => { if (valid) setTreeError(error) },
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
    }, 180)
    return () => { valid = false; window.clearTimeout(timer) }
  }, [sessionId, active, query, mode, revision, refresh])

  useEffect(() => {
    if (!active || !path || editing) return
    let valid = true
    void workspaceCall<FileRead>(sessionId, 'files.read', { path, editor: true }).then(
      (value) => { if (valid) { setPreview(value); setPreviewError(undefined) } },
      (error: unknown) => { if (valid) setPreviewError(error) },
    )
    return () => { valid = false }
  }, [sessionId, active, path, editing, revision, refresh])

  const source = preview?.kind === 'text' ? preview.text : undefined
  const bytes = useMemo(() => source === undefined ? undefined : new TextEncoder().encode(source).buffer, [source])
  const decorations = useMemo(() => new Map(status?.entries.map((item) => [item.path, item.state])), [status])

  const open = (next: string | undefined) => {
    if (saving || (draft && !window.confirm(t('workspace.files.discardPrompt')))) return
    setPath(next)
    setPreview(undefined)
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
      setRefresh((value) => value + 1)
    } catch (error) {
      if (error instanceof AgentError && error.code === 'conflict') setConflict(true)
      else setPreviewError(error)
    } finally { setSaving(false) }
  }

  const toggle = (dir: string) => setExpanded((previous) => previous.includes(dir)
    ? previous.filter((item) => item !== dir && !item.startsWith(dir + '/'))
    : [...previous, dir])

  const renderEntry = (entry: FileEntry) => {
    const FileIcon = fileIconFor(entry.name)
    const folder = entry.kind === 'directory'
    const isOpen = folder && expanded.includes(entry.path)
    const state = decorations.get(folder ? entry.path + '/' : entry.path)
    return (
      <li key={entry.path}>
        <button type="button" title={entry.path} disabled={entry.kind === 'other'} aria-expanded={folder ? isOpen : undefined}
          aria-pressed={folder ? undefined : path === entry.path}
          onClick={() => folder ? toggle(entry.path) : open(entry.path)}
          className="interactive flex w-full min-w-0 items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[13px] hover:bg-[var(--color-bg-muted)] aria-pressed:bg-[var(--color-bg-muted)] disabled:opacity-50">
          <span className="flex size-3 shrink-0 items-center text-[var(--color-fg-subtle)]" aria-hidden>
            {folder && (isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />)}
          </span>
          {folder ? <Folder size={15} className="shrink-0 text-[var(--color-fg-subtle)]" aria-hidden /> : <FileIcon size={15} className="shrink-0 text-[var(--color-fg-subtle)]" aria-hidden />}
          <span className="flex-1 truncate">{entry.name}</span>
          {state && <span className="shrink-0 text-[var(--color-fg-muted)]" title={t(`workspace.files.state.${state}`, { defaultValue: state })}>{t(`workspace.files.state.${state}`, { defaultValue: state })}</span>}
        </button>
        {isOpen && <ul className="ml-4">
          {tree[entry.path]?.entries.map(renderEntry)}
          {tree[entry.path]?.truncated && <li className="text-xs">{t('workspace.truncated')}</li>}
        </ul>}
      </li>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden px-4 pb-4 pt-2 text-sm">
      <div className="mb-2 flex gap-2">
        <Input type="search" value={query} maxLength={200} placeholder={t('workspace.files.search')} aria-label={t('workspace.files.search')}
          leadingIcon={<Search size={14} aria-hidden />}
          onChange={(event) => { setQuery(event.target.value); setSearch(undefined); setSearchError(undefined) }}
          wrapperClassName="h-8 flex-1 gap-1.5 px-2.5" className="text-[13px]" />
        <Select value={mode} onValueChange={(value) => {
          setMode(value === 'content' ? 'content' : 'name')
          setSearch(undefined)
          setSearchError(undefined)
        }}>
          <SelectTrigger aria-label={t('workspace.files.searchMode')} className="h-8 w-auto shrink-0 px-2.5 text-[13px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="name">{t('workspace.files.name')}</SelectItem>
            <SelectItem value="content">{t('workspace.files.content')}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className={path ? 'min-h-0 max-h-[35%] shrink-0 overflow-auto' : 'min-h-0 flex-1 overflow-auto'}>
        {query.trim() ? (
          <>
            {searchError != null && <p role="alert">{workErrorMessage(t, searchError)}</p>}
            {!search && searchError == null && <p role="status">{t('workspace.loading')}</p>}
            {search && !search.results.length && <p>{t('workspace.files.noResults')}</p>}
            <ul>{search?.results.map((item) => (
              <li key={`${item.path}:${item.line ?? ''}`}>
                <button type="button" onClick={() => open(item.path)} title={item.path}
                  className="interactive flex w-full flex-col rounded-[8px] px-2 py-1.5 text-left text-[13px] hover:bg-[var(--color-bg-muted)]">
                  <span className="w-full truncate">{item.path}{item.line != null && `:${item.line}`}</span>
                  {item.text && <span className="w-full truncate text-[var(--color-fg-muted)]">{item.text}</span>}
                </button>
              </li>
            ))}</ul>
            {search?.truncated && <p>{t('workspace.truncated')}</p>}
          </>
        ) : (
          <>
            {treeError != null && <p role="alert">{workErrorMessage(t, treeError)}</p>}
            {!tree[''] && treeError == null && <p role="status">{t('workspace.loading')}</p>}
            {tree['']?.entries.length === 0 && <p>{t('workspace.files.empty')}</p>}
            <ul>{tree['']?.entries.map(renderEntry)}</ul>
            {(tree['']?.truncated || status?.truncated) && <p>{t('workspace.truncated')}</p>}
          </>
        )}
      </div>
      {path && (
        <section className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="mb-1.5 flex flex-wrap items-center gap-1">
            <span title={path} className="min-w-0 flex-1 truncate text-xs font-medium">{path}</span>
            {preview?.kind === 'text' && !editing && <Button size="xs" variant="secondary" onClick={() => setEditing(true)}>{t('workspace.files.edit')}</Button>}
            {editing && <Button size="xs" variant="secondary" disabled={!draft || conflict} loading={saving} onClick={() => void save()}>{t('settings.save')}</Button>}
            <Button size="xs" variant="ghost" disabled={saving} onClick={() => open(undefined)}>{t('workspace.closePreview')}</Button>
          </div>
          {conflict && <div role="alert" className="px-2 py-1 text-xs text-[var(--color-danger)]">
            {t('workspace.files.conflict')} <Button size="xs" variant="ghost" onClick={() => open(path)}>{t('workspace.files.reload')}</Button>
          </div>}
          {previewError != null && <p role="alert" className="px-2 py-1 text-xs">{workErrorMessage(t, previewError)}</p>}
          {!preview && previewError == null && <p className="p-2 text-xs" role="status">{t('workspace.loading')}</p>}
          {preview?.kind === 'image' && <div className="min-h-0 overflow-auto p-2">
            <img src={`data:${preview.mimeType};base64,${preview.data}`} alt={path} className="mx-auto max-w-full object-contain" />
          </div>}
          {preview?.kind === 'unsupported' && <p className="p-2 text-xs">{t('workspace.files.unsupported')}</p>}
          {preview?.kind === 'too-large' && <p className="p-2 text-xs">{t('workspace.files.tooLarge')}</p>}
          {preview?.kind === 'text' && (editing && bytes ? (
            <div className="min-h-0 flex-1" onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                event.preventDefault()
                if (!conflict) void save()
              }
            }}>
              <Suspense fallback={<p role="status">{t('workspace.loading')}</p>}>
                <Editor name={path} data={bytes} onChange={setDraft} />
              </Suspense>
            </div>
          ) : <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-[10px] bg-[var(--color-code-bg)] p-3 font-mono text-xs text-[var(--color-code-fg)]">{preview.text}</pre>)}
        </section>
      )}
    </div>
  )
}
