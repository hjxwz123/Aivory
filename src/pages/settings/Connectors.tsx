import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { AlertCircle, ArrowUpRight, CheckCircle2, ChevronRight, Eye, EyeOff, Plus, Search } from '@/components/icons'
import { SettingsPageHeader } from '@/components/settings/settings-section'
import { ConnectorTile } from '@/components/connectors/connector-tile'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ApiError } from '@/api/client'
import { connectConnector, disconnectConnector, listConnectors, type ApiConnector } from '@/api/connectors'
import { toast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'
import { ADD_PERSONAL_MCP_PATH, refreshWorkTools } from '@/lib/work-tools-refresh'
import { useSettingsModal } from '@/store/settings-modal'

const CATEGORIES = ['all', 'docs', 'office', 'dev', 'life', 'custom'] as const
type Category = (typeof CATEGORIES)[number]

function errorText(error: unknown, fallback: string) {
  return error instanceof ApiError && error.message ? error.message : fallback
}

/**
 * Settings → 连接器: a gallery of remote services (built-in and added by the
 * administrator). Connecting one with your own token makes its tools usable in
 * chat and in desktop work mode.
 */
export default function Connectors() {
  const { t } = useTranslation(['settings', 'common'])
  const [connectors, setConnectors] = useState<ApiConnector[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<Category>('all')
  const [selected, setSelected] = useState<ApiConnector | null>(null)

  useEffect(() => {
    let alive = true
    listConnectors()
      .then((list) => { if (alive) setConnectors(list) })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [])

  const replace = (next: ApiConnector) => {
    setConnectors((list) => list?.map((item) => item.id === next.id ? next : item) ?? null)
    setSelected((current) => current?.id === next.id ? next : current)
    refreshWorkTools()
  }

  const present = useMemo(() => new Set((connectors ?? []).map((item) => CATEGORIES.includes(item.category as Category) ? item.category : 'custom')), [connectors])
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return (connectors ?? []).filter((item) => {
      const itemCategory = CATEGORIES.includes(item.category as Category) ? item.category : 'custom'
      if (category !== 'all' && itemCategory !== category) return false
      return !needle || item.name.toLowerCase().includes(needle) || item.description.toLowerCase().includes(needle)
    })
  }, [connectors, query, category])
  const connected = visible.filter((item) => item.connection)
  const available = visible.filter((item) => !item.connection)

  return (
    <div className="mx-auto max-w-[60rem]" data-settings-connectors>
      <SettingsPageHeader title={t('settings:connectors.title')} />
      <p className="-mt-2 mb-5 max-w-[42rem] text-pretty text-[13.5px] leading-relaxed text-[var(--color-fg-muted)]">{t('settings:connectors.intro')}</p>

      <div className="mb-5 flex flex-col gap-3">
        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('settings:connectors.search')}
          aria-label={t('settings:connectors.search')} leadingIcon={<Search size={15} aria-hidden />} />
        <div role="tablist" aria-label={t('settings:connectors.categories.label')} className="-mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none]">
          {CATEGORIES.filter((item) => item === 'all' || present.has(item)).map((item) => (
            <button key={item} type="button" role="tab" aria-selected={category === item} onClick={() => setCategory(item)}
              className={cn('interactive h-8 shrink-0 whitespace-nowrap rounded-full px-3 text-[12.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                category === item ? 'bg-[var(--color-fg)] font-medium text-[var(--color-bg)]' : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]')}>
              {t(`settings:connectors.categories.${item}`)}
            </button>
          ))}
        </div>
      </div>

      {connectors === null ? (
        failed ? (
          <p className="py-8 text-sm text-[var(--color-fg-subtle)]">{t('settings:connectors.loadFailed')}</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2" aria-busy>
            {[0, 1, 2, 3].map((item) => <div key={item} className="h-[8.5rem] animate-pulse rounded-[18px] bg-[var(--color-bg-muted)]" />)}
          </div>
        )
      ) : visible.length === 0 ? (
        <p className="py-8 text-sm text-[var(--color-fg-subtle)]">{t('settings:connectors.noMatch')}</p>
      ) : (
        <>
          {connected.length > 0 && (
            <ConnectorGrid title={t('settings:connectors.connected')} items={connected} onOpen={setSelected} />
          )}
          {available.length > 0 && (
            <ConnectorGrid title={connected.length ? t('settings:connectors.more') : null} items={available} onOpen={setSelected} />
          )}
        </>
      )}

      {connectors !== null && <CustomMCPRow />}

      <ConnectorDialog connector={selected} onClose={() => setSelected(null)} onChange={replace} />
    </div>
  )
}

