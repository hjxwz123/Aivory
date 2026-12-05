import { useCallback, useEffect, useId, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Blocks, Cloud, FileText, Globe, KeyRound, Loader2, Terminal } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/hooks/use-toast'
import { resolveLucideIcon } from '@/lib/lucide-icons'
import { agentCall, subscribeAgent, type WorkMcpExposure, type WorkMcpLocal, type WorkMcpShared, type WorkMcpView } from '@/lib/desktop-agent'
import { workLibraryErrorKey } from './work-errors'
import { splitCommand } from './work-format'
import { useWorkOfficial } from './use-work-official'
import { WorkImportDialog, WorkRemoveResource } from './work-library-dialog'
import { WorkOfficialSection } from './work-library-official'
import { WorkLibraryLine, WorkLibrarySection, WorkResourceMenu, WorkResourceRow } from './work-library-ui'
import { WorkEmptyState, WorkNotice } from './work-ui'

const EXPOSURES: WorkMcpExposure[] = ['codemode', 'deferred', 'direct', 'hidden']

type Connector = { source: 'account'; server: WorkMcpShared } | { source: 'local'; server: WorkMcpLocal }
type ConnectorKey = { source: Connector['source']; id: string }

function FieldRow({ field, busy, onSave }: {
  field: WorkMcpShared['fields'][number]
  busy: boolean
  onSave: (key: string, value: string | null) => Promise<boolean>
}) {
  const { t } = useTranslation('work')
  const [value, setValue] = useState('')
  const id = useId()
  const key = `${field.kind}:${field.name}`
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (value.trim() && await onSave(key, value.trim())) setValue('')
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-1.5" data-work-mcp-field={key}>
      <div className="flex min-w-0 items-baseline gap-2">
        <label htmlFor={id} className="min-w-0 truncate text-[13px] font-medium" title={field.name}>{field.name}</label>
        <span className="shrink-0 text-xs text-[var(--color-fg-subtle)]">{t(`mcp.fieldKinds.${field.kind}`)}</span>
        {field.set && <span className="ml-auto shrink-0 text-xs text-[var(--color-fg-muted)]">{t('library.credentialSaved')}</span>}
      </div>
      <div className="flex min-w-0 items-center gap-1.5">
        <Input id={id} type="password" autoComplete="off" spellCheck={false} value={value} onChange={(event) => setValue(event.target.value)}
          placeholder={field.set ? t('library.replaceCredential') : t('mcp.fieldEmpty')} wrapperClassName="min-w-0 flex-1" className="text-[13px]" />
        <Button type="submit" size="sm" variant="secondary" disabled={busy || !value.trim()}>{t('mcp.save')}</Button>
        {field.set && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void onSave(key, null)}>{t('mcp.clear')}</Button>}
      </div>
    </form>
  )
}

