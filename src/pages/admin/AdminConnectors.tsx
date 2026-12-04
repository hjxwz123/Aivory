import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Blocks, Pencil, Plus, Trash2, X } from '@/components/icons'
import { ApiError } from '@/api/client'
import {
  createAdminConnector, deleteAdminConnector, listAdminConnectors, updateAdminConnector,
  type ApiAdminConnector, type ApiConnectorField, type ApiConnectorInput,
} from '@/api/connectors'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { AdminTable } from '@/components/admin/AdminTable'
import { IconPicker } from '@/components/admin/icon-picker'
import { ConnectorTile } from '@/components/connectors/connector-tile'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/ui/label'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip } from '@/components/ui/tooltip'
import { toast } from '@/hooks/use-toast'

const CATEGORIES = ['docs', 'office', 'dev', 'life', 'custom'] as const
const TARGETS = ['header', 'url', 'query'] as const

type Draft = Required<Pick<ApiConnectorInput, 'name' | 'icon' | 'color' | 'description' | 'category' | 'url' | 'url_prefix' | 'setup_url' | 'docs_url' | 'enabled'>> & {
  fields: (ApiConnectorField & { uid: string })[]
}

let uid = 0
const nextUid = () => `field-${++uid}`

function emptyField(): Draft['fields'][number] {
  return { uid: nextUid(), key: 'token', label: '', target: 'header', name: 'Authorization', prefix: '', placeholder: '', help: '', default: '', secret: true, optional: false }
}

function draftFrom(row: ApiAdminConnector | null): Draft {
  return {
    name: row?.name ?? '', icon: row?.icon ?? 'Blocks', color: row?.color ?? '#4F6BED', description: row?.description ?? '',
    category: row?.category ?? 'custom', url: row?.url ?? '', url_prefix: row?.url_prefix ?? '', setup_url: row?.setup_url ?? '',
    docs_url: row?.docs_url ?? '', enabled: row?.enabled ?? true,
    fields: row ? row.fields.map((field) => ({ ...field, uid: nextUid() })) : [emptyField()],
  }
}