/** Any other remote MCP service is added to the personal library shared with chat. */
function CustomMCPRow() {
  const { t } = useTranslation('settings')
  const navigate = useNavigate()
  return (
    <button type="button" data-connector-custom
      onClick={() => { useSettingsModal.getState().close(); navigate(ADD_PERSONAL_MCP_PATH) }}
      className="interactive group flex w-full items-center gap-3 rounded-[18px] bg-[var(--color-bg-muted)] p-4 text-left hover:bg-[var(--color-tool-idle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
      <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--color-surface)] text-[var(--color-fg-muted)] shadow-[var(--shadow-xs)] group-hover:text-[var(--color-accent)]">
        <Plus size={18} aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-semibold text-[var(--color-fg)]">{t('connectors.customTitle')}</span>
        <span className="mt-0.5 block text-pretty text-[12.5px] leading-snug text-[var(--color-fg-muted)]">{t('connectors.customBody')}</span>
      </span>
      <ChevronRight size={16} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)] group-hover:text-[var(--color-fg)]" />
    </button>
  )
}

function ConnectorGrid({ title, items, onOpen }: { title: string | null; items: ApiConnector[]; onOpen: (item: ApiConnector) => void }) {
  return (
    <section className="mb-7">
      {title && <h2 className="mb-2.5 text-[12.5px] font-medium text-[var(--color-fg-muted)]">{title}</h2>}
      <div className="grid gap-3 sm:grid-cols-2">
        {items.map((item) => <ConnectorCard key={item.id} connector={item} onOpen={() => onOpen(item)} />)}
      </div>
    </section>
  )
}

function ConnectorCard({ connector, onOpen }: { connector: ApiConnector; onOpen: () => void }) {
  const { t } = useTranslation('settings')
  const connection = connector.connection
  const failing = Boolean(connection?.last_error)
  return (
    <button type="button" onClick={onOpen} data-connector-card={connector.id}
      className="interactive group flex min-h-[8.5rem] w-full flex-col rounded-[18px] bg-[var(--color-surface)] p-4 text-left shadow-[var(--shadow-xs)] transition-[box-shadow,transform] duration-[var(--duration-fast)] ease-[var(--ease-out)] hover:-translate-y-px hover:shadow-[var(--shadow-md)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] motion-reduce:hover:translate-y-0">
      <div className="flex w-full items-start gap-3">
        <ConnectorTile name={connector.name} color={connector.color} icon={connector.icon} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[14.5px] font-semibold text-[var(--color-fg)]">{connector.name}</span>
            {connector.builtin && <Badge size="xs" variant="neutral">{t('connectors.official')}</Badge>}
          </div>
          <p className="mt-1 line-clamp-2 text-[12.5px] leading-snug text-[var(--color-fg-muted)]">{connector.description}</p>
        </div>
      </div>
      <div className="mt-auto flex w-full items-center justify-between gap-2 pt-3">
        {connection ? (
          <span className={cn('inline-flex min-w-0 items-center gap-1.5 text-[12px]', failing ? 'text-[var(--color-danger)]' : 'text-[var(--color-success)]')}>
            {failing ? <AlertCircle size={13} aria-hidden /> : <CheckCircle2 size={13} aria-hidden />}
            <span className="truncate">{failing ? t('connectors.needsAttention') : t('connectors.connectedTools', { count: connection.tool_count })}</span>
          </span>
        ) : <span className="text-[12px] text-[var(--color-fg-subtle)]">{t('connectors.notConnected')}</span>}
        <span className={cn('inline-flex h-7 shrink-0 items-center rounded-full px-3 text-[12px] font-medium transition-colors duration-[var(--duration-fast)]',
          connection ? 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)] group-hover:text-[var(--color-fg)]' : 'bg-[var(--color-fg)] text-[var(--color-bg)]')}>
          {connection ? t('connectors.manage') : t('connectors.connect')}
        </span>
      </div>
    </button>
  )
}

