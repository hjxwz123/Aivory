import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FileText, Pencil, Plus, Trash2 } from '@/components/icons'
import { adminApi, ApiError } from '@/api'
import type { ApiPrompt } from '@/api/types'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { PanelFallback } from '@/components/ui/panel-fallback'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/hooks/use-toast'
import { AdminSortableList } from '@/components/admin/AdminSortableList'
import { AdminPageHeader } from '@/components/admin/admin-page-header'

type PromptDraft = Pick<ApiPrompt, 'name' | 'description' | 'content' | 'enabled' | 'sort_order'>

const emptyDraft: PromptDraft = {
  name: '',
  description: '',
  content: '',
  enabled: true,
  sort_order: 0,
}

export default function AdminPrompts() {
  const { t } = useTranslation(['admin', 'common'])
  const [rows, setRows] = useState<ApiPrompt[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [editor, setEditor] = useState<{ open: boolean; row?: ApiPrompt; draft: PromptDraft }>({
    open: false,
    draft: emptyDraft,
  })
  const [toDelete, setToDelete] = useState<ApiPrompt | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const savingRef = useRef(false)
  const deletingRef = useRef(false)

  async function load() {
    setLoading(true)
    setLoadError('')
    try {
      setRows(await adminApi.prompts())
    } catch (error) {
      const message = error instanceof ApiError ? error.message : t('common:startup.failed')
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

  function openNew() {
    setEditor({ open: true, draft: { ...emptyDraft, sort_order: rows.length } })
  }

  function openEdit(row: ApiPrompt) {
    setEditor({
      open: true,
      row,
      draft: {
        name: row.name,
        description: row.description,
        content: row.content,
        enabled: row.enabled,
        sort_order: row.sort_order,
      },
    })
  }

  async function submit() {
    if (savingRef.current) return
    const draft = {
      ...editor.draft,
      name: editor.draft.name.trim(),
      description: editor.draft.description.trim(),
      content: editor.draft.content.trim(),
    }
    if (!draft.name || !draft.description || !draft.content) {
      toast.error(t('admin:prompts.errors.missingFields'))
      return
    }
    savingRef.current = true
    setSaving(true)
    try {
      if (editor.row) {
        await adminApi.updatePrompt(editor.row.id, draft)
        toast.success(t('admin:prompts.updated'))
      } else {
        await adminApi.createPrompt(draft)
        toast.success(t('admin:prompts.created'))
      }
      setEditor((current) => ({ ...current, open: false }))
      await load()
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        toast.error(t('admin:prompts.errors.nameExists'))
      } else {
        toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  async function remove() {
    if (!toDelete || deletingRef.current) return
    deletingRef.current = true
    setDeleting(true)
    try {
      await adminApi.removePrompt(toDelete.id)
      toast.success(t('admin:prompts.removed'))
      setToDelete(null)
      await load()
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
    } finally {
      deletingRef.current = false
      setDeleting(false)
    }
  }

  function setOrderedRows(next: ApiPrompt[]) {
    setRows(next.map((row, sortOrder) => ({ ...row, sort_order: sortOrder })))
  }

  function persistOrder(next: ApiPrompt[], previous: ApiPrompt[]) {
    void adminApi.reorderPrompts(next.map((row) => row.id)).catch((error) => {
      setRows(previous)
      toast.error(error instanceof ApiError ? error.message : t('admin:common.reorderFailed'))
    })
  }

  return (
    <div>
      <AdminPageHeader
        title={t('admin:prompts.title')}
        description={t('admin:prompts.lead')}
        actions={(
          <Button
            size="sm"
            leadingIcon={<Plus size={15} aria-hidden />}
            onClick={openNew}
            className="max-sm:min-h-[var(--tap-min)] max-sm:flex-1"
          >
            {t('admin:prompts.new')}
          </Button>
        )}
      />

      <section className="mt-6">
        {loadError && rows.length > 0 ? <ErrorState size="inline" description={loadError} retry={() => void load()} className="mb-4" /> : null}
        {loading && rows.length === 0 ? (
          <PanelFallback />
        ) : loadError && rows.length === 0 ? (
          <ErrorState size="panel" description={loadError} retry={() => void load()} />
        ) : rows.length === 0 ? (
          <EmptyState size="panel" icon={<FileText aria-hidden />} title={t('admin:prompts.empty')} />
        ) : (
          <AdminSortableList
            items={rows}
            onItemsChange={setOrderedRows}
            onOrderCommit={persistOrder}
            dragHandleLabel={t('admin:common.dragHandle')}
            moveUpLabel={t('admin:common.moveUp')}
            moveDownLabel={t('admin:common.moveDown')}
            tableLabel={t('admin:prompts.title')}
            columns={[
              { id: 'name', header: t('admin:prompts.fields.name'), width: 240, render: (row) => <div className="flex min-w-0 items-center gap-2.5"><span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]">
                  <FileText size={15} aria-hidden />
                </span><span className="truncate font-medium" title={row.name}>{row.name}</span></div> },
              { id: 'description', header: t('admin:prompts.fields.description'), width: 380, render: (row) => <span className="block truncate text-[var(--color-fg-muted)]" title={row.description}>{row.description || '—'}</span> },
              { id: 'status', header: t('admin:common.status'), width: 90, render: (row) => <Badge size="xs" variant={row.enabled ? 'success' : 'neutral'}>{t(row.enabled ? 'admin:prompts.fields.enabled' : 'admin:prompts.disabledTag')}</Badge> },
              { id: 'actions', header: t('admin:common.actions'), width: 100, align: 'right', render: (row) => <div className="flex items-center gap-1"><Button
                  variant="ghost"
                  size="icon"
                  aria-label={`${t('admin:common.edit')}: ${row.name}`}
                  onClick={() => openEdit(row)}
                  className="max-sm:size-[var(--tap-min)]"
                >
                  <Pencil size={14} aria-hidden />
                </Button><Button
                  variant="ghost"
                  size="icon"
                  aria-label={`${t('admin:common.remove')}: ${row.name}`}
                  onClick={() => setToDelete(row)}
                  className="max-sm:size-[var(--tap-min)]"
                >
                  <Trash2 size={14} aria-hidden />
                </Button></div> },
            ]}
          />
        )}
      </section>

      <Dialog
        open={editor.open}
        onOpenChange={(open) => {
          if (!savingRef.current) setEditor((current) => ({ ...current, open }))
        }}
      >
        <DialogContent presentation="drawer" size="md">
          <DialogHeader>
            <DialogTitle>
              {editor.row ? t('admin:prompts.editorTitle') : t('admin:prompts.newTitle')}
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div className="grid gap-4">
              <Field label={t('admin:prompts.fields.name')} htmlFor="admin-prompt-name">
                <Input
                  id="admin-prompt-name"
                  autoFocus
                  value={editor.draft.name}
                  onChange={(event) =>
                    setEditor((current) => ({
                      ...current,
                      draft: { ...current.draft, name: event.target.value },
                    }))
                  }
                />
              </Field>
              <Field label={t('admin:prompts.fields.description')} htmlFor="admin-prompt-description">
                <Input
                  id="admin-prompt-description"
                  value={editor.draft.description}
                  onChange={(event) =>
                    setEditor((current) => ({
                      ...current,
                      draft: { ...current.draft, description: event.target.value },
                    }))
                  }
                />
              </Field>
              <Field label={t('admin:prompts.fields.content')} htmlFor="admin-prompt-content">
                <Textarea
                  id="admin-prompt-content"
                  rows={12}
                  value={editor.draft.content}
                  onChange={(event) =>
                    setEditor((current) => ({
                      ...current,
                      draft: { ...current.draft, content: event.target.value },
                    }))
                  }
                />
              </Field>
              <label
                htmlFor="admin-prompt-enabled"
                className="flex items-center justify-between rounded-[8px] bg-[var(--color-bg-muted)] px-3 py-2.5"
              >
                <span className="text-sm text-[var(--color-fg)]">{t('admin:prompts.fields.enabled')}</span>
                <Switch
                  id="admin-prompt-enabled"
                  checked={editor.draft.enabled}
                  onCheckedChange={(enabled) =>
                    setEditor((current) => ({ ...current, draft: { ...current.draft, enabled } }))
                  }
                />
              </label>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" disabled={saving} onClick={() => setEditor((current) => ({ ...current, open: false }))}>
              {t('common:actions.cancel')}
            </Button>
            <Button loading={saving} onClick={() => void submit()}>
              {t('common:actions.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(toDelete)}
        onOpenChange={(open) => {
          if (!open && !deletingRef.current) setToDelete(null)
        }}
      >
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t('admin:prompts.removeTitle')}</DialogTitle>
            <DialogDescription>
              {toDelete ? t('admin:prompts.removeBody', { name: toDelete.name }) : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={deleting} onClick={() => setToDelete(null)}>
              {t('common:actions.cancel')}
            </Button>
            <Button variant="destructive" loading={deleting} onClick={() => void remove()}>
              {t('common:actions.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
