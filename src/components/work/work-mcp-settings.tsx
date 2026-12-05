import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Cloud, Globe, KeyRound, Laptop, Loader2, Plus, RefreshCw, ServerCog, Terminal, Trash2, type IconComponent } from '@/components/icons'
import { SettingsSection } from '@/components/settings/settings-section'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/hooks/use-toast'
import { agentCall, type WorkMcpExposure, type WorkMcpLocal, type WorkMcpShared, type WorkMcpView } from '@/lib/desktop-agent'
import { cn } from '@/lib/utils'
import { splitCommand } from './work-format'

const GROUP = 'rounded-[20px] bg-[var(--color-bg-muted)] p-1.5'
const TILE = 'inline-flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-[var(--color-surface)] text-[var(--color-fg-muted)] shadow-[var(--shadow-xs)]'
const CARD = 'rounded-[16px] bg-[var(--color-surface)] px-3 py-2.5 shadow-[var(--shadow-xs)]'
const EXPOSURES: WorkMcpExposure[] = ['codemode', 'deferred', 'direct']

function Header({ icon: Icon, title, detail, children }: { icon: IconComponent; title: string; detail: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-10 min-w-0 items-center gap-2.5 px-2 pb-1.5 pt-0.5">
      <span className={TILE}><Icon size={14} aria-hidden /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-[var(--color-fg)]">{title}</span>
        <span className="block truncate text-[11.5px] text-[var(--color-fg-subtle)]" title={detail}>{detail}</span>
      </span>
      {children}
    </div>
  )
}

function Exposure({ value, disabled, onChange }: { value: WorkMcpExposure; disabled?: boolean; onChange: (value: WorkMcpExposure) => void }) {
  const { t } = useTranslation('work')
  return (
    <div className={cn('flex flex-wrap items-center gap-2 text-[12px] text-[var(--color-fg-muted)]', disabled && 'pointer-events-none opacity-60')}>
      <span>{t('mcp.exposure')}</span>
      <SegmentedControl compact label={t('mcp.exposure')} value={EXPOSURES.includes(value) ? value : 'codemode'}
        options={EXPOSURES.map((item) => ({ value: item, label: t(`mcp.exposures.${item}`) }))} onChange={onChange} />
    </div>
  )
}

/** One credential of a shared service: whether it is set, and a field to enter or replace it. */
function FieldRow({ server, field, busy, onSave }: {
  server: WorkMcpShared
  field: WorkMcpShared['fields'][number]
  busy: boolean
  onSave: (key: string, value: string | null) => Promise<boolean>
}) {
  const { t } = useTranslation('work')
  const [value, setValue] = useState('')
  const key = `${field.kind}:${field.name}`
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (value.trim() && await onSave(key, value.trim())) setValue('')
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center" data-work-mcp-field={key}>
      <span className="flex min-w-0 items-center gap-1.5 sm:w-44 sm:shrink-0">
        <KeyRound size={12.5} aria-hidden className={field.set ? 'shrink-0 text-[var(--color-success)]' : 'shrink-0 text-[var(--color-fg-faint)]'} />
        <span className="truncate font-mono text-[12px] text-[var(--color-fg)]" title={field.name}>{field.name}</span>
        <span className="shrink-0 rounded-full bg-[var(--color-bg-muted)] px-1.5 text-[10.5px] leading-[18px] text-[var(--color-fg-muted)]">{t(`mcp.fieldKinds.${field.kind}`)}</span>
      </span>
      <Input type="password" autoComplete="off" spellCheck={false} value={value} onChange={(event) => setValue(event.target.value)}
        placeholder={field.set ? t('mcp.fieldSet') : t('mcp.fieldEmpty')} aria-label={`${server.title} · ${field.name}`}
        wrapperClassName="h-8 min-w-0 flex-1 rounded-[9px] px-2.5" className="text-[12.5px]" />
      <span className="flex shrink-0 gap-1">
        <Button type="submit" size="xs" variant="secondary" disabled={busy || !value.trim()}>{t('mcp.save')}</Button>
        {field.set && <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void onSave(key, null)}>{t('mcp.clear')}</Button>}
      </span>
    </form>
  )
}

