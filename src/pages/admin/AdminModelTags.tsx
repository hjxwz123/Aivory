/**
 * AdminModelTags — manage the set of model tags (§ model tags). Admins create,
 * rename, and delete labels here; they're assigned to models on the model-edit
 * page and drive the picker's filter chips.
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Trash2, Tag } from '@/components/icons'
import { adminApi, ApiError } from '@/api'
import type { ApiModelTag } from '@/api/types'
import { AdminDetailHeader } from '@/components/admin/admin-detail-header'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AdminSortableList } from '@/components/admin/AdminSortableList'
import { toast } from '@/hooks/use-toast'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { useModels } from '@/store/models'
import { AdminPageHeader } from '@/components/admin/admin-page-header'

export default function AdminModelTags() {
  const { t } = useTranslation(['admin', 'common'])
  // Share the picker cache instead of keeping an admin-only copy. Every CRUD
  // operation and optimistic reorder is then reflected in the chat picker as
  // soon as the admin returns to it, without requiring a full page reload.
  const tags = useModels((state) => state.tags)
  const setTags = useModels((state) => state.setTags)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [newName, setNewName] = useState('')
  const [creating, setCreating] = useState(false)
  const creatingRef = useRef(false)
  const reorderQueueRef = useRef(Promise.resolve())
  const reorderVersionRef = useRef(0)
  // Per-row guard: a rename/delete in flight blocks re-entrancy and drives the
  // row's disabled/loading feedback (mirrors `creating` for the create field).
  const [busyId, setBusyId] = useState<string | null>(null)
  const [removing, setRemoving] = useState<ApiModelTag | null>(null)

  async function load() {
    setLoading(true)
    setLoadError('')
    try {
      setTags(await adminApi.modelTags())
    } catch (e) {
      const message = e instanceof ApiError ? e.message : t('common:startup.failed')
      setLoadError(message)
      toast.error(message)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function create() {
    if (creatingRef.current) return
    const name = newName.trim()
    if (!name) return
    creatingRef.current = true
    setCreating(true)
    try {
      const sortOrder = tags.reduce((max, tag) => Math.max(max, tag.sort_order), -1) + 1
      const tag = await adminApi.createModelTag(name, sortOrder)
      setTags((ts) => [...ts, tag])
      setNewName('')
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        toast.error(t('admin:common.nameExists', { defaultValue: 'A record with this name already exists.' }))
      } else {
        toast.error(e instanceof ApiError ? e.message : t('admin:common.failed'))
      }
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }

  async function rename(id: string, name: string) {
    if (busyId) return
    const n = name.trim()
    if (!n) return
    setBusyId(id)
    try {
      const upd = await adminApi.updateModelTag(id, { name: n })
      setTags((ts) => ts.map((x) => (x.id === id ? upd : x)))
      toast.success(t('admin:common.saved'))
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        toast.error(t('admin:common.nameExists', { defaultValue: 'A record with this name already exists.' }))
      } else {
        toast.error(e instanceof ApiError ? e.message : t('admin:common.failed'))
      }
    } finally {
      setBusyId(null)
    }
  }

  async function remove(id: string) {
    if (busyId) return
    setBusyId(id)
    try {
      await adminApi.removeModelTag(id)
      setTags((ts) => ts.filter((x) => x.id !== id))
      setRemoving(null)
      toast.success(t('admin:modelTags.deleted'))
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('admin:common.failed'))
    } finally {
      setBusyId(null)
    }
  }

  // Serialize saves so an earlier slow request cannot overwrite a newer order.
  function persistOrder(next: ApiModelTag[]) {
    const version = ++reorderVersionRef.current
    const ordered = next.map((tag, sortOrder) => ({ ...tag, sort_order: sortOrder }))
    setTags(ordered)

    reorderQueueRef.current = reorderQueueRef.current.then(async () => {
      try {
        await adminApi.reorderModelTags(ordered.map((tag) => tag.id))
      } catch (e) {
        if (version !== reorderVersionRef.current) return
        try {
          const persisted = await adminApi.modelTags()
          if (version === reorderVersionRef.current) setTags(persisted)
        } catch {
          // Keep the visible order when the authoritative reload also fails.
        }
        if (version === reorderVersionRef.current) {
          toast.error(e instanceof ApiError ? e.message : t('admin:common.failed'))
        }
      }
    })
  }

  return (
    <div>
      {/* This page has no top-nav entry of its own (it's reached via "Manage
          tags" on the model editor), so the nav still reads "Models". Mirror the
          model-editor's back link so admins can return to the list. */}
      <AdminDetailHeader backTo="/admin/models" backLabel={t('admin:models.backToList')} />

      <AdminPageHeader
        title={t('admin:modelTags.title')}
        description={t('admin:modelTags.lead')}
      />

      <section className="mt-6">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            value={newName}
            disabled={creating}
            wrapperClassName="h-11 min-w-0 flex-1 sm:h-10"
            onChange={(e) => setNewName(e.target.value)}
            placeholder={t('admin:modelTags.namePlaceholder')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void create()
              }
            }}
          />
          <Button className="min-h-[var(--tap-min)] w-full sm:min-h-0 sm:w-auto" onClick={() => void create()} loading={creating} leadingIcon={<Plus size={14} aria-hidden />}>
            {t('admin:modelTags.add')}
          </Button>
        </div>

        {loadError && tags.length > 0 ? <ErrorState size="inline" description={loadError} retry={() => void load()} className="mb-4" /> : null}
        {loading && tags.length === 0 ? (
          <PanelFallback />
        ) : loadError && tags.length === 0 ? (
          <ErrorState size="panel" description={loadError} retry={() => void load()} />
        ) : tags.length === 0 ? (
          <EmptyState size="panel" icon={<Tag aria-hidden />} title={t('admin:modelTags.empty')} className="mt-6" />
        ) : (
          <AdminSortableList
            items={tags}
            onItemsChange={setTags}
            onOrderCommit={persistOrder}
            dragHandleLabel={t('admin:common.dragHandle')}
            moveUpLabel={t('admin:common.moveUp')}
            moveDownLabel={t('admin:common.moveDown')}
            tableLabel={t('admin:modelTags.title')}
            listClassName="mt-6"
            columns={[
              { id: 'name', header: t('admin:modelTags.title'), width: 340, render: (tag) => <div className="flex min-w-0 items-center gap-2.5"><Tag size={14} className="shrink-0 text-[var(--color-fg-subtle)]" aria-hidden /><Input
                  defaultValue={tag.name}
                  disabled={busyId === tag.id}
                  onBlur={(e) => {
                    if (e.target.value.trim() && e.target.value !== tag.name) void rename(tag.id, e.target.value)
                  }}
                  wrapperClassName="h-8 min-w-0 max-md:h-11"
                /></div> },
              { id: 'actions', header: t('admin:common.actions'), width: 70, align: 'right', render: (tag) => (<Button
                  variant="ghost"
                  size="icon-sm"
                  loading={busyId === tag.id}
                  disabled={busyId === tag.id}
                  onClick={() => setRemoving(tag)}
                  aria-label={`${t('common:actions.delete', { defaultValue: 'Delete' })}: ${tag.name}`}
                  leadingIcon={<Trash2 size={14} aria-hidden />}
                  className="size-8 rounded-[8px] text-[var(--color-fg-subtle)] hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)] max-md:size-[var(--tap-min)]"
                />) },
            ]}
          />
        )}
      </section>

      <Dialog open={removing !== null} onOpenChange={(open) => { if (!open && !busyId) setRemoving(null) }}>
        <DialogContent size="sm" closeDisabled={Boolean(busyId)}>
          <DialogHeader>
            <DialogTitle>{t('admin:modelTags.deleteTitle', { name: removing?.name ?? '' })}</DialogTitle>
            <DialogDescription>{t('admin:modelTags.deleteBody')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={Boolean(busyId)} onClick={() => setRemoving(null)}>{t('common:actions.cancel')}</Button>
            <Button variant="destructive" loading={Boolean(busyId)} onClick={() => { if (removing) void remove(removing.id) }}>
              {t('common:actions.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