function ConnectorDialog({ connector, onClose, onChange }: {
  connector: ApiConnector | null
  onClose: () => void
  onChange: (next: ApiConnector) => void
}) {
  const { t } = useTranslation(['settings', 'common'])
  const [values, setValues] = useState<Record<string, string>>({})
  const [shown, setShown] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState<'connect' | 'disconnect' | null>(null)
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    setValues(Object.fromEntries((connector?.fields ?? []).map((field) => [field.key, field.secret ? '' : field.default ?? ''])))
    setShown({})
    setEditing(!connector?.connection)
  }, [connector])

  if (!connector) return null
  const connection = connector.connection
  const missing = connector.fields.some((field) => !field.optional && !values[field.key]?.trim() && !(field.default && !field.secret))

  const connect = async () => {
    setBusy('connect')
    try {
      const next = await connectConnector(connector.id, values)
      onChange(next)
      if (next.connection?.last_error) toast.error(t('settings:connectors.connectedWithError'))
      else toast.success(t('settings:connectors.connectedToast', { name: connector.name }))
    } catch (error) {
      toast.error(errorText(error, t('settings:connectors.connectFailed')))
    } finally { setBusy(null) }
  }
  const disconnect = async () => {
    setBusy('disconnect')
    try {
      await disconnectConnector(connector.id)
      onChange({ ...connector, connection: null })
      toast.success(t('settings:connectors.disconnected'))
    } catch (error) {
      toast.error(errorText(error, t('settings:connectors.disconnectFailed')))
    } finally { setBusy(null) }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent className="max-w-[30rem]" data-connector-dialog={connector.id}>
        <DialogHeader>
          <div className="flex items-center gap-3">
            <ConnectorTile name={connector.name} color={connector.color} icon={connector.icon} size="lg" />
            <div className="min-w-0">
              <DialogTitle className="flex items-center gap-2">
                <span className="truncate">{connector.name}</span>
                {connector.builtin && <Badge size="xs" variant="neutral">{t('settings:connectors.official')}</Badge>}
              </DialogTitle>
              <DialogDescription className="mt-1 text-pretty">{connector.description}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <DialogBody className="flex flex-col gap-4">
          {connection && (
            <div className={cn('flex items-start gap-2.5 rounded-[14px] px-3.5 py-3 text-[13px]',
              connection.last_error ? 'bg-[var(--color-danger-soft)] text-[var(--color-danger)]' : 'bg-[var(--color-success-soft)] text-[var(--color-success)]')}>
              {connection.last_error ? <AlertCircle size={15} aria-hidden className="mt-0.5 shrink-0" /> : <CheckCircle2 size={15} aria-hidden className="mt-0.5 shrink-0" />}
              <div className="min-w-0">
                <p className="font-medium">{connection.last_error ? t('settings:connectors.needsAttention') : t('settings:connectors.connectedTools', { count: connection.tool_count })}</p>
                <p className="mt-0.5 text-[12.5px] leading-snug opacity-90 [overflow-wrap:anywhere]">{connection.last_error || t('settings:connectors.usableIn')}</p>
              </div>
            </div>
          )}

          {editing ? (
            <form id="connector-form" className="flex flex-col gap-3.5" onSubmit={(event) => { event.preventDefault(); if (!missing) void connect() }}>
              {connector.setup_url && (
                <a href={connector.setup_url} target="_blank" rel="noreferrer noopener"
                  className="interactive inline-flex w-fit items-center gap-1 text-[13px] font-medium text-[var(--color-accent)] hover:underline">
                  {t('settings:connectors.getCredential')}<ArrowUpRight size={13} aria-hidden />
                </a>
              )}
              {connector.fields.map((field) => {
                const visible = !field.secret || shown[field.key]
                return (
                  <label key={field.key} className="flex flex-col gap-1.5">
                    <span className="text-[13px] font-medium text-[var(--color-fg)]">
                      {field.label}{field.optional && <span className="ml-1 font-normal text-[var(--color-fg-subtle)]">{t('settings:connectors.optional')}</span>}
                    </span>
                    <Input
                      value={values[field.key] ?? ''}
                      onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
                      placeholder={field.placeholder || (field.default && !field.secret ? field.default : '')}
                      type={visible ? 'text' : 'password'}
                      autoComplete="off"
                      spellCheck={false}
                      data-connector-field={field.key}
                      trailingSlot={field.secret ? (
                        <button type="button" onClick={() => setShown((current) => ({ ...current, [field.key]: !current[field.key] }))}
                          aria-label={visible ? t('settings:connectors.hide') : t('settings:connectors.show')}
                          className="interactive inline-flex size-7 items-center justify-center rounded-full text-[var(--color-fg-subtle)] hover:text-[var(--color-fg)]">
                          {visible ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
                        </button>
                      ) : undefined}
                    />
                    {field.help && <span className="text-[12px] leading-snug text-[var(--color-fg-subtle)]">{field.help}</span>}
                  </label>
                )
              })}
              <p className="text-[12px] leading-snug text-[var(--color-fg-subtle)]">{t('settings:connectors.privacy')}</p>
            </form>
          ) : null}
        </DialogBody>

        <DialogFooter className="gap-2 sm:justify-between">
          {connection ? (
            <Button type="button" variant="ghost" className="text-[var(--color-danger)] hover:text-[var(--color-danger)]" disabled={busy !== null}
              loading={busy === 'disconnect'} onClick={() => void disconnect()} data-connector-action="disconnect">
              {t('settings:connectors.disconnect')}
            </Button>
          ) : <span />}
          <div className="flex items-center gap-2">
            {connector.docs_url && !editing && (
              <Button asChild variant="ghost"><a href={connector.docs_url} target="_blank" rel="noreferrer noopener">{t('settings:connectors.docs')}</a></Button>
            )}
            {editing ? (
              <Button type="submit" form="connector-form" disabled={busy !== null || missing} loading={busy === 'connect'} data-connector-action="connect">
                {connection ? t('settings:connectors.reconnect') : t('settings:connectors.connect')}
              </Button>
            ) : (
              <Button type="button" variant="secondary" onClick={() => setEditing(true)} data-connector-action="edit">{t('settings:connectors.updateCredential')}</Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
