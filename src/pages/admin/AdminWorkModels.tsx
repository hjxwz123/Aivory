import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Brain, Clock, Cpu, Image as ImageIcon, KeyRound, Layers, Pencil, Pin, Plus, Trash2, X } from '@/components/icons'
import { ApiError } from '@/api/client'
import {
  WORK_MODEL_APIS, WORK_THINKING_LEVELS,
  createAdminWorkChannel, createAdminWorkModel, deleteAdminWorkChannel, deleteAdminWorkModel,
  listAdminWorkChannels, listAdminWorkModels, reorderAdminWorkModels, updateAdminWorkChannel, updateAdminWorkModel,
  type ApiWorkChannel, type ApiWorkChannelInput, type ApiWorkModel, type ApiWorkModelBinding, type ApiWorkModelInput,
  type WorkModelAPI, type WorkModelThinkingLevel, type WorkPrice, type WorkPricePeriod,
} from '@/api/work-models'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { AdminSortableList } from '@/components/admin/AdminSortableList'
import { AdminTable } from '@/components/admin/AdminTable'
import { IconUploader } from '@/components/admin/icon-uploader'
import { ModelIcon } from '@/components/chat/model-icon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/ui/label'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/hooks/use-toast'
import '@/i18n/work-resources'
import { formatContextWindow, formatWorkCredits } from '@/lib/work-account-state'
import { GEMINI_BASE_URL, geminiThinkingLevels } from '@/lib/work-gemini'
import { cn } from '@/lib/utils'

type Tab = 'models' | 'channels'

const API_LABELS: Record<WorkModelAPI, string> = {
  'openai-responses': 'OpenAI Responses',
  'openai-completions': 'Chat Completions',
  'anthropic-messages': 'Anthropic Messages',
  'google-generative-ai': 'Gemini API',
  deepseek: 'DeepSeek',
}
const CONTEXT_PRESETS = [128_000, 200_000, 256_000, 400_000, 1_000_000]
const PRICE_KEYS = ['input', 'output', 'cache_read', 'cache_write'] as const
const ZERO_PRICE: WorkPrice = { input: 0, output: 0, cache_read: 0, cache_write: 0 }

let uid = 0
const nextUid = () => `row-${++uid}`
// Channel affinity, in minutes of idle time (matches the server's 1–1440).
const AFFINITY_DEFAULT = 60
const AFFINITY_MAX = 1440
const AFFINITY_PRESETS = [5, 30, 60, 360, 1440] as const

type PeriodDraft = WorkPricePeriod & { uid: string }
type BindingDraft = ApiWorkModelBinding & { uid: string }
type ModelDraft = Omit<ApiWorkModelInput, 'price_periods' | 'channels'> & { price_periods: PeriodDraft[]; channels: BindingDraft[] }
type ChannelDraft = Omit<ApiWorkChannelInput, 'headers'> & { headers: { uid: string; name: string; value: string }[] }

function modelDraft(row: ApiWorkModel | null, channels: ApiWorkChannel[]): ModelDraft {
  return {
    model: row?.model ?? '',
    label: row?.label ?? '',
    description: row?.description ?? '',
    icon: row?.icon ?? '',
    api: row?.api ?? 'openai-responses',
    reasoning: row?.reasoning ?? false,
    thinking_levels: row?.thinking_levels ?? [],
    vision: row?.vision ?? false,
    context_window: row?.context_window ?? 128_000,
    max_output_tokens: row?.max_output_tokens ?? 0,
    price: row?.price ?? ZERO_PRICE,
    price_periods: (row?.price_periods ?? []).map((period) => ({ ...period, uid: nextUid() })),
    channel_affinity: row?.channel_affinity ?? false,
    channel_affinity_minutes: row?.channel_affinity_minutes || AFFINITY_DEFAULT,
    enabled: row?.enabled ?? true,
    sort_order: row?.sort_order ?? 0,
    channels: row
      ? row.channels.map((binding) => ({ ...binding, uid: nextUid() }))
      : channels.length === 1 ? [{ uid: nextUid(), channel_id: channels[0].id, upstream_model: '', priority: 1, weight: 100 }] : [],
  }
}

function channelDraft(row: ApiWorkChannel | null): ChannelDraft {
  return {
    name: row?.name ?? '',
    base_url: row?.base_url ?? '',
    api_key: '',
    headers: Object.entries(row?.headers ?? {}).map(([name, value]) => ({ uid: nextUid(), name, value })),
    enabled: row?.enabled ?? true,
    auto_disable_errors: row?.auto_disable_errors ?? 3,
    auto_disable_minutes: row?.auto_disable_minutes ?? 5,
    timeout_sec: row?.timeout_sec ?? 0,
    sort_order: row?.sort_order ?? 0,
  }
}

const clock = /^([01]\d|2[0-3]):[0-5]\d$/
const validGeminiId = (id: string, max: number) => id.length <= max && !id.includes('..') && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)

function modelThinkingLevels(draft: ModelDraft): readonly WorkModelThinkingLevel[] {
  if (draft.api !== 'google-generative-ai') return WORK_THINKING_LEVELS
  const upstream = [...draft.channels]
    .sort((a, b) => a.priority - b.priority || b.weight - a.weight || a.channel_id.localeCompare(b.channel_id))
    .map((binding) => binding.upstream_model.trim() || draft.model.trim())
    .find((id) => /^(?:gemini-|gemma-|gemma4-)/.test(id))
  return geminiThinkingLevels(upstream ?? draft.model.trim())
}

const numberValue = (value: string, fallback = 0) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}
const zeroPrice = (price: WorkPrice) => !price.input && !price.output && !price.cache_read && !price.cache_write
const isFree = (row: ApiWorkModel) => zeroPrice(row.price) && row.price_periods.every(zeroPrice)
const usd = (value: number) => (value ? `$${value.toLocaleString(undefined, { maximumFractionDigits: 4 })}` : '—')

type Translate = (key: string, options?: Record<string, unknown>) => string

/** "1 小时" / "90 分钟". */
const affinityTime = (t: Translate, minutes: number) => minutes % 60 === 0
  ? t('admin:workModels.affinity.hours', { count: minutes / 60 })
  : t('admin:workModels.affinity.minutes', { count: minutes })

