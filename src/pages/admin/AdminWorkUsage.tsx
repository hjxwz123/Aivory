import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { LoaderCircle, RotateCw, ScrollText, Search, Trash2, X } from '@/components/icons'
import { ApiError } from '@/api/client'
import {
  deleteAdminWorkUsage, deleteAdminWorkUsageFiltered, listAdminWorkModels, listAdminWorkUsage,
  type ApiWorkModel, type ApiWorkUsage, type ApiWorkUsagePage, type WorkUsageQuery,
} from '@/api/work-models'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { AdminTable, type AdminTableColumn } from '@/components/admin/AdminTable'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Pagination } from '@/components/ui/pagination'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetBody, SheetClose, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Tooltip } from '@/components/ui/tooltip'
import { toast } from '@/hooks/use-toast'
import { formatWorkCredits } from '@/lib/work-account-state'

const PAGE_SIZE = 50
const RANGES = ['all', '24h', '7d', '30d'] as const
const RANGE_SECONDS: Record<typeof RANGES[number], number> = { all: 0, '24h': 86_400, '7d': 7 * 86_400, '30d': 30 * 86_400 }
const EMPTY = { q: '', model: 'all', status: 'all', range: '7d' as typeof RANGES[number] }

function usageQuery(filters: typeof EMPTY): Omit<WorkUsageQuery, 'page' | 'page_size'> {
  const { q, model, status, range } = filters
  return {
    q: q.trim() || undefined,
    model: model === 'all' ? undefined : model,
    status: status === 'all' ? undefined : status,
    from: RANGE_SECONDS[range] ? Math.floor(Date.now() / 1000) - RANGE_SECONDS[range] : undefined,
  }
}