function SharedServer({ server, busy, onValues, onServer }: {
  server: WorkMcpShared
  busy: boolean
  onValues: (values: Record<string, string | null>) => Promise<boolean>
  onServer: (change: { enabled?: boolean; exposure?: WorkMcpExposure }) => void
}) {
  const { t } = useTranslation('work')
  const missingPath = server.fields.some((field) => field.kind === 'path' && !field.set)
  const signIn = !server.fields.some((field) => field.kind === 'header' && field.set)
  return (
    <li className={CARD} data-work-mcp-shared={server.name}>
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-bg-muted)] text-[var(--color-accent)]"><Cloud size={15} aria-hidden /></span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[13px] font-medium text-[var(--color-fg)]">{server.title}</span>
            <span className="shrink-0 text-[11.5px] text-[var(--color-fg-subtle)]">{t('mcp.tools', { count: server.tools })}</span>
          </span>
          <span className="block truncate font-mono text-[11px] text-[var(--color-fg-subtle)]" title={server.url}>{server.url}</span>
        </span>
        <Switch checked={server.enabled} disabled={busy} onCheckedChange={(enabled) => onServer({ enabled })} aria-label={t('mcp.enable', { name: server.title })} />
      </div>
      {server.fields.length > 0 && (
        <div className="mt-2.5 flex flex-col gap-1.5 rounded-[12px] bg-[var(--color-bg-muted)] p-2">
          <p className="px-0.5 text-[11.5px] leading-snug text-[var(--color-fg-muted)]">{missingPath ? t('mcp.fieldsPath') : t('mcp.fieldsBody')}</p>
          {server.fields.map((field) => (
            <FieldRow key={`${field.kind}:${field.name}`} server={server} field={field} busy={busy}
              onSave={(key, value) => onValues({ [key]: value })} />
          ))}
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <Exposure value={server.exposure} disabled={busy} onChange={(exposure) => onServer({ exposure })} />
        {signIn && <span className="text-[11.5px] text-[var(--color-fg-subtle)]">{t('mcp.signIn', { name: server.name })}</span>}
      </div>
    </li>
  )
}

function LocalServer({ server, busy, onServer, onRemove }: {
  server: WorkMcpLocal
  busy: boolean
  onServer: (change: { enabled?: boolean; exposure?: WorkMcpExposure }) => void
  onRemove: () => void
}) {
  const { t } = useTranslation('work')
  const Icon = server.transport === 'stdio' ? Terminal : Globe
  const detail = server.command ?? server.url ?? ''
  return (
    <li className={CARD} data-work-mcp-local={server.name}>
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]"><Icon size={15} aria-hidden /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-[13px] font-medium text-[var(--color-fg)]">{server.name}</span>
          <span className="block truncate font-mono text-[11px] text-[var(--color-fg-subtle)]" title={detail}>{detail}</span>
        </span>
        <Button size="xs" variant="ghost" disabled={busy} onClick={onRemove} aria-label={t('mcp.remove', { name: server.name })} leadingIcon={<Trash2 size={13} aria-hidden />} />
        <Switch checked={server.enabled} disabled={busy} onCheckedChange={(enabled) => onServer({ enabled })} aria-label={t('mcp.enable', { name: server.name })} />
      </div>
      <div className="mt-2"><Exposure value={server.exposure} disabled={busy} onChange={(exposure) => onServer({ exposure })} /></div>
    </li>
  )
}

function AddServer({ busy, onAdd }: { busy: boolean; onAdd: (name: string, config: Record<string, unknown>) => Promise<boolean> }) {
  const { t } = useTranslation('work')
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'command' | 'url'>('command')
  const [value, setValue] = useState('')
  const validName = /^[A-Za-z0-9_-]{1,64}$/.test(name)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!validName || !value.trim()) return
    const [command, ...args] = splitCommand(value.trim())
    const config = kind === 'url' ? { url: value.trim() } : { command, ...(args.length ? { args } : {}) }
    if (await onAdd(name, config)) {
      setName('')
      setValue('')
    }
  }
  return (
    <form onSubmit={(event) => void submit(event)} className={cn(CARD, 'flex flex-col gap-2')} data-work-mcp-add>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12.5px] font-medium text-[var(--color-fg)]">{t('mcp.addTitle')}</span>
        <SegmentedControl compact label={t('mcp.addKind')} value={kind} onChange={setKind}
          options={[{ value: 'command', label: t('mcp.addCommand') }, { value: 'url', label: t('mcp.addUrl') }]} />
      </div>
      <div className="flex min-w-0 flex-col gap-1.5 sm:flex-row">
        <Input value={name} onChange={(event) => setName(event.target.value)} placeholder={t('mcp.addName')} aria-label={t('mcp.addName')}
          invalid={Boolean(name) && !validName} spellCheck={false} wrapperClassName="h-8 rounded-[9px] px-2.5 sm:w-40" className="font-mono text-[12.5px]" />
        <Input value={value} onChange={(event) => setValue(event.target.value)} spellCheck={false}
          placeholder={kind === 'url' ? 'https://example.com/mcp' : 'npx -y @modelcontextprotocol/server-filesystem .'}
          aria-label={kind === 'url' ? t('mcp.addUrl') : t('mcp.addCommand')} wrapperClassName="h-8 min-w-0 flex-1 rounded-[9px] px-2.5" className="font-mono text-[12.5px]" />
        <Button type="submit" size="sm" variant="secondary" disabled={busy || !validName || !value.trim()} leadingIcon={<Plus size={13} aria-hidden />}>{t('mcp.add')}</Button>
      </div>
      <p className="text-[11.5px] leading-snug text-[var(--color-fg-subtle)]">{t('mcp.addHint')}</p>
    </form>
  )
}