function errorText(t: Translate, error: unknown): string {
  if (error instanceof ApiError) return t(`admin:workModels.errors.${error.message}`, { defaultValue: error.message })
  return t('admin:common.failed')
}

/** Admin → 工作模式模型: models and channels for desktop work mode, kept apart from chat's. */
export default function AdminWorkModels() {
  const { t } = useTranslation(['admin', 'common'])
  const [tab, setTab] = useState<Tab>('models')
  const [models, setModels] = useState<ApiWorkModel[]>([])
  const orderQueue = useRef(Promise.resolve())
  const [channels, setChannels] = useState<ApiWorkChannel[]>([])
  const [ratio, setRatio] = useState(0)
  const [zone, setZone] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [modelEditor, setModelEditor] = useState<{ row: ApiWorkModel | null; draft: ModelDraft } | null>(null)
  const [channelEditor, setChannelEditor] = useState<{ row: ApiWorkChannel | null; draft: ChannelDraft } | null>(null)
  const [saving, setSaving] = useState(false)
  const [toggling, setToggling] = useState('')
  const [confirm, setConfirm] = useState<{ kind: Tab; id: string; name: string } | null>(null)
  const [deleting, setDeleting] = useState(false)

  const load = async () => {
    setLoading(true)
    try {
      const [modelList, channelList] = await Promise.all([listAdminWorkModels(), listAdminWorkChannels()])
      setModels(modelList.models)
      setRatio(modelList.credits_per_usd)
      setZone(modelList.time_zone)
      setChannels(channelList)
      setLoadFailed(false)
    } catch {
      setLoadFailed(true)
    } finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [])

  const channelNames = useMemo(() => new Map(channels.map((channel) => [channel.id, channel.name])), [channels])

  const refreshChannels = async () => {
    try { setChannels(await listAdminWorkChannels()) } catch { /* the next load corrects counts */ }
  }

  const ordered = (rows: ApiWorkModel[]) => rows.map((row, sort_order) => ({ ...row, sort_order }))
  const persistOrder = (next: ApiWorkModel[]) => {
    orderQueue.current = orderQueue.current.then(async () => {
      try { await reorderAdminWorkModels(next.map((row) => row.id)) }
      catch (error) { toast.error(errorText(t, error)); await load() }
    })
  }

  const saveModel = async () => {
    if (!modelEditor) return
    const { row, draft } = modelEditor
    const levels = modelThinkingLevels(draft)
    const body: ApiWorkModelInput = {
      ...draft,
      thinking_levels: draft.thinking_levels.filter((level) => levels.includes(level)),
      price_periods: draft.price_periods.map(({ uid: _uid, ...period }) => period),
      channels: draft.channels.map(({ uid: _uid, consecutive_errors: _errors, disabled_until: _until, ...binding }) => binding),
    }
    setSaving(true)
    try {
      const saved = row ? await updateAdminWorkModel(row.id, body) : await createAdminWorkModel(body)
      setModels((current) => row ? current.map((item) => item.id === saved.id ? saved : item) : [...current, saved])
      setModelEditor(null)
      void refreshChannels()
      toast.success(t('admin:workModels.saved'))
    } catch (error) {
      toast.error(errorText(t, error))
    } finally { setSaving(false) }
  }

  const saveChannel = async () => {
    if (!channelEditor) return
    const { row, draft } = channelEditor
    const body: ApiWorkChannelInput = {
      ...draft,
      api_key: draft.api_key?.trim() || undefined,
      headers: Object.fromEntries(draft.headers.filter((header) => header.name.trim()).map((header) => [header.name.trim(), header.value])),
    }
    setSaving(true)
    try {
      const saved = row ? await updateAdminWorkChannel(row.id, body) : await createAdminWorkChannel(body)
      setChannels((current) => row ? current.map((item) => item.id === saved.id ? saved : item) : [...current, saved])
      setChannelEditor(null)
      toast.success(t('admin:workModels.saved'))
    } catch (error) {
      toast.error(errorText(t, error))
    } finally { setSaving(false) }
  }

  const toggleModel = async (row: ApiWorkModel, enabled: boolean) => {
    setToggling(row.id)
    try {
      const { id: _id, created_at: _c, updated_at: _u, ...rest } = row
      const saved = await updateAdminWorkModel(row.id, {
        ...rest, enabled, channels: row.channels.map(({ channel_id, upstream_model, priority, weight }) => ({ channel_id, upstream_model, priority, weight })),
      })
      setModels((current) => current.map((item) => item.id === saved.id ? saved : item))
    } catch (error) {
      toast.error(errorText(t, error))
    } finally { setToggling('') }
  }

  const toggleChannel = async (row: ApiWorkChannel, enabled: boolean) => {
    setToggling(row.id)
    try {
      const saved = await updateAdminWorkChannel(row.id, { ...channelDraft(row), headers: row.headers, api_key: undefined, enabled })
      setChannels((current) => current.map((item) => item.id === saved.id ? saved : item))
    } catch (error) {
      toast.error(errorText(t, error))
    } finally { setToggling('') }
  }

  const remove = async () => {
    if (!confirm) return
    setDeleting(true)
    try {
      if (confirm.kind === 'models') {
        await deleteAdminWorkModel(confirm.id)
        setModels((current) => current.filter((item) => item.id !== confirm.id))
        void refreshChannels()
      } else {
        await deleteAdminWorkChannel(confirm.id)
        setChannels((current) => current.filter((item) => item.id !== confirm.id))
      }
      setConfirm(null)
    } catch (error) {
      toast.error(errorText(t, error))
    } finally { setDeleting(false) }
  }

  const ready = !loading && !loadFailed
  const create = () => tab === 'models'
    ? setModelEditor({ row: null, draft: { ...modelDraft(null, channels), sort_order: Math.max(-1, ...models.map((row) => row.sort_order)) + 1 } })
    : setChannelEditor({ row: null, draft: channelDraft(null) })

  return (
    <div data-admin-work-models>
      <AdminPageHeader
        title={t('admin:workModels.title')}
        description={t('admin:workModels.lead')}
        actions={(
          <Button size="sm" leadingIcon={<Plus size={15} aria-hidden />} onClick={create} disabled={!ready} className="max-sm:min-h-[var(--tap-min)] max-sm:flex-1">
            {tab === 'models' ? t('admin:workModels.newModel') : t('admin:workModels.newChannel')}
          </Button>
        )}
      />

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl<Tab>
          label={t('admin:workModels.title')}
          value={tab}
          onChange={setTab}
          options={[
            { value: 'models', label: `${t('admin:workModels.tabs.models')}${models.length ? ` · ${models.length}` : ''}` },
            { value: 'channels', label: `${t('admin:workModels.tabs.channels')}${channels.length ? ` · ${channels.length}` : ''}` },
          ]}
        />
        {ready && (
          <p className="text-[12.5px] text-[var(--color-fg-subtle)]">
            {ratio > 0 ? t('admin:workModels.ratio', { ratio: ratio.toLocaleString() }) : t('admin:workModels.ratioOff')}
          </p>
        )}
      </div>

      <section className="mt-4" aria-label={tab === 'models' ? t('admin:workModels.tabs.models') : t('admin:workModels.tabs.channels')}>
        {loading && models.length === 0 && channels.length === 0 ? <PanelFallback /> : loadFailed ? (
          <ErrorState size="panel" title={t('admin:workModels.loadFailed')} retry={() => void load()} />
        ) : tab === 'models' ? (
          models.length === 0 ? (
            <EmptyState size="panel" icon={<Cpu aria-hidden />} title={t('admin:workModels.emptyModels')}
              description={channels.length ? t('admin:workModels.emptyModelsBody') : t('admin:workModels.emptyNeedsChannel')}
              action={channels.length ? undefined : <Button size="sm" variant="secondary" onClick={() => { setTab('channels'); setChannelEditor({ row: null, draft: channelDraft(null) }) }}>{t('admin:workModels.newChannel')}</Button>} />
          ) : (
            <AdminSortableList
              items={models}
              onItemsChange={(next) => setModels(ordered(next))}
              onOrderCommit={persistOrder}
              dragHandleLabel={t('admin:common.dragHandle')}
              moveUpLabel={t('admin:common.moveUp')}
              moveDownLabel={t('admin:common.moveDown')}
              tableLabel={t('admin:workModels.tabs.models')}
              columns={[
                { id: 'model', header: t('admin:workModels.fields.model'), width: 250, render: (row) => (
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-[var(--color-bg-muted)]"><ModelIcon icon={row.icon} size={18} /></span>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium" title={row.label}>{row.label}</span>
                      <span className="truncate font-mono text-[12px] text-[var(--color-fg-subtle)]" dir="ltr" title={row.model}>{row.model}</span>
                    </span>
                  </div>
                ) },
                { id: 'api', header: t('admin:workModels.fields.api'), width: 160, render: (row) => <Badge size="xs" variant="neutral">{API_LABELS[row.api]}</Badge> },
                { id: 'context', header: t('admin:workModels.fields.context'), width: 120, render: (row) => (
                  <span className="inline-flex items-center gap-1.5 tabular-nums text-[var(--color-fg-muted)]">
                    {formatContextWindow(row.context_window)}
                    {row.reasoning && <Brain size={12} aria-label={t('admin:workModels.fields.reasoning')} className="text-[var(--color-fg-subtle)]" />}
                    {row.vision && <ImageIcon size={12} aria-label={t('admin:workModels.fields.vision')} className="text-[var(--color-fg-subtle)]" />}
                  </span>
                ) },
                { id: 'price', header: t('admin:workModels.fields.price'), width: 190, render: (row) => (
                  <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] tabular-nums text-[var(--color-fg-muted)]">
                    {isFree(row)
                      ? <span className="text-[var(--color-success)]">{t('admin:workModels.free')}</span>
                      : <span className="truncate">{usd(row.price.input)} / {usd(row.price.output)}</span>}
                    {row.price_periods.length > 0 && <Badge size="xs" variant="info" leadingIcon={<Clock size={11} aria-hidden />}>{t('admin:workModels.periodsBadge', { count: row.price_periods.length })}</Badge>}
                  </span>
                ) },
                { id: 'channels', header: t('admin:workModels.fields.channels'), width: 200, render: (row) => (
                  row.channels.length === 0
                    ? <span className="text-[12.5px] text-[var(--color-warning)]">{t('admin:workModels.noChannels')}</span>
                    : <span className="flex min-w-0 items-center gap-1.5">
                      {row.channel_affinity && row.channels.length > 1 && (
                        <span data-work-affinity-badge title={t('admin:workModels.affinity.badge', { time: affinityTime(t, row.channel_affinity_minutes) })}
                          className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
                          <Pin size={11} aria-hidden />
                          <span className="sr-only">{t('admin:workModels.affinity.badge', { time: affinityTime(t, row.channel_affinity_minutes) })}</span>
                        </span>
                      )}
                      <span className="block min-w-0 truncate text-[12.5px] text-[var(--color-fg-muted)]" title={row.channels.map((binding) => channelNames.get(binding.channel_id) ?? binding.channel_id).join(', ')}>
                        {row.channels.map((binding) => channelNames.get(binding.channel_id) ?? binding.channel_id).join(' · ')}
                      </span>
                    </span>
                ) },
                { id: 'enabled', header: t('admin:workModels.fields.enabled'), width: 80, align: 'center', render: (row) => (
                  <Switch checked={row.enabled} disabled={Boolean(toggling)} onCheckedChange={(value) => void toggleModel(row, value)} aria-label={`${t('admin:workModels.fields.enabled')}: ${row.label}`} />
                ) },
                { id: 'actions', header: t('admin:common.actions'), width: 100, align: 'right', render: (row) => (
                  <div className="flex items-center gap-1">
                    <Button size="icon-sm" variant="ghost" title={t('admin:common.edit')} aria-label={`${t('admin:common.edit')}: ${row.label}`} onClick={() => setModelEditor({ row, draft: modelDraft(row, channels) })}><Pencil size={14} aria-hidden /></Button>
                    <Button size="icon-sm" variant="ghost" title={t('admin:common.remove')} aria-label={`${t('admin:common.remove')}: ${row.label}`} onClick={() => setConfirm({ kind: 'models', id: row.id, name: row.label })}><Trash2 size={14} aria-hidden /></Button>
                  </div>
                ) },
              ]}
            />
          )
        ) : channels.length === 0 ? (
          <EmptyState size="panel" icon={<Layers aria-hidden />} title={t('admin:workModels.emptyChannels')} description={t('admin:workModels.emptyChannelsBody')} />
        ) : (
          <AdminTable
            items={channels}
            rowKey={(row) => row.id}
            label={t('admin:workModels.tabs.channels')}
            columns={[
              { id: 'name', header: t('admin:workModels.channel.name'), width: 200, render: (row) => <span className="truncate font-medium" title={row.name}>{row.name}</span> },
              { id: 'url', header: t('admin:workModels.channel.baseUrl'), width: 280, render: (row) => <span className="block truncate font-mono text-[12px] text-[var(--color-fg-muted)]" dir="ltr" title={row.base_url}>{row.base_url}</span> },
              { id: 'key', header: t('admin:workModels.channel.key'), width: 140, render: (row) => (
                <span className="inline-flex items-center gap-1.5 font-mono text-[12px] text-[var(--color-fg-muted)]" dir="ltr"><KeyRound size={12} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />{row.key_preview || '—'}</span>
              ) },
              { id: 'models', header: t('admin:workModels.channel.models'), width: 90, align: 'center', render: (row) => <span className="tabular-nums text-[var(--color-fg-muted)]">{row.models}</span> },
              { id: 'breaker', header: t('admin:workModels.channel.breaker'), width: 170, render: (row) => (
                <span className="text-[12.5px] text-[var(--color-fg-muted)]">
                  {row.auto_disable_errors > 0 && row.auto_disable_minutes > 0
                    ? t('admin:workModels.channel.breakerValue', { errors: row.auto_disable_errors, minutes: row.auto_disable_minutes })
                    : t('admin:workModels.channel.breakerOff')}
                </span>
              ) },
              { id: 'enabled', header: t('admin:workModels.fields.enabled'), width: 80, align: 'center', render: (row) => (
                <Switch checked={row.enabled} disabled={Boolean(toggling)} onCheckedChange={(value) => void toggleChannel(row, value)} aria-label={`${t('admin:workModels.fields.enabled')}: ${row.name}`} />
              ) },
              { id: 'actions', header: t('admin:common.actions'), width: 100, align: 'right', render: (row) => (
                <div className="flex items-center gap-1">
                  <Button size="icon-sm" variant="ghost" title={t('admin:common.edit')} aria-label={`${t('admin:common.edit')}: ${row.name}`} onClick={() => setChannelEditor({ row, draft: channelDraft(row) })}><Pencil size={14} aria-hidden /></Button>
                  <Button size="icon-sm" variant="ghost" title={row.models ? t('admin:workModels.channel.inUse') : t('admin:common.remove')} aria-label={`${t('admin:common.remove')}: ${row.name}`} disabled={row.models > 0}
                    onClick={() => setConfirm({ kind: 'channels', id: row.id, name: row.name })}><Trash2 size={14} aria-hidden /></Button>
                </div>
              ) },
            ]}
          />
        )}
      </section>

      <ModelEditor editor={modelEditor} setEditor={setModelEditor} channels={channels} ratio={ratio} zone={zone} saving={saving} onSave={() => void saveModel()} />
      <ChannelEditor editor={channelEditor} setEditor={setChannelEditor} saving={saving} onSave={() => void saveChannel()} />

      <Dialog open={Boolean(confirm)} onOpenChange={(open) => { if (!open && !deleting) setConfirm(null) }}>
        <DialogContent size="sm" closeDisabled={deleting}>
          <DialogHeader>
            <DialogTitle>{confirm?.kind === 'channels' ? t('admin:workModels.removeChannelTitle') : t('admin:workModels.removeModelTitle')}</DialogTitle>
            <DialogDescription>{confirm ? t(confirm.kind === 'channels' ? 'admin:workModels.removeChannelBody' : 'admin:workModels.removeModelBody', { name: confirm.name }) : ''}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={deleting} onClick={() => setConfirm(null)}>{t('common:actions.cancel')}</Button>
            <Button variant="destructive" loading={deleting} onClick={() => void remove()}>{t('common:actions.delete')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function EditorSection({ title, hint, actions, children }: { title: string; hint?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <div className="mb-2.5 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[13.5px] font-semibold text-[var(--color-fg)]">{title}</h3>
          {hint && <p className="mt-0.5 text-[12px] text-[var(--color-fg-subtle)]">{hint}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  )
}

/** Prices come back as floats (2.2 / 10 → 0.22000000000000003); show them clean. */
const priceText = (value: number) => String(Number(value.toPrecision(12)))

function PriceInputs({ price, onChange, idPrefix }: { price: WorkPrice; onChange: (price: WorkPrice) => void; idPrefix: string }) {
  const { t } = useTranslation('admin')
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {PRICE_KEYS.map((key) => (
        <Field key={key} label={t(`admin:workModels.price.${key}`)} htmlFor={`${idPrefix}-${key}`}>
          <Input id={`${idPrefix}-${key}`} type="number" min="0" step="0.0001" inputMode="decimal" dir="ltr" value={priceText(price[key])}
            leadingIcon={<span className="text-[12px] text-[var(--color-fg-subtle)]">$</span>}
            onChange={(event) => onChange({ ...price, [key]: numberValue(event.target.value) })} />
        </Field>
      ))}
    </div>
  )
}

function ModelEditor({ editor, setEditor, channels, ratio, zone, saving, onSave }: {
  editor: { row: ApiWorkModel | null; draft: ModelDraft } | null
  setEditor: (update: (current: { row: ApiWorkModel | null; draft: ModelDraft } | null) => { row: ApiWorkModel | null; draft: ModelDraft } | null) => void
  channels: ApiWorkChannel[]
  ratio: number
  zone: string
  saving: boolean
  onSave: () => void
}) {
  const { t } = useTranslation(['admin', 'common', 'work'])
  const draft = editor?.draft
  const update = (patch: Partial<ModelDraft>) => setEditor((current) => current && { ...current, draft: { ...current.draft, ...patch } })
  const updatePeriod = (id: string, patch: Partial<WorkPricePeriod>) => draft && update({ price_periods: draft.price_periods.map((period) => period.uid === id ? { ...period, ...patch } : period) })
  const updateBinding = (id: string, patch: Partial<ApiWorkModelBinding>) => draft && update({ channels: draft.channels.map((binding) => binding.uid === id ? { ...binding, ...patch } : binding) })
  const toggleLevel = (level: WorkModelThinkingLevel) => draft && update({
    thinking_levels: draft.thinking_levels.includes(level) ? draft.thinking_levels.filter((item) => item !== level) : [...draft.thinking_levels, level],
  })
  const unbound = channels.filter((channel) => !draft?.channels.some((binding) => binding.channel_id === channel.id))
  const gemini = draft?.api === 'google-generative-ai'
  const levels = draft ? modelThinkingLevels(draft) : WORK_THINKING_LEVELS
  const valid = Boolean(draft && (gemini ? validGeminiId(draft.model.trim(), 128) : /^[A-Za-z0-9._\-:/@+]{1,128}$/.test(draft.model.trim())) && draft.label.trim() && draft.context_window >= 1000 &&
    draft.price_periods.every((period) => clock.test(period.start) && clock.test(period.end) && period.start !== period.end) &&
    draft.channels.every((binding) => binding.channel_id && (!gemini || !binding.upstream_model.trim() || validGeminiId(binding.upstream_model.trim(), 200))) &&
    (!draft.channel_affinity || (Number.isInteger(draft.channel_affinity_minutes) && draft.channel_affinity_minutes >= 1 && draft.channel_affinity_minutes <= AFFINITY_MAX)))
  const credits = (value: number) => formatWorkCredits(value * ratio)

  return (
    <Dialog open={Boolean(editor)} onOpenChange={(open) => { if (!open && !saving) setEditor(() => null) }}>
      <DialogContent presentation="drawer" size="lg" closeDisabled={saving}>
        <DialogHeader>
          <DialogTitle>{editor?.row ? t('admin:workModels.editModel') : t('admin:workModels.newModel')}</DialogTitle>
          <DialogDescription>{t('admin:workModels.modelLead')}</DialogDescription>
        </DialogHeader>
        {draft && (
          <DialogBody className="flex flex-col gap-6">
            <div className="flex items-center gap-3 rounded-[12px] bg-[var(--color-bg-muted)] p-3">
              <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]"><ModelIcon icon={draft.icon} size={22} /></span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-[var(--color-fg)]">{draft.label || t('admin:workModels.fields.labelPlaceholder')}</p>
                <p className="truncate text-[12px] text-[var(--color-fg-muted)]">
                  <span className="font-mono" dir="ltr">{draft.model || 'model-id'}</span> · {API_LABELS[draft.api]} · {t('work:account.context', { size: formatContextWindow(draft.context_window) })}
                </p>
              </div>
            </div>

            <EditorSection title={t('admin:workModels.sections.basics')}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('admin:workModels.fields.model')} htmlFor="wm-model" hint={t(gemini ? 'admin:workModels.fields.geminiModelHint' : 'admin:workModels.fields.modelHint')}>
                  <Input id="wm-model" dir="ltr" value={draft.model} onChange={(event) => update({ model: event.target.value })} placeholder={gemini ? 'gemini-3.1-pro-preview' : 'gpt-5.2'} spellCheck={false} />
                </Field>
                <Field label={t('admin:workModels.fields.label')} htmlFor="wm-label">
                  <Input id="wm-label" value={draft.label} onChange={(event) => update({ label: event.target.value })} placeholder={t('admin:workModels.fields.labelPlaceholder')} />
                </Field>
                <Field label={t('admin:workModels.fields.api')} hint={t(`admin:workModels.apiHints.${draft.api}`)}>
                  <Select value={draft.api} onValueChange={(api) => update({ api: api as WorkModelAPI })}>
                    <SelectTrigger aria-label={t('admin:workModels.fields.api')}><SelectValue /></SelectTrigger>
                    <SelectContent>{WORK_MODEL_APIS.map((api) => <SelectItem key={api} value={api}>{API_LABELS[api]}</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
                <Field label={t('admin:workModels.fields.icon')} htmlFor="wm-icon">
                  <IconUploader id="wm-icon" value={draft.icon} onChange={(icon) => update({ icon })} />
                </Field>
                <Field label={t('admin:workModels.fields.description')} htmlFor="wm-description" className="sm:col-span-2">
                  <Textarea id="wm-description" rows={2} value={draft.description} onChange={(event) => update({ description: event.target.value })} placeholder={t('admin:workModels.fields.descriptionPlaceholder')} />
                </Field>
              </div>
            </EditorSection>

            <EditorSection title={t('admin:workModels.sections.capabilities')}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('admin:workModels.fields.contextWindow')} htmlFor="wm-context" hint={t('admin:workModels.fields.contextHint')}>
                  <Input id="wm-context" type="number" min="1000" step="1000" dir="ltr" value={String(draft.context_window)}
                    onChange={(event) => update({ context_window: Math.round(numberValue(event.target.value)) })}
                    trailingSlot={<span className="pr-1 text-[12px] text-[var(--color-fg-subtle)]">{formatContextWindow(draft.context_window)}</span>} />
                </Field>
                <Field label={t('admin:workModels.fields.maxOutput')} htmlFor="wm-max" hint={t('admin:workModels.fields.maxOutputHint')}>
                  <Input id="wm-max" type="number" min="0" step="1024" dir="ltr" value={String(draft.max_output_tokens)} onChange={(event) => update({ max_output_tokens: Math.round(numberValue(event.target.value)) })} />
                </Field>
                <div className="-mt-2 flex flex-wrap gap-1.5 sm:col-span-2">
                  {CONTEXT_PRESETS.map((size) => (
                    <button key={size} type="button" onClick={() => update({ context_window: size })}
                      className={cn('interactive h-7 rounded-full px-2.5 text-[12px] tabular-nums',
                        draft.context_window === size ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]')}>
                      {formatContextWindow(size)}
                    </button>
                  ))}
                </div>
                <label className="flex items-center justify-between gap-3 rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2.5">
                  <span className="inline-flex items-center gap-2 text-sm text-[var(--color-fg)]"><Brain size={14} aria-hidden className="text-[var(--color-fg-subtle)]" />{t('admin:workModels.fields.reasoning')}</span>
                  <Switch checked={draft.reasoning} onCheckedChange={(reasoning) => update({ reasoning, thinking_levels: !gemini && reasoning && draft.thinking_levels.length === 0 ? ['off', 'low', 'medium', 'high'] : draft.thinking_levels })} />
                </label>
                <label className="flex items-center justify-between gap-3 rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2.5">
                  <span className="inline-flex items-center gap-2 text-sm text-[var(--color-fg)]"><ImageIcon size={14} aria-hidden className="text-[var(--color-fg-subtle)]" />{t('admin:workModels.fields.vision')}</span>
                  <Switch checked={draft.vision} onCheckedChange={(vision) => update({ vision })} />
                </label>
                {draft.reasoning && (
                  <div className="sm:col-span-2">
                    <p className="text-sm font-medium text-[var(--color-fg)]">{t('admin:workModels.fields.thinkingLevels')}</p>
                    <p className="mt-0.5 text-[12px] text-[var(--color-fg-subtle)]">{t(gemini ? 'admin:workModels.fields.geminiThinkingHint' : 'admin:workModels.fields.thinkingLevelsHint')}</p>
                    <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={t('admin:workModels.fields.thinkingLevels')}>
                      {levels.map((level) => {
                        const on = draft.thinking_levels.includes(level)
                        return (
                          <button key={level} type="button" aria-pressed={on} onClick={() => toggleLevel(level)}
                            className={cn('interactive h-7 rounded-full px-3 text-[12.5px]',
                              on ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]')}>
                            {t(`work:session.thinkingLevels.${level}`)}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            </EditorSection>

            <EditorSection title={t('admin:workModels.sections.price')}
              hint={ratio > 0
                ? t('admin:workModels.priceHint', { input: credits(draft.price.input), output: credits(draft.price.output) })
                : t('admin:workModels.ratioOff')}>
              <PriceInputs price={draft.price} onChange={(price) => update({ price })} idPrefix="wm-price" />
            </EditorSection>

            <EditorSection title={t('admin:workModels.sections.periods')}
              hint={t('admin:workModels.periodsHint', { zone: zone || 'UTC' })}
              actions={(
                <Button size="sm" variant="secondary" leadingIcon={<Plus size={13} aria-hidden />} disabled={draft.price_periods.length >= 12}
                  onClick={() => update({ price_periods: [...draft.price_periods, { uid: nextUid(), label: '', start: '00:00', end: '08:00', ...draft.price }] })}>
                  {t('admin:workModels.addPeriod')}
                </Button>
              )}>
              {draft.price_periods.length === 0 ? (
                <p className="rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2.5 text-[12.5px] text-[var(--color-fg-muted)]">{t('admin:workModels.noPeriods')}</p>
              ) : (
                <div className="grid gap-2">
                  {draft.price_periods.map((period, index) => (
                    <div key={period.uid} className="relative grid gap-2 rounded-[12px] bg-[var(--color-bg-muted)] p-3 pr-12" data-work-period>
                      <div className="grid grid-cols-[1fr_auto_auto] items-center gap-2">
                        <Input aria-label={t('admin:workModels.period.label', { index: index + 1 })} value={period.label ?? ''} onChange={(event) => updatePeriod(period.uid, { label: event.target.value })} placeholder={t('admin:workModels.period.labelPlaceholder')} />
                        <Input type="time" aria-label={t('admin:workModels.period.start', { index: index + 1 })} value={period.start} onChange={(event) => updatePeriod(period.uid, { start: event.target.value })} wrapperClassName="w-[8.75rem]" />
                        <Input type="time" aria-label={t('admin:workModels.period.end', { index: index + 1 })} value={period.end} onChange={(event) => updatePeriod(period.uid, { end: event.target.value })} wrapperClassName="w-[8.75rem]" />
                      </div>
                      <PriceInputs price={period} onChange={(price) => updatePeriod(period.uid, price)} idPrefix={`wm-period-${period.uid}`} />
                      <Button size="icon-sm" variant="ghost" className="absolute right-2 top-3" aria-label={t('admin:workModels.removePeriod', { index: index + 1 })}
                        onClick={() => update({ price_periods: draft.price_periods.filter((item) => item.uid !== period.uid) })}><X size={14} aria-hidden /></Button>
                    </div>
                  ))}
                </div>
              )}
            </EditorSection>

            <EditorSection title={t('admin:workModels.sections.channels')} hint={t('admin:workModels.channelsHint')}
              actions={(
                <Button size="sm" variant="secondary" leadingIcon={<Plus size={13} aria-hidden />} disabled={unbound.length === 0}
                  onClick={() => update({ channels: [...draft.channels, { uid: nextUid(), channel_id: unbound[0]?.id ?? '', upstream_model: '', priority: draft.channels.length ? Math.max(...draft.channels.map((binding) => binding.priority)) + 1 : 1, weight: 100 }] })}>
                  {t('admin:workModels.addBinding')}
                </Button>
              )}>
              {channels.length === 0 ? (
                <p className="rounded-[12px] bg-[var(--color-warning-soft)] px-3 py-2.5 text-[12.5px] text-[var(--color-warning)]">{t('admin:workModels.emptyNeedsChannel')}</p>
              ) : draft.channels.length === 0 ? (
                <p className="rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2.5 text-[12.5px] text-[var(--color-fg-muted)]">{t('admin:workModels.noBindings')}</p>
              ) : (
                <div className="grid gap-2">
                  {draft.channels.map((binding, index) => {
                    const tripped = (binding.disabled_until ?? 0) * 1000 > Date.now()
                    return (
                      <div key={binding.uid} className="relative grid gap-2 rounded-[12px] bg-[var(--color-bg-muted)] p-3 pr-12 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1.2fr)_5.5rem_5.5rem]" data-work-binding>
                        <Field label={t('admin:workModels.binding.channel')}>
                          <Select value={binding.channel_id} onValueChange={(channel_id) => updateBinding(binding.uid, { channel_id })}>
                            <SelectTrigger aria-label={t('admin:workModels.binding.channelAria', { index: index + 1 })}><SelectValue placeholder={t('admin:workModels.binding.choose')} /></SelectTrigger>
                            <SelectContent>
                              {channels.filter((channel) => channel.id === binding.channel_id || !draft.channels.some((item) => item.channel_id === channel.id)).map((channel) => (
                                <SelectItem key={channel.id} value={channel.id}>{channel.name}{channel.enabled ? '' : ` (${t('admin:workModels.binding.disabled')})`}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </Field>
                        <Field label={t('admin:workModels.binding.upstream')} htmlFor={`wm-up-${binding.uid}`}>
                          <Input id={`wm-up-${binding.uid}`} dir="ltr" value={binding.upstream_model} onChange={(event) => updateBinding(binding.uid, { upstream_model: event.target.value })} placeholder={draft.model || t('admin:workModels.binding.upstreamPlaceholder')} spellCheck={false} />
                        </Field>
                        <Field label={t('admin:workModels.binding.priority')} htmlFor={`wm-pri-${binding.uid}`}>
                          <Input id={`wm-pri-${binding.uid}`} type="number" min="0" step="1" value={String(binding.priority)} onChange={(event) => updateBinding(binding.uid, { priority: Math.round(numberValue(event.target.value, 1)) })} />
                        </Field>
                        <Field label={t('admin:workModels.binding.weight')} htmlFor={`wm-w-${binding.uid}`}>
                          <Input id={`wm-w-${binding.uid}`} type="number" min="0" step="1" value={String(binding.weight)} onChange={(event) => updateBinding(binding.uid, { weight: Math.round(numberValue(event.target.value, 100)) })} />
                        </Field>
                        {(tripped || (binding.consecutive_errors ?? 0) > 0) && (
                          <p className={cn('text-[12px] sm:col-span-4', tripped ? 'text-[var(--color-danger)]' : 'text-[var(--color-warning)]')}>
                            {tripped
                              ? t('admin:workModels.binding.tripped', { time: new Date((binding.disabled_until ?? 0) * 1000).toLocaleTimeString() })
                              : t('admin:workModels.binding.errors', { count: binding.consecutive_errors ?? 0 })}
                          </p>
                        )}
                        <Button size="icon-sm" variant="ghost" className="absolute right-2 top-3" aria-label={t('admin:workModels.removeBinding', { index: index + 1 })}
                          onClick={() => update({ channels: draft.channels.filter((item) => item.uid !== binding.uid) })}><X size={14} aria-hidden /></Button>
                      </div>
                    )
                  })}
                </div>
              )}
              <ChannelAffinity draft={draft} update={update} />
            </EditorSection>

            <label className="flex items-center justify-between gap-3 rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2.5">
              <span className="text-sm text-[var(--color-fg)]">{t('admin:workModels.fields.enabled')}</span>
              <Switch checked={draft.enabled} onCheckedChange={(enabled) => update({ enabled })} />
            </label>
          </DialogBody>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={saving} onClick={() => setEditor(() => null)}>{t('common:actions.cancel')}</Button>
          <Button loading={saving} disabled={!valid} onClick={onSave}>{t('common:actions.save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Channel affinity: after a conversation moves to another channel it stays
 * there (the new channel holds its prompt cache) until it has been idle for
 * the chosen time; then priority and weight decide again.
 */
function ChannelAffinity({ draft, update }: { draft: ModelDraft; update: (patch: Partial<ModelDraft>) => void }) {
  const { t } = useTranslation('admin')
  const minutes = draft.channel_affinity_minutes
  const valid = Number.isInteger(minutes) && minutes >= 1 && minutes <= AFFINITY_MAX
  return (
    <div data-work-affinity={draft.channel_affinity ? 'on' : 'off'} className="mt-2 rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2.5">
      <label className="flex items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="inline-flex items-center gap-2 text-sm text-[var(--color-fg)]"><Pin size={14} aria-hidden className="text-[var(--color-fg-subtle)]" />{t('admin:workModels.affinity.title')}</span>
          <span className="mt-0.5 block text-[12px] leading-snug text-[var(--color-fg-subtle)]">{t('admin:workModels.affinity.hint')}</span>
        </span>
        <Switch checked={draft.channel_affinity} onCheckedChange={(channel_affinity) => update({ channel_affinity })} />
      </label>
      {draft.channel_affinity && (
        <div className="mt-3 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Input id="wm-affinity" type="number" min="1" max={String(AFFINITY_MAX)} step="1" dir="ltr" inputMode="numeric" wrapperClassName="w-[6.75rem]"
              aria-label={t('admin:workModels.affinity.duration')} invalid={!valid} value={String(minutes)}
              onChange={(event) => update({ channel_affinity_minutes: Math.round(numberValue(event.target.value)) })}
              trailingSlot={<span className="pr-1 text-[12px] text-[var(--color-fg-subtle)]">{t('admin:workModels.affinity.unit')}</span>} />
            {AFFINITY_PRESETS.map((preset) => (
              <button key={preset} type="button" aria-pressed={minutes === preset} onClick={() => update({ channel_affinity_minutes: preset })}
                className={cn('interactive h-7 rounded-full px-2.5 text-[12px] tabular-nums',
                  minutes === preset ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'bg-[var(--color-surface)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]')}>
                {affinityTime(t, preset)}
              </button>
            ))}
          </div>
          <p data-work-affinity-summary className={cn('text-[12px] leading-snug', valid ? 'text-[var(--color-fg-muted)]' : 'text-[var(--color-danger)]')}>
            {valid ? t('admin:workModels.affinity.summary', { time: affinityTime(t, minutes) }) : t('admin:workModels.affinity.invalid', { max: AFFINITY_MAX })}
          </p>
          {draft.channels.length < 2 && <p className="text-[12px] leading-snug text-[var(--color-warning)]">{t('admin:workModels.affinity.needsTwo')}</p>}
        </div>
      )}
    </div>
  )
}

function ChannelEditor({ editor, setEditor, saving, onSave }: {
  editor: { row: ApiWorkChannel | null; draft: ChannelDraft } | null
  setEditor: (update: (current: { row: ApiWorkChannel | null; draft: ChannelDraft } | null) => { row: ApiWorkChannel | null; draft: ChannelDraft } | null) => void
  saving: boolean
  onSave: () => void
}) {
  const { t } = useTranslation(['admin', 'common'])
  const draft = editor?.draft
  const update = (patch: Partial<ChannelDraft>) => setEditor((current) => current && { ...current, draft: { ...current.draft, ...patch } })
  const updateHeader = (id: string, patch: Partial<{ name: string; value: string }>) => draft && update({ headers: draft.headers.map((header) => header.uid === id ? { ...header, ...patch } : header) })
  const valid = Boolean(draft && draft.name.trim() && /^https?:\/\/[^\s]+$/i.test(draft.base_url.trim()) && (editor?.row || draft.api_key?.trim()))

  return (
    <Dialog open={Boolean(editor)} onOpenChange={(open) => { if (!open && !saving) setEditor(() => null) }}>
      <DialogContent presentation="drawer" size="lg" closeDisabled={saving}>
        <DialogHeader>
          <DialogTitle>{editor?.row ? t('admin:workModels.editChannel') : t('admin:workModels.newChannel')}</DialogTitle>
          <DialogDescription>{t('admin:workModels.channelLead')}</DialogDescription>
        </DialogHeader>
        {draft && (
          <DialogBody className="flex flex-col gap-6">
            <EditorSection title={t('admin:workModels.sections.connection')}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('admin:workModels.channel.name')} htmlFor="wc-name">
                  <Input id="wc-name" value={draft.name} onChange={(event) => update({ name: event.target.value })} placeholder={t('admin:workModels.channel.namePlaceholder')} />
                </Field>
                <Field label={t('admin:workModels.channel.key')} htmlFor="wc-key" hint={editor?.row?.has_key ? t('admin:workModels.channel.keyKeep', { key: editor.row.key_preview }) : undefined}>
                  <Input id="wc-key" type="password" autoComplete="off" dir="ltr" value={draft.api_key ?? ''} onChange={(event) => update({ api_key: event.target.value })}
                    placeholder={editor?.row?.has_key ? t('admin:workModels.channel.keyKeepPlaceholder') : 'sk-…'} leadingIcon={<KeyRound size={13} aria-hidden />} />
                </Field>
                <Field label={t('admin:workModels.channel.baseUrl')} htmlFor="wc-url" hint={t('admin:workModels.channel.baseUrlHint', { gemini: GEMINI_BASE_URL })} className="sm:col-span-2">
                  <Input id="wc-url" type="url" dir="ltr" value={draft.base_url} onChange={(event) => update({ base_url: event.target.value })} placeholder="https://api.openai.com/v1" spellCheck={false} />
                </Field>
              </div>
            </EditorSection>

            <EditorSection title={t('admin:workModels.sections.routing')} hint={t('admin:workModels.channel.routingHint')}>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label={t('admin:workModels.channel.timeout')} htmlFor="wc-timeout" hint={t('admin:workModels.channel.timeoutHint')}>
                  <Input id="wc-timeout" type="number" min="0" step="1" value={String(draft.timeout_sec)} onChange={(event) => update({ timeout_sec: Math.round(numberValue(event.target.value)) })} />
                </Field>
                <Field label={t('admin:workModels.channel.disableAfter')} htmlFor="wc-errors" hint={t('admin:workModels.channel.disableAfterHint')}>
                  <Input id="wc-errors" type="number" min="0" step="1" value={String(draft.auto_disable_errors)} onChange={(event) => update({ auto_disable_errors: Math.round(numberValue(event.target.value)) })} />
                </Field>
                <Field label={t('admin:workModels.channel.disableFor')} htmlFor="wc-minutes" hint={t('admin:workModels.channel.disableForHint')}>
                  <Input id="wc-minutes" type="number" min="0" step="1" value={String(draft.auto_disable_minutes)} onChange={(event) => update({ auto_disable_minutes: Math.round(numberValue(event.target.value)) })} />
                </Field>
              </div>
            </EditorSection>

            <EditorSection title={t('admin:workModels.channel.headers')} hint={t('admin:workModels.channel.headersHint')}
              actions={(
                <Button size="sm" variant="secondary" leadingIcon={<Plus size={13} aria-hidden />} disabled={draft.headers.length >= 16}
                  onClick={() => update({ headers: [...draft.headers, { uid: nextUid(), name: '', value: '' }] })}>
                  {t('admin:workModels.channel.addHeader')}
                </Button>
              )}>
              {draft.headers.length > 0 && (
                <div className="grid gap-2">
                  {draft.headers.map((header, index) => (
                    <div key={header.uid} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] items-center gap-2">
                      <Input aria-label={t('admin:workModels.channel.headerName', { index: index + 1 })} dir="ltr" value={header.name} onChange={(event) => updateHeader(header.uid, { name: event.target.value })} placeholder="X-Header" spellCheck={false} />
                      <Input aria-label={t('admin:workModels.channel.headerValue', { index: index + 1 })} dir="ltr" value={header.value} onChange={(event) => updateHeader(header.uid, { value: event.target.value })} placeholder="value" spellCheck={false} />
                      <Button size="icon-sm" variant="ghost" aria-label={t('admin:workModels.channel.removeHeader', { index: index + 1 })}
                        onClick={() => update({ headers: draft.headers.filter((item) => item.uid !== header.uid) })}><X size={14} aria-hidden /></Button>
                    </div>
                  ))}
                </div>
              )}
            </EditorSection>

            <label className="flex items-center justify-between gap-3 rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2.5">
              <span className="text-sm text-[var(--color-fg)]">{t('admin:workModels.fields.enabled')}</span>
              <Switch checked={draft.enabled} onCheckedChange={(enabled) => update({ enabled })} />
            </label>
          </DialogBody>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={saving} onClick={() => setEditor(() => null)}>{t('common:actions.cancel')}</Button>
          <Button loading={saving} disabled={!valid} onClick={onSave}>{t('common:actions.save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
