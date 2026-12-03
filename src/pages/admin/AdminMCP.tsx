import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Blocks,
  Cable,
  Eye,
  EyeOff,
  List,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from '@/components/icons'
import { adminApi, ApiError, type ApiMCPServer, type ApiMCPServerInput } from '@/api'
import { IconPicker } from '@/components/admin/icon-picker'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { AdminTable } from '@/components/admin/AdminTable'
import { Tooltip } from '@/components/ui/tooltip'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/ui/label'
import { LucideGlyph } from '@/components/ui/lucide-icon'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/hooks/use-toast'
import { AdminPageHeader } from '@/components/admin/admin-page-header'

interface HeaderDraft {
  id: number
  key: string
  value: string
  revealed: boolean
}

interface MCPDraft {
  name: string
  icon: string
  description: string
  url: string
  headers: HeaderDraft[]
  enabled: boolean
}

interface EditorState {
  open: boolean
  row?: ApiMCPServer
  draft: MCPDraft
}

let nextHeaderID = 0

function makeHeader(key = '', value = ''): HeaderDraft {
  nextHeaderID += 1
  return { id: nextHeaderID, key, value, revealed: false }
}

function newDraft(): MCPDraft {
  return {
    name: '',
    icon: 'Blocks',
    description: '',
    url: '',
    headers: [],
    enabled: false,
  }
}

function draftFromServer(server: ApiMCPServer): MCPDraft {
  return {
    name: server.name,
    icon: server.icon || 'Blocks',
    description: server.description,
    url: server.url,
    headers: Object.entries(server.headers ?? {}).map(([key, value]) => makeHeader(key, value)),
    enabled: server.enabled,
  }
}

function formatTimestamp(value?: number): string {
  if (!value) return ''
  const milliseconds = value < 10_000_000_000 ? value * 1000 : value
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(milliseconds))
}

function isMCPServer(value: ApiMCPServer | { ok: true }): value is ApiMCPServer {
  return 'id' in value
}