/** Admin → 审计与日志 → 调用日志 → 工作模式: every relayed work-mode request and what it cost. */
export default function AdminWorkUsage({ modeSwitch }: { modeSwitch?: ReactNode } = {}) {
  const { t, i18n } = useTranslation('admin')
  const [filters, setFilters] = useState(EMPTY)
  const [request, setRequest] = useState({ filters: EMPTY, page: 1, revision: 0 })
  const [data, setData] = useState<ApiWorkUsagePage | null>(null)
  const [models, setModels] = useState<ApiWorkModel[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [selected, setSelected] = useState<ApiWorkUsage | null>(null)
  const [confirmOne, setConfirmOne] = useState<ApiWorkUsage | null>(null)
  const [confirmBulk, setConfirmBulk] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)
  const deleting = bulkBusy || busyId !== null
  const number = useMemo(() => new Intl.NumberFormat(i18n.language || undefined), [i18n.language])
  const timeFmt = useMemo(() => new Intl.DateTimeFormat(i18n.language || undefined, { dateStyle: 'short', timeStyle: 'medium' }), [i18n.language])
  const refresh = () => setRequest((current) => ({ ...current, revision: current.revision + 1 }))
  const update = (patch: Partial<typeof EMPTY>) => setFilters((current) => ({ ...current, ...patch }))
  const hasFilters = JSON.stringify(filters) !== JSON.stringify(EMPTY)

  useEffect(() => { void listAdminWorkModels().then((result) => setModels(result.models)).catch(() => {}) }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setRequest((current) => JSON.stringify(current.filters) === JSON.stringify(filters) ? current : { ...current, filters, page: 1 })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [filters])

  useEffect(() => {
    let current = true
    setLoading(true)
    setFailed(false)
    listAdminWorkUsage({ page: request.page, page_size: PAGE_SIZE, ...usageQuery(request.filters) })
      .then((result) => { if (current) setData(result) })
      .catch((error: unknown) => {
        if (!current) return
        setFailed(true)
        toast.error(error instanceof ApiError ? error.message : t('common.failed'))
      })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [request, t])

  async function deleteOne(row: ApiWorkUsage) {
    if (deleting) return
    setBusyId(row.id)
    try {
      await deleteAdminWorkUsage(row.id)
      setConfirmOne(null)
      setSelected((current) => current?.id === row.id ? null : current)
      toast.success(t('usage.deleted', { count: 1 }))
      refresh()
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('common.failed'))
    } finally {
      setBusyId(null)
    }
  }

  async function deleteFiltered() {
    if (deleting) return
    setBulkBusy(true)
    try {
      // The filters on screen, not a pending edit still waiting for its debounce.
      const result = await deleteAdminWorkUsageFiltered(usageQuery(request.filters))
      setConfirmBulk(false)
      setSelected(null)
      toast.success(t('usage.deleted', { count: result.deleted }))
      setRequest((current) => ({ ...current, page: 1, revision: current.revision + 1 }))
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('common.failed'))
    } finally {
      setBulkBusy(false)
    }
  }

  const totals = data?.totals
  const statusCell = (row: ApiWorkUsage) => {
    const color = row.status === 'ok' ? 'text-[var(--color-success)]' : row.status === 'aborted' ? 'text-[var(--color-fg-muted)]' : 'text-[var(--color-danger)]'
    return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] ${color}`}><span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />{t(`workUsage.status.${row.status}`)}{row.http_status && row.status === 'error' ? ` ${row.http_status}` : ''}</span>
  }
  const columns: AdminTableColumn<ApiWorkUsage>[] = [
    { id: 'time', header: t('logs.table.time'), width: 140, render: (row) => <span className="whitespace-nowrap text-[12px] text-[var(--color-fg-muted)]">{timeFmt.format(row.created_at * 1000)}</span> },
    { id: 'user', header: t('workUsage.user'), width: 160, render: (row) => <Identity primary={row.user_name || row.user_email || row.user_id} secondary={row.user_name ? row.user_email : ''} /> },
    { id: 'model', header: t('workUsage.model'), width: 170, render: (row) => <Identity primary={row.model_label || row.model} secondary={row.model_label ? row.model : ''} mono /> },
    { id: 'task', header: t('workUsage.sessionTitle'), width: 200, render: (row) => <Identity primary={row.work_session_title || '—'} secondary={row.work_session_id} mono /> },
    { id: 'channel', header: t('workUsage.channel'), width: 120, render: (row) => <span className="block truncate text-[12px] text-[var(--color-fg-muted)]">{row.channel_name || '—'}</span> },
    { id: 'status', header: t('workUsage.statusHeader'), width: 90, render: statusCell },
    { id: 'tokens', header: t('workUsage.tokens'), width: 180, render: (row) => (
      <span className="whitespace-nowrap text-[12px] tabular-nums text-[var(--color-fg-muted)]">
        {number.format(row.input_tokens)} / {number.format(row.output_tokens)}
        {row.cache_read_tokens ? <span className="text-[var(--color-fg-subtle)]"> · {t('workUsage.cached', { count: row.cache_read_tokens, formatted: number.format(row.cache_read_tokens) })}</span> : null}
      </span>
    ) },
    { id: 'credits', header: `${t('workUsage.credits')} / ${t('workUsage.cost')}`, width: 110, align: 'right', render: (row) => (
      <span className="flex flex-col items-end whitespace-nowrap tabular-nums">
        <span className="text-[12px] font-medium">{formatWorkCredits(row.credits)}{row.estimated ? <span className="ml-1 font-normal text-[var(--color-fg-subtle)]">*</span> : null}</span>
        <span className="text-[12px] text-[var(--color-fg-subtle)]">${row.cost.toLocaleString(undefined, { maximumFractionDigits: 5 })}</span>
      </span>
    ) },
    { id: 'latency', header: t('workUsage.latency'), width: 110, render: (row) => (
      <span className="whitespace-nowrap text-[12px] tabular-nums text-[var(--color-fg-muted)]">{row.first_byte_ms ? `${(row.first_byte_ms / 1000).toFixed(1)}s / ` : ''}{(row.duration_ms / 1000).toFixed(1)}s</span>
    ) },
    { id: 'actions', header: <span className="sr-only">{t('common.actions')}</span>, width: 52, align: 'right', render: (row) => (
      <button
        type="button"
        onClick={(event) => { event.stopPropagation(); setConfirmOne(row) }}
        onKeyDown={(event) => event.stopPropagation()}
        disabled={deleting}
        aria-busy={busyId === row.id || undefined}
        aria-label={t('usage.deleteRow')}
        className="inline-flex size-7 items-center justify-center rounded-[6px] text-[var(--color-fg-subtle)] interactive hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:opacity-40"
      >
        {busyId === row.id ? <LoaderCircle size={13} className="animate-spin" aria-hidden /> : <Trash2 size={13} aria-hidden />}
      </button>
    ) },
  ]

  return (
    <div data-admin-work-usage>
      <AdminPageHeader title={t('logs.callLogs')} description={t('workUsage.lead')} actions={(
        <div className="flex items-center gap-2 max-sm:w-full">
          <span className="mr-1 text-[12px] tabular-nums text-[var(--color-fg-muted)]">{t('logs.total', { count: data?.total ?? 0 })}</span>
          <Tooltip content={t('logs.refresh')}><Button variant="ghost" size="icon" disabled={loading} aria-label={t('logs.refresh')} onClick={refresh}><RotateCw size={16} aria-hidden /></Button></Tooltip>
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={<Trash2 size={14} aria-hidden />}
            disabled={!data?.total || loading || deleting}
            onClick={() => setConfirmBulk(true)}
            className="text-[var(--color-danger)] hover:bg-[var(--color-danger-soft)] max-sm:min-h-[var(--tap-min)] max-sm:flex-1"
          >
            {t('usage.deleteFiltered')}
          </Button>
        </div>
      )} />
      {modeSwitch}

      {totals && (
        <dl className="mt-6 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {([
            ['requests', number.format(totals.requests)],
            ['errors', number.format(totals.errors)],
            ['input', number.format(totals.input_tokens)],
            ['output', number.format(totals.output_tokens)],
            ['credits', formatWorkCredits(totals.credits)],
            ['cost', `$${totals.cost.toLocaleString(undefined, { maximumFractionDigits: 4 })}`],
          ] as const).map(([key, value]) => (
            <div key={key} className="min-w-0 rounded-[12px] bg-[var(--color-bg-muted)] px-3.5 py-3">
              <dt className="truncate text-[12px] text-[var(--color-fg-subtle)]">{t(`workUsage.totals.${key}`)}</dt>
              <dd className={`mt-1 truncate text-[17px] font-semibold tabular-nums ${key === 'errors' && totals.errors > 0 ? 'text-[var(--color-danger)]' : ''}`}>{value}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1 sm:max-w-[26rem]">
          <Search size={15} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-fg-subtle)]" />
          <Input value={filters.q} maxLength={160} onChange={(event) => update({ q: event.target.value })} placeholder={t('workUsage.search')} aria-label={t('workUsage.search')} className="pl-9" />
        </div>
        <Select value={filters.model} onValueChange={(model) => update({ model })}>
          <SelectTrigger className="w-44" aria-label={t('workUsage.model')}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('workUsage.allModels')}</SelectItem>
            {models.map((model) => <SelectItem key={model.id} value={model.model}>{model.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={filters.status} onValueChange={(status) => update({ status })}>
          <SelectTrigger className="w-32" aria-label={t('workUsage.statusHeader')}><SelectValue /></SelectTrigger>
          <SelectContent>{['all', 'ok', 'error', 'aborted'].map((status) => <SelectItem key={status} value={status}>{t(`workUsage.status.${status}`)}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={filters.range} onValueChange={(range) => update({ range: range as typeof RANGES[number] })}>
          <SelectTrigger className="w-32" aria-label={t('workUsage.range')}><SelectValue /></SelectTrigger>
          <SelectContent>{RANGES.map((range) => <SelectItem key={range} value={range}>{t(`workUsage.ranges.${range}`)}</SelectItem>)}</SelectContent>
        </Select>
        {hasFilters && <Tooltip content={t('logs.resetFilters')}><Button variant="ghost" size="icon" aria-label={t('logs.resetFilters')} onClick={() => setFilters(EMPTY)}><X size={16} aria-hidden /></Button></Tooltip>}
      </div>

      <section className="mt-4" aria-busy={loading}>
        {loading && !data ? <PanelFallback /> : failed ? <ErrorState size="panel" retry={refresh} /> : !data || data.records.length === 0 ? (
          <EmptyState size="panel" icon={<ScrollText aria-hidden />} title={t('workUsage.empty')} description={t('workUsage.emptyBody')} />
        ) : (
          <div className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
            <AdminTable items={data.records} columns={columns} rowKey={(row) => row.id} label={t('logs.callLogs')}
              renderRow={(row, _index, cells) => (
                <tr key={row.id} role="button" tabIndex={0} aria-label={t('logs.openDetail', { id: row.id })} onClick={() => setSelected(row)}
                  onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setSelected(row) } }}
                  className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring)]">{cells}</tr>
              )} />
            {data.total > PAGE_SIZE && <Pagination page={request.page} pageCount={Math.max(1, Math.ceil(data.total / PAGE_SIZE))} onPage={(page) => setRequest((current) => ({ ...current, page }))} />}
          </div>
        )}
        {data?.records.some((row) => row.estimated) && <p className="mt-2 text-[12px] text-[var(--color-fg-subtle)]">{t('workUsage.estimatedNote')}</p>}
      </section>

      <Sheet open={Boolean(selected)} onOpenChange={(open) => !open && setSelected(null)}>
        <SheetContent side="right" size="lg" label={t('workUsage.detail')} className="max-w-[calc(100vw-var(--safe-left)-var(--safe-right))]">
          <SheetHeader className="flex items-start justify-between gap-4">
            <div className="min-w-0"><SheetTitle>{t('workUsage.detail')}</SheetTitle><p className="mt-1.5 break-all font-mono text-[12px] text-[var(--color-fg-muted)]">{selected?.id}</p></div>
            <SheetClose asChild><Button variant="ghost" size="icon" aria-label={t('common.close')}><X size={16} aria-hidden /></Button></SheetClose>
          </SheetHeader>
          <SheetBody className="space-y-5 pb-6">
            {selected && <>
              <div className="flex flex-wrap items-center gap-3">{statusCell(selected)}<span className="text-sm font-medium">{selected.model_label || selected.model}</span></div>
              <dl className="grid grid-cols-1 gap-x-4 gap-y-4 text-[12px] min-[380px]:grid-cols-2">
                <DetailItem label={t('logs.table.time')} value={timeFmt.format(selected.created_at * 1000)} />
                <DetailItem label={t('workUsage.user')} value={selected.user_email || selected.user_id} />
                <DetailItem label={t('workUsage.sessionTitle')} value={selected.work_session_title || ''} />
                <DetailItem label={t('workUsage.sessionId')} value={selected.work_session_id || ''} mono />
                <DetailItem label={t('workUsage.model')} value={selected.model} mono />
                <DetailItem label={t('workUsage.api')} value={selected.api} mono />
                <DetailItem label={t('workUsage.channel')} value={selected.channel_name || selected.channel_id || ''} />
                <DetailItem label={t('workUsage.period')} value={selected.period || t('workUsage.basePrice')} />
                <DetailItem label={t('workUsage.inputTokens')} value={number.format(selected.input_tokens)} />
                <DetailItem label={t('workUsage.outputTokens')} value={number.format(selected.output_tokens)} />
                <DetailItem label={t('workUsage.cacheRead')} value={number.format(selected.cache_read_tokens)} />
                <DetailItem label={t('workUsage.cacheWrite')} value={number.format(selected.cache_write_tokens)} />
                <DetailItem label={t('workUsage.credits')} value={`${formatWorkCredits(selected.credits)}${selected.estimated ? ` (${t('workUsage.estimated')})` : ''}`} />
                <DetailItem label={t('workUsage.cost')} value={`$${selected.cost.toLocaleString(undefined, { maximumFractionDigits: 6 })}`} />
                <DetailItem label={t('workUsage.firstByte')} value={selected.first_byte_ms ? `${selected.first_byte_ms} ms` : ''} />
                <DetailItem label={t('workUsage.duration')} value={`${selected.duration_ms} ms`} />
                <DetailItem label={t('workUsage.stream')} value={selected.stream ? t('workUsage.yes') : t('workUsage.no')} />
                <DetailItem label="HTTP" value={selected.http_status ? String(selected.http_status) : ''} mono />
              </dl>
              {selected.error && (
                <section className="min-w-0">
                  <h3 className="mb-1.5 text-[12px] font-medium text-[var(--color-fg-subtle)]">{t('workUsage.error')}</h3>
                  <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap break-words rounded-[8px] bg-[var(--color-danger-soft)] p-3 font-mono text-[12px] leading-relaxed text-[var(--color-danger)]">{selected.error}</pre>
                </section>
              )}
            </>}
          </SheetBody>
          <div className="flex justify-end px-5 py-4">
            <Button
              size="sm"
              variant="destructive"
              leadingIcon={busyId === selected?.id ? <LoaderCircle size={14} className="animate-spin" aria-hidden /> : <Trash2 size={14} aria-hidden />}
              disabled={!selected || deleting}
              onClick={() => selected && setConfirmOne(selected)}
            >
              {t('usage.deleteRow')}
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      <Dialog open={confirmBulk} onOpenChange={(open) => { if (!bulkBusy) setConfirmBulk(open) }}>
        <DialogContent size="sm" closeDisabled={bulkBusy}>
          <DialogHeader>
            <DialogTitle>{t('usage.deleteConfirm.title')}</DialogTitle>
            <DialogDescription>
              {request.filters.range === 'all'
                ? t('usage.deleteConfirm.body', { count: data?.total ?? 0 })
                : t('usage.deleteConfirm.bodyRange', { count: data?.total ?? 0, range: t(`workUsage.ranges.${request.filters.range}`) })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmBulk(false)} disabled={bulkBusy}>{t('common.cancel')}</Button>
            <Button variant="destructive" loading={bulkBusy} onClick={() => void deleteFiltered()}>{t('usage.deleteConfirm.action')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmOne !== null} onOpenChange={(open) => { if (!open && busyId === null) setConfirmOne(null) }}>
        <DialogContent size="sm" closeDisabled={busyId !== null}>
          <DialogHeader>
            <DialogTitle>{t('usage.deleteOneConfirm.title')}</DialogTitle>
            <DialogDescription>{t('usage.deleteOneConfirm.body')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmOne(null)} disabled={busyId !== null}>{t('common.cancel')}</Button>
            <Button variant="destructive" loading={busyId !== null} onClick={() => { if (confirmOne) void deleteOne(confirmOne) }}>{t('usage.deleteConfirm.action')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function Identity({ primary, secondary, mono }: { primary: string; secondary?: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-[12px] font-medium" title={primary}>{primary}</p>
      {secondary && <p className={`mt-0.5 truncate text-[12px] text-[var(--color-fg-subtle)] ${mono ? 'font-mono' : ''}`} title={secondary}>{secondary}</p>}
    </div>
  )
}

function DetailItem({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return <div className="min-w-0"><dt className="mb-1 text-[var(--color-fg-subtle)]">{label}</dt><dd className={`break-all ${mono ? 'font-mono' : ''}`}>{value || '—'}</dd></div>
}