/** Settings → 扩展 (desktop only): MCP servers work mode runs on this computer. */
export function WorkMcpSettings() {
  const { t } = useTranslation('work')
  const [view, setView] = useState<WorkMcpView | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async (method = 'mcp.list') => {
    try {
      setView(await agentCall<WorkMcpView>(method))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [])

  useEffect(() => {
    void load()
    const refresh = () => void load()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [load])

  const run = async (method: string, params: Record<string, unknown>, done?: string) => {
    setBusy(true)
    try {
      setView(await agentCall<WorkMcpView>(method, params))
      if (done) toast.success(done)
      return true
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : t('mcp.failed'))
      return false
    } finally { setBusy(false) }
  }

  if (failed) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-[14px] bg-[var(--color-bg-muted)] px-3.5 py-3 text-[13px] text-[var(--color-fg-muted)]">
        {t('mcp.loadFailed')}
        <Button variant="ghost" size="xs" onClick={() => void load()}>{t('memory.retry')}</Button>
      </div>
    )
  }
  if (!view) {
    return <div className="flex h-24 items-center justify-center text-[var(--color-fg-faint)]"><Loader2 size={16} aria-hidden className="animate-spin motion-reduce:animate-none" /></div>
  }

  return (
    <SettingsSection title={t('mcp.title')} description={t('mcp.body')}>
      {view.errors.length > 0 && (
        <ul className="mb-3 flex flex-col gap-1 rounded-[14px] bg-[var(--color-warning-soft,var(--color-bg-muted))] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--color-fg-muted)]" data-work-mcp-errors>
          {view.errors.map((error) => <li key={error} className="[overflow-wrap:anywhere]">{error}</li>)}
        </ul>
      )}
      <div className={GROUP} data-work-mcp-shared-group>
        <Header icon={ServerCog} title={t('mcp.shared')} detail={t('mcp.sharedDetail')} />
        {view.shared.length ? (
          <ul className="flex flex-col gap-1.5">
            {view.shared.map((server) => (
              <SharedServer key={server.id} server={server} busy={busy}
                onValues={(values) => run('mcp.setValues', { id: server.id, values }, t('mcp.saved'))}
                onServer={(change) => void run('mcp.setServer', { name: server.name, ...change })} />
            ))}
          </ul>
        ) : <p className="px-2.5 pb-2 text-[12.5px] text-[var(--color-fg-muted)]">{t('mcp.noShared')}</p>}
      </div>
      <div className={cn(GROUP, 'mt-3')} data-work-mcp-local-group>
        <Header icon={Laptop} title={t('mcp.local')} detail={view.file}>
          <Button variant="ghost" size="xs" disabled={busy} leadingIcon={<RefreshCw size={13} aria-hidden />} onClick={() => void run('mcp.reload', {})}>{t('mcp.reload')}</Button>
        </Header>
        <ul className="flex flex-col gap-1.5">
          {view.local.map((server) => (
            <LocalServer key={server.name} server={server} busy={busy}
              onServer={(change) => void run('mcp.setServer', { name: server.name, ...change })}
              onRemove={() => void run('mcp.remove', { name: server.name }, t('mcp.removed'))} />
          ))}
          <li><AddServer busy={busy} onAdd={(name, config) => run('mcp.add', { name, config }, t('mcp.added'))} /></li>
        </ul>
      </div>
    </SettingsSection>
  )
}

export default WorkMcpSettings