export default function AdminMCP() {
  const { t } = useTranslation(['admin', 'common'])
  const [rows, setRows] = useState<ApiMCPServer[]>([])
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [busyAction, setBusyAction] = useState('')
  const [togglingID, setTogglingID] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<ApiMCPServer | null>(null)
  const [editor, setEditor] = useState<EditorState>({ open: false, draft: newDraft() })
  const [toolsServerID, setToolsServerID] = useState('')
  const [toolQuery, setToolQuery] = useState('')
  const [toolBusy, setToolBusy] = useState('')
  const toolBusyRef = useRef(false)
  const savingRef = useRef(false)
  const deletingRef = useRef(false)
  const togglingRef = useRef('')
  const busyActionRef = useRef('')
  const toolsServer = rows.find((server) => server.id === toolsServerID)
  const visibleTools = (toolsServer?.discovered_tools ?? []).filter((tool) => `${tool.name} ${tool.title ?? ''} ${tool.description ?? ''}`.toLocaleLowerCase().includes(toolQuery.trim().toLocaleLowerCase()))

  async function toggleTool(server: ApiMCPServer, name: string, enabled: boolean) {
    if (toolBusyRef.current) return
    toolBusyRef.current = true
    setToolBusy(name)
    const disabled = new Set(server.disabled_tools ?? [])
    if (enabled) disabled.delete(name)
    else disabled.add(name)
    try {
      const updated = await adminApi.updateMCPServer(server.id, { disabled_tools: [...disabled] })
      setRows((current) => current.map((row) => row.id === server.id ? updated : row))
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
    } finally {
      toolBusyRef.current = false
      setToolBusy('')
    }
  }

  async function refreshRows() {
    setRows(await adminApi.mcpServers())
  }

  async function load() {
    setLoading(true)
    setLoadFailed(false)
    try {
      await refreshRows()
    } catch (error) {
      setLoadFailed(true)
      toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function openNew() {
    setEditor({ open: true, draft: newDraft() })
  }

  function openEdit(row: ApiMCPServer) {
    setEditor({ open: true, row, draft: draftFromServer(row) })
  }

  function updateDraft(patch: Partial<MCPDraft>) {
    setEditor((current) => ({
      ...current,
      draft: { ...current.draft, ...patch },
    }))
  }

  function updateHeader(id: number, patch: Partial<HeaderDraft>) {
    updateDraft({
      headers: editor.draft.headers.map((header) => (
        header.id === id ? { ...header, ...patch } : header
      )),
    })
  }

  function removeHeader(id: number) {
    updateDraft({ headers: editor.draft.headers.filter((header) => header.id !== id) })
  }

  function payloadFromDraft(): ApiMCPServerInput | null {
    const name = editor.draft.name.trim()
    const icon = editor.draft.icon.trim()
    const description = editor.draft.description.trim()
    const url = editor.draft.url.trim()
    if (!name || !icon || !description || !url) {
      toast.error(t('admin:mcp.errors.missingFields'))
      return null
    }

    try {
      const parsed = new URL(url)
      if (
        (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
        || !parsed.host
        || parsed.username
        || parsed.password
        || parsed.hash
      ) {
        throw new Error('unsupported URL')
      }
    } catch {
      toast.error(t('admin:mcp.errors.invalidUrl'))
      return null
    }

    const headers: Record<string, string> = {}
    const normalizedNames = new Set<string>()
    for (const row of editor.draft.headers) {
      const key = row.key.trim()
      const value = row.value.trim()
      if (!key && !value) continue
      if (!key || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key)) {
        toast.error(t('admin:mcp.errors.invalidHeader'))
        return null
      }
      const normalized = key.toLowerCase()
      if (normalizedNames.has(normalized)) {
        toast.error(t('admin:mcp.errors.duplicateHeader', { name: key }))
        return null
      }
      normalizedNames.add(normalized)
      headers[key] = value
    }

    return {
      name,
      icon,
      description,
      url,
      headers,
      enabled: editor.draft.enabled,
    }
  }

  async function submit() {
    if (savingRef.current) return
    const payload = payloadFromDraft()
    if (!payload) return

    savingRef.current = true
    setSaving(true)
    try {
      if (editor.row) {
        const updated = await adminApi.updateMCPServer(editor.row.id, payload)
        setRows((current) => current.map((row) => row.id === updated.id ? updated : row))
        toast.success(t('admin:mcp.updated'))
      } else {
        const created = await adminApi.createMCPServer(payload)
        setRows((current) => [...current, created])
        toast.success(t('admin:mcp.created'))
      }
      setEditor((current) => ({ ...current, open: false }))
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  async function remove(server: ApiMCPServer) {
    if (deletingRef.current) return
    deletingRef.current = true
    setDeleting(true)
    try {
      await adminApi.removeMCPServer(server.id)
      setRows((current) => current.filter((row) => row.id !== server.id))
      toast.success(t('admin:mcp.removed'))
      setConfirmDelete(null)
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
    } finally {
      deletingRef.current = false
      setDeleting(false)
    }
  }

  async function toggleEnabled(server: ApiMCPServer, enabled: boolean) {
    if (togglingRef.current) return
    togglingRef.current = server.id
    setTogglingID(server.id)
    setRows((current) => current.map((row) => row.id === server.id ? { ...row, enabled } : row))
    try {
      const updated = await adminApi.updateMCPServer(server.id, { enabled })
      setRows((current) => current.map((row) => row.id === server.id ? updated : row))
    } catch (error) {
      setRows((current) => current.map((row) => row.id === server.id ? server : row))
      toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
    } finally {
      togglingRef.current = ''
      setTogglingID('')
    }
  }

  async function runAction(server: ApiMCPServer, action: 'test' | 'sync') {
    const key = `${action}:${server.id}`
    if (busyActionRef.current) return
    busyActionRef.current = key
    setBusyAction(key)
    try {
      const result = action === 'test'
        ? await adminApi.testMCPServer(server.id)
        : await adminApi.syncMCPServer(server.id)
      if (isMCPServer(result)) {
        setRows((current) => current.map((row) => row.id === result.id ? result : row))
      } else {
        try {
          await refreshRows()
        } catch {
          // Older servers may only return { ok: true }. The action still
          // succeeded, so a follow-up list failure must not turn it into an error.
        }
      }
      toast.success(t(action === 'test' ? 'admin:mcp.testSucceeded' : 'admin:mcp.syncSucceeded'))
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
      try {
        await refreshRows()
      } catch {
        // Keep the original action error visible; the next page load can retry the list.
      }
    } finally {
      busyActionRef.current = ''
      setBusyAction('')
    }
  }

  return (
    <div>
      <AdminPageHeader
        title={t('admin:mcp.title')}
        description={t('admin:mcp.lead')}
        actions={(
          <Button
            size="sm"
            leadingIcon={<Plus size={15} aria-hidden />}
            onClick={openNew}
            disabled={loading || loadFailed}
            className="max-sm:min-h-[var(--tap-min)] max-sm:flex-1"
          >
            {t('admin:mcp.new')}
          </Button>
        )}
      />

      <section className="mt-6" aria-label={t('admin:mcp.listLabel')}>
        {loadFailed && rows.length > 0 ? <ErrorState size="inline" className="mb-4" title={t('admin:mcp.loadFailed')} retry={() => void load()} /> : null}
        {loading && rows.length === 0 ? (
          <PanelFallback />
        ) : loadFailed && rows.length === 0 ? (
          <ErrorState size="panel" title={t('admin:mcp.loadFailed')} retry={() => void load()} />
        ) : rows.length === 0 ? (
          <EmptyState size="panel" icon={<Blocks aria-hidden />} title={t('admin:mcp.emptyTitle')} description={t('admin:mcp.emptyBody')} />
        ) : (
          <AdminTable
            items={rows}
            rowKey={(server) => server.id}
            label={t('admin:mcp.listLabel')}
            columns={[
              { id: 'name', header: t('admin:mcp.fields.name'), width: 200, render: (server) => <div className="flex min-w-0 items-center gap-2.5"><span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-[var(--color-bg-muted)]"><LucideGlyph name={server.icon || 'Blocks'} size={16} aria-hidden /></span><span className="truncate font-medium" title={server.name}>{server.name}</span></div> },
              { id: 'url', header: t('admin:mcp.fields.url'), width: 260, render: (server) => <span className="block truncate font-mono text-[12px] text-[var(--color-fg-muted)]" title={server.url} dir="ltr">{server.url}</span> },
              { id: 'details', header: t('admin:mcp.fields.description'), width: 250, render: (server) => <div><span className="block truncate text-[var(--color-fg-muted)]" title={server.description}>{server.description || '—'}</span>{server.last_error ? <span className="block truncate text-[12px] text-[var(--color-danger)]" title={server.last_error}>{server.last_error}</span> : server.last_synced_at ? <span className="block text-[12px] text-[var(--color-fg-muted)]">{t('admin:mcp.lastSynced', { time: formatTimestamp(server.last_synced_at) })}</span> : null}</div> },
              { id: 'status', header: t('admin:common.status'), width: 160, render: (server) => <div className="flex flex-col items-start gap-1.5"><Badge size="xs" variant={server.last_error ? 'danger' : server.last_synced_at ? 'success' : 'neutral'}>{t(server.last_error ? 'admin:mcp.status.error' : server.last_synced_at ? 'admin:mcp.status.connected' : 'admin:mcp.status.notTested')}</Badge><button type="button" className="inline-flex items-center gap-1.5 rounded-sm text-[12px] text-[var(--color-fg-muted)] hover:text-[var(--color-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]" aria-label={t('admin:mcp.tools.manageServer', { name: server.name })} onClick={() => { setToolsServerID(server.id); setToolQuery('') }}><List size={13} aria-hidden />{t('admin:mcp.toolCount', { count: server.discovered_tools?.length ?? 0 })}</button></div> },
              { id: 'enabled', header: t('admin:mcp.fields.enabled'), width: 90, align: 'center', render: (server) => <Switch checked={server.enabled} disabled={Boolean(togglingID) || Boolean(busyAction)} onCheckedChange={(value) => void toggleEnabled(server, value)} aria-label={t('admin:mcp.fields.enabled')} /> },
              { id: 'actions', header: t('admin:common.actions'), width: 200, align: 'right', render: (server) => (
                <div className="flex items-center gap-1">
                  <Tooltip content={t('admin:mcp.tools.manageServer', { name: server.name })}><Button size="icon-sm" variant="ghost" aria-label={t('admin:mcp.tools.manageServer', { name: server.name })} onClick={() => { setToolsServerID(server.id); setToolQuery('') }}><List size={14} aria-hidden /></Button></Tooltip>
                  <Tooltip content={t('admin:mcp.actions.test')}><Button size="icon-sm" variant="ghost" aria-label={t('admin:mcp.actions.test')} loading={busyAction === `test:${server.id}`} disabled={Boolean(busyAction) || Boolean(togglingID)} onClick={() => void runAction(server, 'test')}><Cable size={14} aria-hidden /></Button></Tooltip>
                  <Tooltip content={t('admin:mcp.actions.sync')}><Button size="icon-sm" variant="ghost" aria-label={t('admin:mcp.actions.sync')} loading={busyAction === `sync:${server.id}`} disabled={Boolean(busyAction) || Boolean(togglingID)} onClick={() => void runAction(server, 'sync')}><RefreshCw size={14} aria-hidden /></Button></Tooltip>
                  <Button size="icon-sm" variant="ghost" title={t('admin:common.edit')} aria-label={`${t('admin:common.edit')}: ${server.name}`} disabled={Boolean(busyAction) || Boolean(togglingID)} onClick={() => openEdit(server)}><Pencil size={14} aria-hidden /></Button>
                  <Button size="icon-sm" variant="ghost" title={t('admin:common.remove')} aria-label={`${t('admin:common.remove')}: ${server.name}`} disabled={Boolean(busyAction) || Boolean(togglingID)} onClick={() => setConfirmDelete(server)}><Trash2 size={14} aria-hidden /></Button>
                </div>
              ) },
            ]}
          />
        )}
      </section>

      <Dialog open={Boolean(toolsServer)} onOpenChange={(open) => { if (!open && !toolBusyRef.current) setToolsServerID('') }}>
        <DialogContent presentation="drawer" size="lg" closeDisabled={Boolean(toolBusy)}>
          <DialogHeader>
            <DialogTitle>{t('admin:mcp.tools.title', { name: toolsServer?.name ?? '' })}</DialogTitle>
            <DialogDescription>{t('admin:mcp.tools.available', { count: (toolsServer?.discovered_tools ?? []).filter((tool) => !(toolsServer?.disabled_tools ?? []).includes(tool.name)).length, total: toolsServer?.discovered_tools?.length ?? 0 })}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="flex items-center gap-3">
              <Input wrapperClassName="min-w-0 flex-1" leadingIcon={<Search size={15} aria-hidden />} value={toolQuery} onChange={(event) => setToolQuery(event.target.value)} placeholder={t('admin:mcp.tools.search')} aria-label={t('admin:mcp.tools.search')} />
              <Tooltip content={t('admin:mcp.actions.sync')}><Button size="icon-sm" variant="ghost" aria-label={t('admin:mcp.actions.sync')} loading={busyAction === `sync:${toolsServerID}`} disabled={Boolean(busyAction) || Boolean(togglingID) || Boolean(toolBusy)} onClick={() => { if (toolsServer) void runAction(toolsServer, 'sync') }}><RefreshCw size={15} aria-hidden /></Button></Tooltip>
            </div>
            {visibleTools.length === 0 ? <p className="py-10 text-center text-sm text-[var(--color-fg-muted)]">{t(toolQuery ? 'admin:mcp.tools.noResults' : 'admin:mcp.tools.empty')}</p> : (
              <div className="mt-4 space-y-1">
                {visibleTools.map((tool) => (
                  <div key={tool.name} className="rounded-[6px] px-3 py-3 hover:bg-[var(--color-bg-muted)]">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-sm font-medium text-[var(--color-fg)]">{tool.title || tool.name}</p>
                        {tool.title && tool.title !== tool.name ? <p className="mt-0.5 break-all font-mono text-xs text-[var(--color-fg-subtle)]">{tool.name}</p> : null}
                        {tool.description ? <p className="mt-1.5 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[var(--color-fg-muted)]">{tool.description}</p> : null}
                      </div>
                      <Switch className="mt-0.5 shrink-0" checked={!(toolsServer?.disabled_tools ?? []).includes(tool.name)} disabled={Boolean(toolBusy) || Boolean(busyAction) || Boolean(togglingID)} aria-label={t('admin:mcp.tools.toggle', { name: tool.name })} onCheckedChange={(enabled) => { if (toolsServer) void toggleTool(toolsServer, tool.name, enabled) }} />
                    </div>
                    {tool.inputSchema ? <details className="mt-2.5"><summary className="cursor-pointer text-xs text-[var(--color-fg-subtle)] hover:text-[var(--color-fg)]">{t('admin:mcp.tools.parameters')}</summary><pre className="mt-2 overflow-auto rounded-[6px] bg-[var(--color-bg-muted)] p-3 text-xs leading-relaxed" dir="ltr">{JSON.stringify(tool.inputSchema, null, 2)}</pre></details> : null}
                  </div>
                ))}
              </div>
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>

      <Dialog
        open={editor.open}
        onOpenChange={(open) => {
          if (!savingRef.current) setEditor((current) => ({ ...current, open }))
        }}
      >
        <DialogContent presentation="drawer" size="lg" closeDisabled={saving}>
          <DialogHeader>
            <DialogTitle>{editor.row ? t('admin:mcp.editorTitle') : t('admin:mcp.newTitle')}</DialogTitle>
            <DialogDescription>
              {editor.row ? t('admin:mcp.editorDescriptionEdit') : t('admin:mcp.editorDescriptionNew')}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('admin:mcp.fields.name')} htmlFor="mcp-name">
                <Input
                  id="mcp-name"
                  value={editor.draft.name}
                  onChange={(event) => updateDraft({ name: event.target.value })}
                  placeholder={t('admin:mcp.fields.namePlaceholder')}
                />
              </Field>
              <Field label={t('admin:mcp.fields.icon')} htmlFor="mcp-icon">
                <IconPicker
                  id="mcp-icon"
                  value={editor.draft.icon}
                  onChange={(icon) => updateDraft({ icon })}
                  aria-label={t('admin:mcp.fields.icon')}
                />
              </Field>
              <Field label={t('admin:mcp.fields.description')} htmlFor="mcp-description" className="sm:col-span-2">
                <Textarea
                  id="mcp-description"
                  rows={3}
                  value={editor.draft.description}
                  onChange={(event) => updateDraft({ description: event.target.value })}
                  placeholder={t('admin:mcp.fields.descriptionPlaceholder')}
                />
              </Field>
              <Field
                label={t('admin:mcp.fields.url')}
                htmlFor="mcp-url"
                hint={t('admin:mcp.fields.urlHint')}
                className="sm:col-span-2"
              >
                <Input
                  id="mcp-url"
                  type="url"
                  dir="ltr"
                  autoComplete="url"
                  value={editor.draft.url}
                  onChange={(event) => updateDraft({ url: event.target.value })}
                  placeholder="https://example.com/mcp"
                />
              </Field>

              <fieldset className="min-w-0 sm:col-span-2">
                <legend className="sr-only">{t('admin:mcp.fields.headers')}</legend>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium leading-tight text-[var(--color-fg)]" aria-hidden="true">
                      {t('admin:mcp.fields.headers')}
                    </p>
                    <p className="mt-1 text-xs text-[var(--color-fg-subtle)]">{t('admin:mcp.fields.headersHint')}</p>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    leadingIcon={<Plus size={13} aria-hidden />}
                    onClick={() => updateDraft({ headers: [...editor.draft.headers, makeHeader()] })}
                  >
                    {t('admin:mcp.actions.addHeader')}
                  </Button>
                </div>

                {editor.draft.headers.length === 0 ? (
                  <p className="mt-3 rounded-[8px] bg-[var(--color-bg-muted)] px-3 py-4 text-center text-[12px] text-[var(--color-fg-subtle)]">
                    {t('admin:mcp.fields.noHeaders')}
                  </p>
                ) : (
                  <div className="mt-3 grid gap-2">
                    {editor.draft.headers.map((header, index) => (
                      <div
                        key={header.id}
                        className="quiet-field-group relative grid gap-2 rounded-[8px] bg-[var(--color-bg-muted)] p-3 pr-12 sm:grid-cols-2"
                      >
                        <Input
                          aria-label={t('admin:mcp.fields.headerNameLabel', { index: index + 1 })}
                          value={header.key}
                          onChange={(event) => updateHeader(header.id, { key: event.target.value })}
                          placeholder={t('admin:mcp.fields.headerNamePlaceholder')}
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck={false}
                          className="font-mono text-[13px]"
                        />
                        <Input
                          aria-label={t('admin:mcp.fields.headerValueLabel', { index: index + 1 })}
                          type={header.revealed ? 'text' : 'password'}
                          value={header.value}
                          onChange={(event) => updateHeader(header.id, { value: event.target.value })}
                          placeholder={t('admin:mcp.fields.headerValuePlaceholder')}
                          autoComplete="new-password"
                          className="font-mono text-[13px]"
                          trailingSlot={(
                            <button
                              type="button"
                              aria-label={header.revealed ? t('admin:mcp.actions.hideHeader') : t('admin:mcp.actions.showHeader')}
                              title={header.revealed ? t('admin:mcp.actions.hideHeader') : t('admin:mcp.actions.showHeader')}
                              onClick={() => updateHeader(header.id, { revealed: !header.revealed })}
                              className="inline-flex size-7 shrink-0 items-center justify-center rounded-[6px] text-[var(--color-fg-faint)] interactive hover:bg-[var(--color-surface)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                            >
                              {header.revealed ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
                            </button>
                          )}
                        />
                        <button
                          type="button"
                          aria-label={t('admin:mcp.actions.removeHeader', { index: index + 1 })}
                          title={t('admin:mcp.actions.removeHeader', { index: index + 1 })}
                          onClick={() => removeHeader(header.id)}
                          className="absolute right-2 top-2 inline-flex size-8 items-center justify-center rounded-[8px] text-[var(--color-fg-subtle)] interactive hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                        >
                          <X size={14} aria-hidden />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </fieldset>

              <label
                htmlFor="mcp-enabled"
                className="flex items-center justify-between rounded-[8px] bg-[var(--color-bg-muted)] px-3 py-2.5 sm:col-span-2"
              >
                <span>
                  <span className="block text-sm font-medium text-[var(--color-fg)]">{t('admin:mcp.fields.enabled')}</span>
                  <span className="mt-0.5 block text-[12px] text-[var(--color-fg-subtle)]">{t('admin:mcp.fields.enabledHint')}</span>
                </span>
                <Switch
                  id="mcp-enabled"
                  checked={editor.draft.enabled}
                  onCheckedChange={(enabled) => updateDraft({ enabled })}
                />
              </label>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={saving}
              onClick={() => setEditor((current) => ({ ...current, open: false }))}
            >
              {t('common:actions.cancel')}
            </Button>
            <Button loading={saving} onClick={() => void submit()}>
              {t('common:actions.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(confirmDelete)}
        onOpenChange={(open) => {
          if (!open && !deletingRef.current) setConfirmDelete(null)
        }}
      >
        <DialogContent size="sm" closeDisabled={deleting}>
          <DialogHeader>
            <DialogTitle>{t('admin:mcp.removeTitle')}</DialogTitle>
            <DialogDescription>
              {confirmDelete ? t('admin:mcp.removeBody', { name: confirmDelete.name }) : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={deleting} onClick={() => setConfirmDelete(null)}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="destructive"
              loading={deleting}
              onClick={() => confirmDelete && void remove(confirmDelete)}
            >
              {t('common:actions.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
