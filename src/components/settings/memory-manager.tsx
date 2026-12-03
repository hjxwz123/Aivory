/**
 * MemoryManager — list / add / edit / delete the user's long-term memories.
 * Compact embed used inside the Personalization settings page (replaces the
 * standalone /memory route). Reuses the `memory` i18n namespace.
 *
 * Current memories (the ones replies use) come first; memories that conflict
 * with each other are flagged so the user can keep the right one. Replaced or
 * outdated memories are folded into a history section.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Trash2, Pencil, ChevronRight, RotateCcw } from '@/components/icons'
import { ApiError, memoriesApi } from '@/api'
import type { ApiMemory } from '@/api/types'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/hooks/use-toast'
import { useAuth } from '@/store/auth'
import { createKeyedResourceCache, resolveOwnedResourceView } from '@/lib/keyed-resource-cache'

const STATUSES: ApiMemory['status'][] = ['ACTIVE', 'STALE', 'UNKNOWN_CURRENT', 'HISTORICAL_ONLY', 'QUERY_DEPENDENT']
const HISTORY_STATUSES = new Set<ApiMemory['status']>(['STALE', 'HISTORICAL_ONLY'])
const EMPTY_MEMORIES: ApiMemory[] = []
const memoriesCache = createKeyedResourceCache<ApiMemory[]>()
useAuth.subscribe((state, previous) => {
  if (state.user?.id !== previous.user?.id) memoriesCache.clear()
})

function badgeVariant(s: ApiMemory['status']) {
  switch (s) {
    case 'UNKNOWN_CURRENT':
      return 'accent' as const
    default:
      return 'neutral' as const
  }
}

export function MemoryManager() {
  const { t } = useTranslation(['memory', 'common'])
  const userId = useAuth((s) => s.user?.id ?? '')
  const cached = userId ? memoriesCache.peek(userId) : undefined
  const [resourceUserId, setResourceUserId] = useState(userId)
  const [rows, setRows] = useState<ApiMemory[]>(() => cached ?? [])
  const [loading, setLoading] = useState(cached === undefined)
  const [editor, setEditor] = useState<{ open: boolean; row?: ApiMemory; draft: Partial<ApiMemory> }>({
    open: false,
    draft: { status: 'ACTIVE' },
  })
  const [confirmDelete, setConfirmDelete] = useState<ApiMemory | null>(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [deleting, setDeleting] = useState(false)
  const deletingRef = useRef(false)
  const [statusBusyId, setStatusBusyId] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const requestVersionRef = useRef(0)

  const visible = resolveOwnedResourceView({
    resourceUserId,
    userId,
    value: rows,
    cached,
    empty: EMPTY_MEMORIES,
    loading,
  })
  const visibleRows = visible.value
  const visibleLoading = visible.loading

  const load = useCallback(async (background = false) => {
    if (!userId) return
    const requestVersion = ++requestVersionRef.current
    if (!background) setLoading(true)
    try {
      const next = await memoriesCache.load(userId, () => memoriesApi.list(), true)
      if (
        requestVersionRef.current !== requestVersion ||
        useAuth.getState().user?.id !== userId
      ) return
      setResourceUserId(userId)
      setRows(next)
    } catch (e) {
      if (
        !background &&
        requestVersionRef.current === requestVersion &&
        useAuth.getState().user?.id === userId
      ) toast.error(e instanceof ApiError ? e.message : t('common:common.error'))
    } finally {
      if (
        requestVersionRef.current === requestVersion &&
        useAuth.getState().user?.id === userId
      ) setLoading(false)
    }
  }, [t, userId])

  useEffect(() => {
    const nextCached = userId ? memoriesCache.peek(userId) : undefined
    requestVersionRef.current += 1
    setResourceUserId(userId)
    setRows(nextCached ?? [])
    setLoading(Boolean(userId && nextCached === undefined))
    if (userId) void load(nextCached !== undefined)
    return () => {
      requestVersionRef.current += 1
    }
  }, [load, userId])

  function openNew() {
    setEditor({ open: true, draft: { status: 'ACTIVE', memory_text: '', slot: '', value: '' } })
  }
  function openEdit(row: ApiMemory) {
    setEditor({ open: true, row, draft: { ...row } })
  }

  async function submit() {
    const d = editor.draft
    if (!d.memory_text?.trim()) {
      toast.error(t('memory:fields.text'))
      return
    }
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    try {
      if (editor.row) {
        await memoriesApi.update(editor.row.id, {
          memory_text: d.memory_text,
          slot: d.slot ?? '',
          value: d.value ?? '',
          status: d.status,
        })
        toast.success(t('memory:updated'))
      } else {
        const saved = await memoriesApi.create({ memory_text: d.memory_text, slot: d.slot, value: d.value })
        toast.success(saved.already_saved ? t('memory:alreadySaved') : t('memory:created'))
      }
      setEditor({ ...editor, open: false })
      await load()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('common:common.error'))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  // Keeping one side of a conflict (or restoring a past memory) makes it
  // current; the server moves the conflicting memory to history.
  async function setStatus(row: ApiMemory, status: ApiMemory['status'], message: string) {
    if (statusBusyId) return
    setStatusBusyId(row.id)
    try {
      await memoriesApi.update(row.id, { status })
      toast.success(message)
      await load()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('common:common.error'))
    } finally {
      setStatusBusyId(null)
    }
  }

  async function remove(row: ApiMemory) {
    if (deletingRef.current) return
    deletingRef.current = true
    setDeleting(true)
    try {
      await memoriesApi.remove(row.id)
      toast.success(t('memory:deleted'))
      setConfirmDelete(null)
      await load()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('common:common.error'))
    } finally {
      deletingRef.current = false
      setDeleting(false)
    }
  }

  const currentRows = visibleRows.filter((m) => !HISTORY_STATUSES.has(m.status))
  const historyRows = visibleRows.filter((m) => HISTORY_STATUSES.has(m.status))

  function renderRow(m: ApiMemory, past: boolean) {
    const conflicted = m.status === 'UNKNOWN_CURRENT'
    return (
      <li key={m.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 items-start py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={past ? 'text-sm text-[var(--color-fg-muted)]' : 'text-sm text-[var(--color-fg)]'}>
              {m.memory_text}
            </span>
            {m.status !== 'ACTIVE' && !past ? (
              <Badge size="xs" variant={badgeVariant(m.status)}>
                {t(`memory:status.${m.status}`)}
              </Badge>
            ) : null}
          </div>
          {m.slot ? (
            <div className="mt-0.5 text-[12px] text-[var(--color-fg-subtle)] font-mono break-all">
              {m.slot}
              {m.value ? ` = ${m.value}` : ''}
            </div>
          ) : null}
          {conflicted ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <span className="text-[12px] text-[var(--color-fg-subtle)]">{t('memory:conflict')}</span>
              <Button
                variant="secondary"
                size="xs"
                loading={statusBusyId === m.id}
                disabled={Boolean(statusBusyId) && statusBusyId !== m.id}
                onClick={() => void setStatus(m, 'ACTIVE', t('memory:kept'))}
              >
                {t('memory:actions.keep')}
              </Button>
            </div>
          ) : null}
        </div>
        <div className="flex items-center">
          {past ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('memory:actions.markActive')}
              title={t('memory:actions.markActive')}
              loading={statusBusyId === m.id}
              disabled={Boolean(statusBusyId) && statusBusyId !== m.id}
              onClick={() => void setStatus(m, 'ACTIVE', t('memory:restored'))}
            >
              <RotateCcw size={13} aria-hidden />
            </Button>
          ) : (
            <Button variant="ghost" size="icon-sm" aria-label={t('memory:actions.edit')} onClick={() => openEdit(m)}>
              <Pencil size={13} aria-hidden />
            </Button>
          )}
          <Button variant="ghost" size="icon-sm" aria-label={t('memory:actions.delete')} onClick={() => setConfirmDelete(m)}>
            <Trash2 size={13} aria-hidden />
          </Button>
        </div>
      </li>
    )
  }

  return (
    <div>
      <div className="flex items-center justify-end mb-3">
        <Button size="sm" leadingIcon={<Plus size={14} aria-hidden />} onClick={openNew}>
          {t('memory:new')}
        </Button>
      </div>

      {visibleLoading ? (
        <div className="text-sm text-[var(--color-fg-subtle)]">{t('common:common.loading')}</div>
      ) : visibleRows.length === 0 ? (
        <EmptyState title={t('memory:empty')} description={t('memory:emptyBody')} />
      ) : (
        <>
          {currentRows.length > 0 ? (
            <ul className="flex flex-col">{currentRows.map((m) => renderRow(m, false))}</ul>
          ) : (
            <div className="py-3 text-sm text-[var(--color-fg-subtle)]">{t('memory:empty')}</div>
          )}
          {historyRows.length > 0 ? (
            <div className="mt-2 border-t border-[var(--color-border)] pt-2">
              <button
                type="button"
                className="flex items-center gap-1.5 rounded-[6px] py-1.5 text-[13px] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                aria-expanded={historyOpen}
                onClick={() => setHistoryOpen((open) => !open)}
              >
                <ChevronRight size={14} aria-hidden className={historyOpen ? 'rotate-90 transition-transform' : 'transition-transform'} />
                {t('memory:history', { count: historyRows.length })}
              </button>
              {historyOpen ? (
                <>
                  <p className="mt-1 text-[12px] text-[var(--color-fg-subtle)]">{t('memory:historyHint')}</p>
                  <ul className="flex flex-col">{historyRows.map((m) => renderRow(m, true))}</ul>
                </>
              ) : null}
            </div>
          ) : null}
        </>
      )}

      <Dialog open={editor.open} onOpenChange={(o) => setEditor({ ...editor, open: o })}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>{editor.row ? t('memory:actions.edit') : t('memory:addDialogTitle')}</DialogTitle>
            <DialogDescription>{t('memory:addDialogBody')}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="grid gap-4">
              <Field label={t('memory:fields.text')} htmlFor="mm-txt">
                <Textarea
                  id="mm-txt"
                  rows={3}
                  value={editor.draft.memory_text ?? ''}
                  onChange={(e) => setEditor({ ...editor, draft: { ...editor.draft, memory_text: e.target.value } })}
                />
              </Field>
              <div className="grid grid-cols-2 gap-4">
                <Field label={t('memory:fields.slot')} htmlFor="mm-slot">
                  <Input
                    id="mm-slot"
                    value={editor.draft.slot ?? ''}
                    onChange={(e) => setEditor({ ...editor, draft: { ...editor.draft, slot: e.target.value } })}
                    placeholder="current_city"
                  />
                </Field>
                <Field label={t('memory:fields.value')} htmlFor="mm-val">
                  <Input
                    id="mm-val"
                    value={editor.draft.value ?? ''}
                    onChange={(e) => setEditor({ ...editor, draft: { ...editor.draft, value: e.target.value } })}
                  />
                </Field>
              </div>
              {editor.row ? (
                <Field label={t('memory:fields.status')} htmlFor="mm-status">
                  <Select
                    value={editor.draft.status ?? 'ACTIVE'}
                    onValueChange={(v) => setEditor({ ...editor, draft: { ...editor.draft, status: v as ApiMemory['status'] } })}
                  >
                    <SelectTrigger id="mm-status">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {STATUSES.map((s) => (
                        <SelectItem key={s} value={s}>{t(`memory:status.${s}`)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              ) : null}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" disabled={saving} onClick={() => setEditor({ ...editor, open: false })}>
              {t('common:actions.cancel')}
            </Button>
            <Button loading={saving} onClick={() => void submit()}>{t('common:actions.save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(confirmDelete)} onOpenChange={(o) => !o && setConfirmDelete(null)}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t('memory:deleteConfirm')}</DialogTitle>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={deleting} onClick={() => setConfirmDelete(null)}>
              {t('common:actions.cancel')}
            </Button>
            <Button variant="destructive" loading={deleting} onClick={() => confirmDelete && void remove(confirmDelete)}>
              {t('memory:actions.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
