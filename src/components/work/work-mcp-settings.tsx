import { useId, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, FileText, Globe, Loader2, LogIn, LogOut, Search, Terminal } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/hooks/use-toast'
import { agentCall, type WorkMcpAuth, type WorkMcpExposure, type WorkMcpLocal, type WorkMcpView } from '@/lib/desktop-agent'
import { catalogItemUrl } from '@/lib/work-market'
import { workLibraryErrorKey } from './work-errors'
import { splitCommand } from './work-format'
import { WorkImportDialog, WorkRemoveResource } from './work-library-dialog'
import { WorkResourceMenu } from './work-library-ui'
import { WorkCard, WorkCardGrid, WorkCardSkeletons, WorkCatalogLogo, WorkMarketLink } from './work-market-ui'
import { WorkEmptyState, WorkNotice } from './work-ui'

const EXPOSURES: WorkMcpExposure[] = ['codemode', 'deferred', 'direct', 'hidden']

/**
 * A remote connector's account: Sign in opens the service's own sign-in page
 * in the browser (no API key), and the connector connects once it is approved.
 */
function ConnectorAccount({ server, busy, onSignIn, onCancel }: {
  server: WorkMcpLocal
  busy: boolean
  onSignIn: () => void
  onCancel: () => void
}) {
  const { t } = useTranslation('work')
  if (server.auth === 'signing-in') {
    return (
      <Button size="xs" variant="ghost" className="shrink-0" onClick={onCancel} title={t('mcp.cancelSignIn')} data-work-mcp-account="signing-in"
        leadingIcon={<Loader2 size={12} aria-hidden className="animate-spin" />}>{t('mcp.signingIn')}</Button>
    )
  }
  if (server.auth === 'signed-out') {
    return (
      <Button size="xs" variant="secondary" className="shrink-0" disabled={busy} onClick={onSignIn} data-work-mcp-account="signed-out"
        leadingIcon={<LogIn size={12} aria-hidden />}>{t('mcp.signIn')}</Button>
    )
  }
  if (server.auth === 'signed-in') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-[var(--color-success)]" data-work-mcp-account="signed-in">
        <Check size={12} aria-hidden />{t('mcp.signedIn')}
      </span>
    )
  }
  return null
}

