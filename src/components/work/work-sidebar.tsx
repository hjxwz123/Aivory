import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import '@/i18n/work-resources'
import { Folder, KeyRound, Loader2, MoreHorizontal, Pencil, Plus, Trash2 } from '@/components/icons'
import { SidebarNavItem, SidebarSectionLabel } from '@/components/sidebar/sidebar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { toast } from '@/hooks/use-toast'
import { workspaceName, type WorkSessionRow } from '@/lib/desktop-agent'
import { cn } from '@/lib/utils'
import { useWork } from '@/store/work'
import { ModeSwitch } from './mode-switch'
import { workErrorMessage } from './work-errors'

interface WorkSidebarProps {
  collapsed: boolean
  onClose?: () => void
}

/** The sidebar body in work mode: task actions and tasks grouped by folder. */
export function WorkSidebar({ collapsed, onClose }: WorkSidebarProps) {
  const { t } = useTranslation('work')
  const location = useLocation()
  const navigate = useNavigate()
  const sessions = useWork((s) => s.sessions)
  const loaded = useWork((s) => s.sessionsLoaded)
  const [failed, setFailed] = useState(false)
  const [renaming, setRenaming] = useState<WorkSessionRow | null>(null)
  const [deleting, setDeleting] = useState<WorkSessionRow | null>(null)
  const activeId = location.pathname.startsWith('/work/') ? decodeURIComponent(location.pathname.slice('/work/'.length)) : null

  useEffect(() => {
    const store = useWork.getState()
    store.init()
    store.loadSessions().then(() => setFailed(false), () => setFailed(true))
  }, [])

  const groups = useMemo(() => {
    const byCwd = new Map<string, WorkSessionRow[]>()
    for (const session of sessions) {
      const group = session.scratch ? '' : session.cwd
      byCwd.set(group, [...(byCwd.get(group) ?? []), session])
    }
    return [...byCwd.entries()]
  }, [sessions])

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-work-sidebar>
      <div className="flex shrink-0 flex-col gap-px px-2">
        <div className={cn('mb-1.5', collapsed && 'flex justify-center')}>
          <ModeSwitch mode="work" variant="sidebar" collapsed={collapsed} onNavigate={onClose} />
        </div>
        <SidebarNavItem
          icon={Plus}
          iconClassName="text-[var(--color-accent)]"
          label={t('sidebar.newTask')}
          collapsed={collapsed}
          active={location.pathname === '/work'}
          to="/work"
          onClick={onClose}
        />
        <SidebarNavItem
          icon={KeyRound}
          label={t('sidebar.models')}
          collapsed={collapsed}
          onClick={() => useWork.getState().setSettingsOpen(true)}
        />
      </div>

      {!collapsed ? (
        <div className="relative mt-2 min-h-0 flex-1 overflow-y-auto pb-2 scrollbar-thin">
          {failed ? (
            <p className="px-[18px] py-2 text-[12.5px] text-[var(--color-fg-subtle)]">{t('sidebar.failed')}</p>
          ) : !loaded ? (
            <p className="inline-flex items-center gap-2 px-[18px] py-2 text-[12.5px] text-[var(--color-fg-subtle)]">
              <Loader2 size={12} aria-hidden className="animate-spin" />
              {t('sidebar.loading')}
            </p>
          ) : groups.length === 0 ? (
            <p className="px-[18px] py-2 text-[12.5px] text-[var(--color-fg-subtle)]">{t('sidebar.empty')}</p>
          ) : (
            groups.map(([cwd, rows]) => (
              <section key={cwd} className="pt-2" aria-label={cwd ? workspaceName(cwd) : t('home.noWorkspace')}>
                <SidebarSectionLabel className="flex items-center gap-1.5">
                  <Folder size={12} aria-hidden className="shrink-0" />
                  <span className="truncate" title={cwd}>{cwd ? workspaceName(cwd) : t('home.noWorkspace')}</span>
                </SidebarSectionLabel>
                {rows.map((session) => (
                  <SessionRow
                    key={session.id}
                    session={session}
                    active={session.id === activeId}
                    onSelect={onClose}
                    onRename={() => setRenaming(session)}
                    onDelete={() => setDeleting(session)}
                  />
                ))}
              </section>
            ))
          )}
        </div>
      ) : <div className="flex-1" />}

      <RenameDialog session={renaming} onClose={() => setRenaming(null)} />
      <DeleteDialog
        session={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={(id) => { if (id === activeId) navigate('/work') }}
      />
    </div>
  )
}