function ConnectorDialog({ connector, busy, onClose, onExposure, onValues, onJson }: {
  connector: Connector
  busy: boolean
  onClose: () => void
  onExposure: (exposure: WorkMcpExposure) => void
  onValues: (values: Record<string, string | null>) => Promise<boolean>
  onJson: (name: string) => void
}) {
  const { t } = useTranslation('work')
  const exposureId = useId()
  const { server } = connector
  const shared = connector.source === 'account' ? connector.server : null
  const local = connector.source === 'local' ? connector.server : null
  const address = server.url ?? local?.command ?? ''
  const missingPath = shared?.fields.some((field) => field.kind === 'path' && !field.set)
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent size="md" closeDisabled={busy}>
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">{shared?.title ?? server.name}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">{address}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-5">
          {shared?.shadowed && <WorkNotice tone="warning">{t('library.shadowed')}</WorkNotice>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor={exposureId} className="text-[13px] font-medium">{t('mcp.exposure')}</label>
            <Select value={server.exposure} disabled={busy} onValueChange={(value) => onExposure(value as WorkMcpExposure)}>
              <SelectTrigger id={exposureId} className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>{EXPOSURES.map((value) => <SelectItem key={value} value={value}>{t(`mcp.exposures.${value}`)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {shared && shared.fields.length > 0 && (
            <section className="space-y-3">
              <div>
                <h3 className="text-sm font-semibold">{t('library.credentials')}</h3>
                <p className="mt-1 text-xs leading-relaxed text-[var(--color-fg-muted)]">{t(missingPath ? 'mcp.fieldsPath' : 'mcp.fieldsBody')}</p>
              </div>
              {shared.fields.map((field) => (
                <FieldRow key={`${field.kind}:${field.name}`} field={field} busy={busy}
                  onSave={(key, value) => onValues({ [key]: value })} />
              ))}
            </section>
          )}
          {shared && !missingPath && !shared.fields.some((field) => field.kind === 'header' && field.set) && (
            <p className="text-xs leading-relaxed text-[var(--color-fg-muted)]">{t('mcp.signIn', { name: shared.name })}</p>
          )}
        </DialogBody>
        <DialogFooter>
          {local && <Button variant="ghost" className="mr-auto" disabled={busy} leadingIcon={<FileText size={14} aria-hidden />}
            onClick={() => onJson(local.name)}>{t('library.editJson')}</Button>}
          <Button variant="secondary" disabled={busy} onClick={onClose}>{t('library.close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function AddConnectorDialog({ busy, onAdd, onClose }: {
  busy: boolean
  onAdd: (name: string, config: Record<string, unknown>) => Promise<boolean>
  onClose: () => void
}) {
  const { t } = useTranslation('work')
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'command' | 'url'>('command')
  const [value, setValue] = useState('')
  const nameId = useId()
  const valueId = useId()
  const formId = useId()
  const validName = /^[A-Za-z0-9_-]{1,64}$/.test(name)
  const transportLabel = t(kind === 'url' ? 'mcp.addUrl' : 'mcp.addCommand')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !validName || !value.trim()) return
    const [command, ...args] = splitCommand(value.trim())
    const config = kind === 'url' ? { url: value.trim() } : { command, ...(args.length ? { args } : {}) }
    if (await onAdd(name, config)) onClose()
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent size="sm" closeDisabled={busy}>
        <DialogHeader>
          <DialogTitle>{t('library.manualConnector')}</DialogTitle>
          <DialogDescription>{t('library.scope')}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form id={formId} onSubmit={(event) => void submit(event)} className="space-y-4" data-work-mcp-add>
            <div className="space-y-1.5">
              <label htmlFor={nameId} className="text-[13px] font-medium">{t('mcp.addName')}</label>
              <Input id={nameId} value={name} onChange={(event) => setName(event.target.value)}
                invalid={Boolean(name) && !validName} maxLength={64} spellCheck={false} />
            </div>
            <div className="space-y-1.5">
              <SegmentedControl label={t('mcp.addKind')} value={kind} onChange={setKind}
                options={[{ value: 'command', label: t('mcp.addCommand') }, { value: 'url', label: t('mcp.addUrl') }]} />
              <Input id={valueId} value={value} onChange={(event) => setValue(event.target.value)} spellCheck={false}
                placeholder={kind === 'url' ? 'https://example.com/mcp' : 'npx -y @modelcontextprotocol/server-filesystem .'}
                aria-label={transportLabel} className="font-mono text-[13px]" />
              {kind === 'command' && <p className="text-xs leading-relaxed text-[var(--color-fg-muted)]">{t('library.localCommandHint')}</p>}
            </div>
          </form>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('library.close')}</Button>
          <Button type="submit" form={formId} loading={busy} disabled={!validName || !value.trim()}>{t('mcp.add')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function WorkMcpSettings({ view, onViewChange, query, dialog, onCloseDialog }: {
  view: WorkMcpView | null
  onViewChange: (view: WorkMcpView) => void
  query: string
  dialog: 'import' | 'add' | null
  onCloseDialog: () => void
}) {
  const { t } = useTranslation('work')
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<ConnectorKey | null>(null)
  const [removing, setRemoving] = useState<{ name: string; id?: string; title: string } | null>(null)
  const [editing, setEditing] = useState<{ name: string; config: string } | null>(null)
  const official = useWorkOfficial('mcp')

  const load = useCallback(async () => {
    try {
      onViewChange(await agentCall<WorkMcpView>('mcp.list'))
      setFailed(false)
    } catch { setFailed(true) }
  }, [onViewChange])

  useEffect(() => {
    const refresh = () => void load()
    const unsubscribe = subscribeAgent((event) => { if (event.event === 'resources.changed' && event.data.mcp) refresh() })
    refresh()
    window.addEventListener('focus', refresh)
    return () => { unsubscribe(); window.removeEventListener('focus', refresh) }
  }, [load])

  const edit = async (name: string) => {
    setBusy(true)
    try {
      const config = await agentCall<Record<string, unknown>>('mcp.localConfig', { name })
      setSelected(null)
      setEditing({ name, config: JSON.stringify(config, null, 2) })
    } catch { toast.error(t('mcp.loadFailed')) }
    finally { setBusy(false) }
  }

  const run = async (method: string, params: Record<string, unknown>, done?: string) => {
    setBusy(true)
    try {
      onViewChange(await agentCall<WorkMcpView>(method, params))
      setFailed(false)
      if (done) toast.success(done)
      return true
    } catch (error) {
      const key = workLibraryErrorKey(error)
      toast.error(key === 'library.failed' && error instanceof Error && error.message ? error.message : t(key))
      return false
    } finally { setBusy(false) }
  }

  const term = query.trim().toLowerCase()
  const connectors: Connector[] = [
    ...(view?.shared ?? []).map((server) => ({ source: 'account' as const, server })),
    ...(view?.local ?? []).map((server) => ({ source: 'local' as const, server })),
  ]
  const rows = connectors.filter((connector) => {
    const { server } = connector
    const name = connector.source === 'account' ? connector.server.title : server.name
    return [name, server.description, server.url, connector.source === 'local' ? connector.server.command : undefined]
      .some((value) => value?.toLowerCase().includes(term))
  })
  const officialRows = official.items.filter((item) => [item.name, item.description].some((value) => value.toLowerCase().includes(term)))
  const nothingMatches = Boolean(term) && Boolean(view) && !rows.length && !officialRows.length
  const details = selected && connectors.find((connector) => connector.source === selected.source &&
    (connector.source === 'account' ? connector.server.id : connector.server.name) === selected.id)

  return (
    <>
      {nothingMatches ? <WorkEmptyState icon={Blocks} title={t('library.noMatches')} /> : (
        <div className="space-y-7 pt-2">
          <WorkOfficialSection kind="mcp" official={official} rows={officialRows} searching={Boolean(term)}
            addedIds={view?.shared.map(({ id }) => id) ?? []} onAdded={(next) => { onViewChange(next); setFailed(false) }} />
          {!(term && view && !rows.length) && (
            <WorkLibrarySection title={t('library.mine')} count={view ? rows.length : undefined} data-work-mine="mcp">
              {failed && !view ? (
                <WorkNotice tone="danger" action={<Button variant="ghost" size="xs" onClick={() => void load()}>{t('memory.retry')}</Button>}>
                  {t('mcp.loadFailed')}
                </WorkNotice>
              ) : !view ? (
                <div role="status" aria-label={t('tools.loading')} className="flex h-14 items-center justify-center text-[var(--color-fg-faint)]">
                  <Loader2 size={16} aria-hidden className="animate-spin motion-reduce:animate-none" />
                </div>
              ) : (
                <>
                  {view.errors.length > 0 && (
                    <details className="mb-2 rounded-[10px] bg-[var(--color-warning-soft)] px-3 py-2 text-[13px]" data-work-mcp-errors>
                      <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
                        {t('library.connectorErrors')}
                      </summary>
                      <ul className="mt-2 space-y-1 text-xs text-[var(--color-fg-muted)]">
                        {view.errors.map((error) => <li key={error} className="[overflow-wrap:anywhere]">{error}</li>)}
                      </ul>
                    </details>
                  )}
                  {rows.length ? (
                    <ul className="quiet-list" aria-label={t('library.mine')}>
                      {rows.map((connector) => {
                        const { server } = connector
                        const shared = connector.source === 'account' ? connector.server : null
                        const local = connector.source === 'local' ? connector.server : null
                        const name = shared?.title ?? server.name
                        const id = shared?.id ?? server.name
                        const Icon = shared ? resolveLucideIcon(shared.icon) ?? Cloud : local?.transport === 'stdio' ? Terminal : Globe
                        const missingPath = shared?.fields.some((field) => field.kind === 'path' && !field.set)
                        const status = shared?.shadowed ? t('library.connectorConflict') : server.enabled && missingPath ? t('library.needsCredentials') : null
                        const open = () => setSelected({ source: connector.source, id })
                        return (
                          <WorkResourceRow key={`${connector.source}:${id}`} icon={<Icon size={16} aria-hidden />} name={name}
                            detail={status ? undefined : server.description || server.url || local?.command}
                            status={status ? (
                              <p className="mt-0.5 flex items-center gap-1 text-[12.5px] text-[var(--color-fg-muted)]">
                                {missingPath && !shared?.shadowed && <KeyRound size={12} aria-hidden className="shrink-0 text-[var(--color-warning)]" />}
                                <span className="truncate" title={status}>{status}</span>
                              </p>
                            ) : undefined}
                            onOpen={open} data-work-mcp-shared={shared?.name} data-work-mcp-local={local?.name}>
                            <Switch checked={server.enabled && !shared?.shadowed} disabled={busy || shared?.shadowed}
                              aria-label={t('mcp.enable', { name })}
                              onCheckedChange={(enabled) => void run('mcp.setServer', { name: server.name, ...(local ? { local: true } : {}), enabled })} />
                            <WorkResourceMenu name={name} busy={busy} onConfigure={open}
                              onRemove={() => setRemoving({ name: server.name, id: shared?.id, title: name })} />
                          </WorkResourceRow>
                        )
                      })}
                    </ul>
                  ) : <WorkLibraryLine>{t('library.mineNoConnectors')}</WorkLibraryLine>}
                </>
              )}
            </WorkLibrarySection>
          )}
        </div>
      )}
      {dialog === 'import' && <WorkImportDialog kind="mcp" installedIds={view?.shared.map(({ id }) => id) ?? []}
        onImport={(next) => { onViewChange(next); setFailed(false) }} onClose={onCloseDialog} />}
      {dialog === 'add' && <AddConnectorDialog busy={busy} onClose={onCloseDialog}
        onAdd={(name, config) => run('mcp.add', { name, config }, t('mcp.added'))} />}
      {details && (
        <ConnectorDialog connector={details} busy={busy} onClose={() => setSelected(null)}
          onExposure={(exposure) => void run('mcp.setServer', {
            name: details.server.name, ...(details.source === 'local' ? { local: true } : {}), exposure,
          })}
          onValues={(values) => details.source === 'account'
            ? run('mcp.setValues', { id: details.server.id, values }, t('mcp.saved'))
            : Promise.resolve(false)}
          onJson={(name) => void edit(name)} />
      )}
      {removing && <WorkRemoveResource name={removing.title} busy={busy} onClose={() => setRemoving(null)} onRemove={() => {
        const action = removing.id ? run('mcp.removeAccount', { id: removing.id }, t('mcp.removed')) : run('mcp.remove', { name: removing.name }, t('mcp.removed'))
        void action.then((ok) => { if (ok) setRemoving(null) })
      }} />}
      {editing && (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) setEditing(null) }}>
          <DialogContent size="md" closeDisabled={busy}>
            <DialogHeader>
              <DialogTitle>{t('library.edit', { name: editing.name })}</DialogTitle>
              <DialogDescription>{t('library.scope')}</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <Textarea aria-label={t('library.mcpConfig')} spellCheck={false} value={editing.config}
                className="min-h-52 resize-y font-mono text-[13px]" disabled={busy} maxLength={256 * 1024}
                onChange={(event) => setEditing({ ...editing, config: event.target.value })} />
            </DialogBody>
            <DialogFooter>
              <Button variant="ghost" disabled={busy} onClick={() => setEditing(null)}>{t('library.close')}</Button>
              <Button loading={busy} disabled={!editing.config.trim()} onClick={() => {
                let config: unknown
                try { config = JSON.parse(editing.config) } catch { toast.error(t('library.invalidMcp')); return }
                void run('mcp.editLocal', { name: editing.name, config }, t('mcp.saved')).then((ok) => { if (ok) setEditing(null) })
              }}>{t('mcp.save')}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