function ConnectorDialog({ server, busy, onClose, onExposure, onJson, onSignIn, onSignOut }: {
  server: WorkMcpLocal
  busy: boolean
  onClose: () => void
  onExposure: (exposure: WorkMcpExposure) => void
  onJson: (name: string) => void
  onSignIn: () => void
  onSignOut: () => void
}) {
  const { t } = useTranslation('work')
  const exposureId = useId()
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent size="md" closeDisabled={busy}>
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">{server.catalog?.title ?? server.name}</DialogTitle>
          <DialogDescription className="font-mono text-[12.5px] [overflow-wrap:anywhere]">{server.url ?? server.command ?? ''}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor={exposureId} className="text-[13px] font-medium">{t('mcp.exposure')}</label>
            <Select value={server.exposure} disabled={busy} onValueChange={(value) => onExposure(value as WorkMcpExposure)}>
              <SelectTrigger id={exposureId} className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>{EXPOSURES.map((value) => <SelectItem key={value} value={value}>{t(`mcp.exposures.${value}`)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {server.auth && (
            <div className="flex flex-wrap items-center justify-between gap-2" data-work-mcp-dialog-account>
              <div className="min-w-0">
                <p className="text-[13px] font-medium">{t('mcp.account')}</p>
                <p className="text-xs text-[var(--color-fg-muted)]">
                  {t(server.auth === 'signed-in' ? 'mcp.signedInDetail' : server.auth === 'signing-in' ? 'mcp.signingInDetail' : 'mcp.signInDetail')}
                </p>
              </div>
              {server.auth === 'signed-in' ? (
                <Button size="sm" variant="secondary" disabled={busy} leadingIcon={<LogOut size={14} aria-hidden />} onClick={onSignOut}>{t('mcp.signOut')}</Button>
              ) : server.auth === 'signed-out' ? (
                <Button size="sm" disabled={busy} leadingIcon={<LogIn size={14} aria-hidden />} onClick={onSignIn}>{t('mcp.signIn')}</Button>
              ) : null}
            </div>
          )}
          <p className="text-xs leading-relaxed text-[var(--color-fg-muted)]">{t('library.configHint')}</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" className="mr-auto" disabled={busy} leadingIcon={<FileText size={14} aria-hidden />}
            onClick={() => onJson(server.name)}>{t('library.editJson')}</Button>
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

/** 我的 connectors: the servers in this computer's mcp.json, whether installed from ModelScope or added by hand. */
export function WorkMcpSettings({ view, failed, query, dialog, onReload, onViewChange, onCloseDialog, onDiscover }: {
  view: WorkMcpView | null
  failed: boolean
  query: string
  dialog: 'import' | 'add' | null
  onReload: () => void
  onViewChange: (view: WorkMcpView) => void
  onCloseDialog: () => void
  onDiscover: () => void
}) {
  const { t } = useTranslation('work')
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [removing, setRemoving] = useState<WorkMcpLocal | null>(null)
  const [editing, setEditing] = useState<{ name: string; config: string } | null>(null)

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
      if (done) toast.success(done)
      return true
    } catch (error) {
      const key = workLibraryErrorKey(error)
      toast.error(key === 'library.failed' && error instanceof Error && error.message ? error.message : t(key))
      return false
    } finally { setBusy(false) }
  }

  const setAuth = (name: string, auth: WorkMcpAuth) => {
    if (view) onViewChange({ ...view, local: view.local.map((item) => (item.name === name ? { ...item, auth } : item)) })
  }
  const signIn = async (name: string) => {
    setAuth(name, 'signing-in')
    try {
      await agentCall('mcp.signIn', { name })
    } catch (error) {
      const key = workLibraryErrorKey(error)
      toast.error(key === 'library.failed' && error instanceof Error && error.message ? error.message : t(key))
      onReload()
    }
  }
  const cancelSignIn = (name: string) => { void agentCall('mcp.cancelSignIn', { name }).catch(() => onReload()) }

  const term = query.trim().toLowerCase()
  const rows = (view?.local ?? []).filter((server) =>
    [server.catalog?.title, server.name, server.description, server.url, server.command].some((value) => value?.toLowerCase().includes(term)))
  const details = selected ? view?.local.find((server) => server.name === selected) : undefined

  return (
    <>
      {failed && !view ? (
        <WorkNotice tone="danger" action={<Button variant="ghost" size="xs" onClick={onReload}>{t('memory.retry')}</Button>}>
          {t('mcp.loadFailed')}
        </WorkNotice>
      ) : !view ? <WorkCardSkeletons count={3} /> : (
        <div className="space-y-3" data-work-mine="mcp">
          {view.errors.length > 0 && (
            <details className="rounded-[12px] bg-[var(--color-warning-soft)] px-3 py-2 text-[13px]" data-work-mcp-errors>
              <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
                {t('library.connectorErrors')}
              </summary>
              <ul className="mt-2 space-y-1 text-xs text-[var(--color-fg-muted)]">
                {view.errors.map((error) => <li key={error} className="[overflow-wrap:anywhere]">{error}</li>)}
              </ul>
            </details>
          )}
          {rows.length ? (
            <WorkCardGrid aria-label={t('library.mine')}>
              {rows.map((server) => {
                const title = server.catalog?.title ?? server.name
                const address = server.url ?? server.command ?? ''
                const local = server.transport === 'stdio'
                return (
                  <WorkCard key={server.name} data-work-mcp-local={server.name}
                    logo={<WorkCatalogLogo src={server.catalog?.logo} name={title} seed={server.catalog?.id ?? server.name} icon={server.catalog ? undefined : local ? Terminal : Globe} />}
                    title={title}
                    corner={(
                      <>
                        {server.catalog && catalogItemUrl('mcp', server.catalog) && (
                          <WorkMarketLink href={catalogItemUrl('mcp', server.catalog)} name={title} site={server.catalog.source === 'registry'} />
                        )}
                        <WorkResourceMenu name={title} busy={busy} onConfigure={() => setSelected(server.name)} onRemove={() => setRemoving(server)} />
                      </>
                    )}
                    description={server.description}
                    footer={(
                      <>
                        <span className="min-w-0 truncate font-mono text-[11.5px] text-[var(--color-fg-subtle)]" title={address}>{address}</span>
                        <ConnectorAccount server={server} busy={busy} onSignIn={() => void signIn(server.name)} onCancel={() => cancelSignIn(server.name)} />
                      </>
                    )}
                    action={<Switch checked={server.enabled} disabled={busy} aria-label={t('mcp.enable', { name: title })}
                      onCheckedChange={(enabled) => void run('mcp.setServer', { name: server.name, enabled })} />} />
                )
              })}
            </WorkCardGrid>
          ) : term ? <WorkEmptyState icon={Search} title={t('library.noMatches')} /> : (
            <WorkEmptyState icon={Globe} title={t('library.mineEmptyConnectors')} description={t('library.mineEmptyConnectorsDetail')}
              action={<Button size="sm" variant="secondary" onClick={onDiscover}>{t('library.goDiscover')}</Button>} />
          )}
        </div>
      )}
      {dialog === 'import' && <WorkImportDialog kind="mcp" onImport={onViewChange} onClose={onCloseDialog} />}
      {dialog === 'add' && <AddConnectorDialog busy={busy} onClose={onCloseDialog}
        onAdd={(name, config) => run('mcp.add', { name, config }, t('mcp.added'))} />}
      {details && (
        <ConnectorDialog server={details} busy={busy} onClose={() => setSelected(null)}
          onExposure={(exposure) => void run('mcp.setServer', { name: details.name, exposure })}
          onJson={(name) => void edit(name)}
          onSignIn={() => void signIn(details.name)}
          onSignOut={() => void run('mcp.signOut', { name: details.name }, t('mcp.signedOutToast'))} />
      )}
      {removing && <WorkRemoveResource name={removing.catalog?.title ?? removing.name} busy={busy} onClose={() => setRemoving(null)} onRemove={() => {
        void run('mcp.remove', { name: removing.name }, t('mcp.removed')).then((ok) => { if (ok) setRemoving(null) })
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