function SessionRow({ session, active, onSelect, onRename, onDelete }: {
  session: WorkSessionRow
  active: boolean
  onSelect?: () => void
  onRename: () => void
  onDelete: () => void
}) {
  const { t } = useTranslation('work')
  const title = session.title || t('session.untitled')
  return (
    <div
      className={cn(
        'group/work relative mx-2 my-px rounded-[8px] interactive',
        active ? 'bg-[var(--color-sidebar-active)] shadow-[var(--shadow-xs)]' : 'hover:bg-[var(--color-sidebar-hover)]',
      )}
    >
      <Link
        to={`/work/${encodeURIComponent(session.id)}`}
        onClick={onSelect}
        aria-current={active ? 'page' : undefined}
        className="flex min-h-8 items-center gap-2 rounded-[8px] px-2.5 py-1.5 pr-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
      >
        <span
          title={title}
          className={cn(
            'min-w-0 flex-1 truncate text-[13px] leading-5',
            active ? 'font-medium text-[var(--color-fg)]' : 'text-[var(--color-fg-muted)] group-hover/work:text-[var(--color-fg)]',
          )}
        >
          {title}
        </span>
        {session.running ? (
          <span role="status" aria-label={t('sidebar.running')} className="inline-flex size-4 shrink-0 items-center justify-center text-[var(--color-fg-subtle)]">
            <Loader2 size={12} aria-hidden className="animate-spin motion-reduce:animate-none" />
          </span>
        ) : null}
      </Link>
      <div className="absolute right-1.5 top-1/2 -translate-y-1/2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={t('sidebar.actions')}
              className="inline-flex size-6 items-center justify-center rounded-[6px] text-[var(--color-fg-muted)] opacity-0 interactive hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] group-hover/work:opacity-100 data-[state=open]:opacity-100"
            >
              <MoreHorizontal size={14} aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onRename}>
              <Pencil size={14} aria-hidden />
              {t('sidebar.rename')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onDelete} className="text-[var(--color-danger)]">
              <Trash2 size={14} aria-hidden />
              {t('sidebar.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}

function RenameDialog({ session, onClose }: { session: WorkSessionRow | null; onClose: () => void }) {
  const { t } = useTranslation('work')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (session) setName(session.title) }, [session])
  const save = async () => {
    if (!session || !name.trim()) return
    setBusy(true)
    try {
      await useWork.getState().rename(session.id, name.trim())
      onClose()
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={session !== null} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent size="sm" aria-describedby={undefined}>
        <form onSubmit={(event) => { event.preventDefault(); void save() }}>
          <DialogHeader><DialogTitle>{t('sidebar.rename')}</DialogTitle></DialogHeader>
          <div className="px-5 py-3">
            <Input autoFocus value={name} maxLength={120} onChange={(event) => setName(event.target.value)} aria-label={t('sidebar.renamePrompt')} />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{t('settings.cancel')}</Button>
            <Button type="submit" loading={busy} disabled={!name.trim()}>{t('settings.save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function DeleteDialog({ session, onClose, onDeleted }: { session: WorkSessionRow | null; onClose: () => void; onDeleted: (id: string) => void }) {
  const { t } = useTranslation('work')
  const [busy, setBusy] = useState(false)
  const confirm = async () => {
    if (!session) return
    setBusy(true)
    try {
      await useWork.getState().remove(session.id)
      onDeleted(session.id)
      onClose()
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={session !== null} onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t('sidebar.deleteConfirm')}</DialogTitle>
          <DialogDescription>{t('sidebar.deleteBody')}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>{t('settings.cancel')}</Button>
          <Button variant="destructive" loading={busy} onClick={() => void confirm()}>{t('sidebar.delete')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default WorkSidebar