/** Admin → 连接器: the connector gallery members see, built-ins included. */
export default function AdminConnectors() {
  const { t } = useTranslation(['admin', 'common'])
  const [rows, setRows] = useState<ApiAdminConnector[]>([])
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [editor, setEditor] = useState<{ row: ApiAdminConnector | null; draft: Draft } | null>(null)
  const [saving, setSaving] = useState(false)
  const [toggling, setToggling] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<ApiAdminConnector | null>(null)
  const [deleting, setDeleting] = useState(false)

  const load = async () => {
    setLoading(true)
    try {
      setRows(await listAdminConnectors())
      setLoadFailed(false)
    } catch {
      setLoadFailed(true)
    } finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [])

  const update = (patch: Partial<Draft>) => setEditor((current) => current && { ...current, draft: { ...current.draft, ...patch } })
  const updateField = (id: string, patch: Partial<ApiConnectorField>) => setEditor((current) => current && {
    ...current, draft: { ...current.draft, fields: current.draft.fields.map((field) => field.uid === id ? { ...field, ...patch } : field) },
  })

  const save = async () => {
    if (!editor) return
    const { draft, row } = editor
    const body: ApiConnectorInput = {
      ...draft,
      fields: draft.fields.map(({ uid: _uid, ...field }) => ({
        ...field, name: field.target === 'url' ? '' : field.name, prefix: field.target === 'header' ? field.prefix : '',
      })),
    }
    setSaving(true)
    try {
      const saved = row ? await updateAdminConnector(row.id, body) : await createAdminConnector(body)
      setRows((current) => row ? current.map((item) => item.id === saved.id ? saved : item) : [...current, saved])
      setEditor(null)
      toast.success(t('admin:connectors.saved'))
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
    } finally { setSaving(false) }
  }

  const toggle = async (row: ApiAdminConnector, enabled: boolean) => {
    setToggling(row.id)
    try {
      const saved = await updateAdminConnector(row.id, { enabled })
      setRows((current) => current.map((item) => item.id === saved.id ? saved : item))
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
    } finally { setToggling('') }
  }

  const remove = async (row: ApiAdminConnector) => {
    setDeleting(true)
    try {
      await deleteAdminConnector(row.id)
      setRows((current) => current.filter((item) => item.id !== row.id))
      setConfirmDelete(null)
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
    } finally { setDeleting(false) }
  }

  const draft = editor?.draft
  const valid = Boolean(draft && draft.name.trim() && draft.description.trim() && draft.fields.length > 0 &&
    draft.fields.every((field) => field.key.trim() && field.label.trim() && (field.target === 'url' || field.name?.trim())) &&
    (draft.url.trim() || draft.fields.some((field) => field.target === 'url')))

  return (
    <div>
      <AdminPageHeader
        title={t('admin:connectors.title')}
        description={t('admin:connectors.lead')}
        actions={(
          <Button size="sm" leadingIcon={<Plus size={15} aria-hidden />} onClick={() => setEditor({ row: null, draft: draftFrom(null) })}
            disabled={loading || loadFailed} className="max-sm:min-h-[var(--tap-min)] max-sm:flex-1">
            {t('admin:connectors.new')}
          </Button>
        )}
      />

      <section className="mt-6" aria-label={t('admin:connectors.title')}>
        {loading && rows.length === 0 ? <PanelFallback /> : loadFailed && rows.length === 0 ? (
          <ErrorState size="panel" title={t('admin:connectors.loadFailed')} retry={() => void load()} />
        ) : rows.length === 0 ? (
          <EmptyState size="panel" icon={<Blocks aria-hidden />} title={t('admin:connectors.emptyTitle')} description={t('admin:connectors.lead')} />
        ) : (
          <AdminTable
            items={rows}
            rowKey={(row) => row.id}
            label={t('admin:connectors.title')}
            columns={[
              { id: 'name', header: t('admin:connectors.fields.name'), width: 240, render: (row) => (
                <div className="flex min-w-0 items-center gap-2.5">
                  <ConnectorTile name={row.name} color={row.color} icon={row.icon} size="sm" />
                  <span className="truncate font-medium" title={row.name}>{row.name}</span>
                  {row.builtin && <Badge size="xs" variant="neutral">{t('admin:connectors.builtin')}</Badge>}
                </div>
              ) },
              { id: 'description', header: t('admin:connectors.fields.description'), width: 280, render: (row) => <span className="block truncate text-[var(--color-fg-muted)]" title={row.description}>{row.description}</span> },
              { id: 'endpoint', header: t('admin:connectors.fields.endpoint'), width: 240, render: (row) => (
                <span className="block truncate font-mono text-[12px] text-[var(--color-fg-muted)]" dir="ltr" title={row.url || row.url_prefix}>
                  {row.url || (row.url_prefix ? `${row.url_prefix}…` : t('admin:connectors.memberUrl'))}
                </span>
              ) },
              { id: 'category', header: t('admin:connectors.fields.category'), width: 110, render: (row) => <span className="text-[var(--color-fg-muted)]">{t(`admin:connectors.categories.${CATEGORIES.includes(row.category as typeof CATEGORIES[number]) ? row.category : 'custom'}`)}</span> },
              { id: 'enabled', header: t('admin:connectors.fields.enabled'), width: 90, align: 'center', render: (row) => (
                <Switch checked={row.enabled} disabled={Boolean(toggling)} onCheckedChange={(value) => void toggle(row, value)} aria-label={`${t('admin:connectors.fields.enabled')}: ${row.name}`} />
              ) },
              { id: 'actions', header: t('admin:common.actions'), width: 110, align: 'right', render: (row) => (
                <div className="flex items-center gap-1">
                  <Button size="icon-sm" variant="ghost" title={t('admin:common.edit')} aria-label={`${t('admin:common.edit')}: ${row.name}`} onClick={() => setEditor({ row, draft: draftFrom(row) })}><Pencil size={14} aria-hidden /></Button>
                  <Tooltip content={row.builtin ? t('admin:connectors.builtinLocked') : t('admin:common.remove')}>
                    <span><Button size="icon-sm" variant="ghost" aria-label={`${t('admin:common.remove')}: ${row.name}`} disabled={row.builtin} onClick={() => setConfirmDelete(row)}><Trash2 size={14} aria-hidden /></Button></span>
                  </Tooltip>
                </div>
              ) },
            ]}
          />
        )}
      </section>

      <Dialog open={Boolean(editor)} onOpenChange={(open) => { if (!open && !saving) setEditor(null) }}>
        <DialogContent presentation="drawer" size="lg" closeDisabled={saving}>
          <DialogHeader>
            <DialogTitle>{editor?.row ? t('admin:connectors.editTitle') : t('admin:connectors.newTitle')}</DialogTitle>
            <DialogDescription>{t('admin:connectors.editorLead')}</DialogDescription>
          </DialogHeader>
          {draft && (
            <DialogBody>
              <div className="mb-5 flex items-center gap-3 rounded-[14px] bg-[var(--color-bg-muted)] p-3">
                <ConnectorTile name={draft.name || '?'} color={draft.color} icon={draft.icon} />
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[var(--color-fg)]">{draft.name || t('admin:connectors.fields.namePlaceholder')}</p>
                  <p className="line-clamp-1 text-[12px] text-[var(--color-fg-muted)]">{draft.description || t('admin:connectors.fields.descriptionPlaceholder')}</p>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('admin:connectors.fields.name')} htmlFor="connector-name">
                  <Input id="connector-name" value={draft.name} onChange={(event) => update({ name: event.target.value })} placeholder={t('admin:connectors.fields.namePlaceholder')} />
                </Field>
                <Field label={t('admin:connectors.fields.category')}>
                  <Select value={CATEGORIES.includes(draft.category as typeof CATEGORIES[number]) ? draft.category : 'custom'} onValueChange={(category) => update({ category })}>
                    <SelectTrigger aria-label={t('admin:connectors.fields.category')}><SelectValue /></SelectTrigger>
                    <SelectContent>{CATEGORIES.map((item) => <SelectItem key={item} value={item}>{t(`admin:connectors.categories.${item}`)}</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
                <Field label={t('admin:connectors.fields.color')} htmlFor="connector-color" hint={t('admin:connectors.fields.colorHint')}>
                  <div className="flex items-center gap-2">
                    <input type="color" aria-label={t('admin:connectors.fields.color')} value={/^#[0-9a-f]{6}$/i.test(draft.color) ? draft.color : '#4F6BED'}
                      onChange={(event) => update({ color: event.target.value })}
                      className="size-9 shrink-0 cursor-pointer rounded-[10px] bg-transparent p-0 [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-[10px] [&::-webkit-color-swatch]:border-0" />
                    <Input id="connector-color" dir="ltr" value={draft.color} onChange={(event) => update({ color: event.target.value })} placeholder="#4F6BED" wrapperClassName="min-w-0 flex-1" />
                  </div>
                </Field>
                <Field label={t('admin:connectors.fields.icon')} htmlFor="connector-icon" hint={t('admin:connectors.fields.iconHint')}>
                  <IconPicker id="connector-icon" value={draft.icon} onChange={(icon) => update({ icon })} aria-label={t('admin:connectors.fields.icon')} />
                </Field>
                <Field label={t('admin:connectors.fields.description')} htmlFor="connector-description" className="sm:col-span-2">
                  <Textarea id="connector-description" rows={2} value={draft.description} onChange={(event) => update({ description: event.target.value })} placeholder={t('admin:connectors.fields.descriptionPlaceholder')} />
                </Field>
                <Field label={t('admin:connectors.fields.url')} htmlFor="connector-url" hint={t('admin:connectors.fields.urlHint')} className="sm:col-span-2">
                  <Input id="connector-url" type="url" dir="ltr" value={draft.url} onChange={(event) => update({ url: event.target.value })} placeholder="https://example.com/mcp" />
                </Field>
                <Field label={t('admin:connectors.fields.urlPrefix')} htmlFor="connector-prefix" hint={t('admin:connectors.fields.urlPrefixHint')} className="sm:col-span-2">
                  <Input id="connector-prefix" type="url" dir="ltr" value={draft.url_prefix} onChange={(event) => update({ url_prefix: event.target.value })} placeholder="https://mcp.example.com/" />
                </Field>
                <Field label={t('admin:connectors.fields.setupUrl')} htmlFor="connector-setup" hint={t('admin:connectors.fields.setupUrlHint')}>
                  <Input id="connector-setup" type="url" dir="ltr" value={draft.setup_url} onChange={(event) => update({ setup_url: event.target.value })} placeholder="https://" />
                </Field>
                <Field label={t('admin:connectors.fields.docsUrl')} htmlFor="connector-docs">
                  <Input id="connector-docs" type="url" dir="ltr" value={draft.docs_url} onChange={(event) => update({ docs_url: event.target.value })} placeholder="https://" />
                </Field>

                <fieldset className="min-w-0 sm:col-span-2">
                  <legend className="sr-only">{t('admin:connectors.fields.credentials')}</legend>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium leading-tight text-[var(--color-fg)]" aria-hidden>{t('admin:connectors.fields.credentials')}</p>
                      <p className="mt-1 text-xs text-[var(--color-fg-subtle)]">{t('admin:connectors.fields.credentialsHint')}</p>
                    </div>
                    <Button size="sm" variant="secondary" leadingIcon={<Plus size={13} aria-hidden />} disabled={draft.fields.length >= 8}
                      onClick={() => update({ fields: [...draft.fields, { ...emptyField(), key: `field${draft.fields.length + 1}` }] })}>
                      {t('admin:connectors.addField')}
                    </Button>
                  </div>
                  <div className="mt-3 grid gap-2">
                    {draft.fields.map((field, index) => (
                      <div key={field.uid} className="quiet-field-group relative grid gap-2 rounded-[12px] bg-[var(--color-bg-muted)] p-3 pr-12 sm:grid-cols-2">
                        <Input aria-label={t('admin:connectors.field.label', { index: index + 1 })} value={field.label} onChange={(event) => updateField(field.uid, { label: event.target.value })} placeholder={t('admin:connectors.field.labelPlaceholder')} />
                        <Input aria-label={t('admin:connectors.field.key', { index: index + 1 })} dir="ltr" value={field.key} onChange={(event) => updateField(field.uid, { key: event.target.value })} placeholder="token" spellCheck={false} />
                        <Select value={field.target} onValueChange={(target) => updateField(field.uid, { target: target as ApiConnectorField['target'] })}>
                          <SelectTrigger aria-label={t('admin:connectors.field.target', { index: index + 1 })}><SelectValue /></SelectTrigger>
                          <SelectContent>{TARGETS.map((target) => <SelectItem key={target} value={target}>{t(`admin:connectors.targets.${target}`)}</SelectItem>)}</SelectContent>
                        </Select>
                        {field.target !== 'url' ? (
                          <Input aria-label={t('admin:connectors.field.name', { index: index + 1 })} dir="ltr" value={field.name ?? ''} onChange={(event) => updateField(field.uid, { name: event.target.value })}
                            placeholder={field.target === 'header' ? 'Authorization' : 'key'} spellCheck={false} />
                        ) : <span className="hidden sm:block" />}
                        {field.target === 'header' && (
                          <Input aria-label={t('admin:connectors.field.prefix', { index: index + 1 })} dir="ltr" value={field.prefix ?? ''} onChange={(event) => updateField(field.uid, { prefix: event.target.value })} placeholder={t('admin:connectors.field.prefixPlaceholder')} spellCheck={false} />
                        )}
                        <Input aria-label={t('admin:connectors.field.placeholder', { index: index + 1 })} value={field.placeholder ?? ''} onChange={(event) => updateField(field.uid, { placeholder: event.target.value })} placeholder={t('admin:connectors.field.placeholderPlaceholder')} />
                        <Input aria-label={t('admin:connectors.field.help', { index: index + 1 })} value={field.help ?? ''} onChange={(event) => updateField(field.uid, { help: event.target.value })} placeholder={t('admin:connectors.field.helpPlaceholder')} wrapperClassName="sm:col-span-2" />
                        {!field.secret && (
                          <Input aria-label={t('admin:connectors.field.default', { index: index + 1 })} value={field.default ?? ''} onChange={(event) => updateField(field.uid, { default: event.target.value })} placeholder={t('admin:connectors.field.defaultPlaceholder')} wrapperClassName="sm:col-span-2" />
                        )}
                        <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
                          <label className="inline-flex items-center gap-2 text-[12.5px] text-[var(--color-fg-muted)]">
                            <Switch checked={field.secret} onCheckedChange={(secret) => updateField(field.uid, { secret })} />{t('admin:connectors.field.secret')}
                          </label>
                          <label className="inline-flex items-center gap-2 text-[12.5px] text-[var(--color-fg-muted)]">
                            <Switch checked={Boolean(field.optional)} onCheckedChange={(optional) => updateField(field.uid, { optional })} />{t('admin:connectors.field.optional')}
                          </label>
                        </div>
                        <Button size="icon-sm" variant="ghost" className="absolute right-2 top-2" aria-label={t('admin:connectors.removeField', { index: index + 1 })}
                          disabled={draft.fields.length <= 1} onClick={() => update({ fields: draft.fields.filter((item) => item.uid !== field.uid) })}>
                          <X size={14} aria-hidden />
                        </Button>
                      </div>
                    ))}
                  </div>
                </fieldset>
                <label className="flex items-center justify-between gap-3 rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2.5 sm:col-span-2">
                  <span className="text-sm text-[var(--color-fg)]">{t('admin:connectors.fields.enabled')}</span>
                  <Switch checked={draft.enabled} onCheckedChange={(enabled) => update({ enabled })} />
                </label>
              </div>
            </DialogBody>
          )}
          <DialogFooter>
            <Button variant="ghost" disabled={saving} onClick={() => setEditor(null)}>{t('common:actions.cancel')}</Button>
            <Button loading={saving} disabled={!valid} onClick={() => void save()}>{t('common:actions.save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(confirmDelete)} onOpenChange={(open) => { if (!open && !deleting) setConfirmDelete(null) }}>
        <DialogContent size="sm" closeDisabled={deleting}>
          <DialogHeader>
            <DialogTitle>{t('admin:connectors.removeTitle')}</DialogTitle>
            <DialogDescription>{confirmDelete ? t('admin:connectors.removeBody', { name: confirmDelete.name }) : ''}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={deleting} onClick={() => setConfirmDelete(null)}>{t('common:actions.cancel')}</Button>
            <Button variant="destructive" loading={deleting} onClick={() => confirmDelete && void remove(confirmDelete)}>{t('common:actions.delete')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
