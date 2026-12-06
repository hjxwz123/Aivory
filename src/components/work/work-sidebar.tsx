import { useEffect, useId, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import '@/i18n/work-resources'
import './work.css'
import { Blocks, ChevronRight, Copy, ExternalLink, Folder, FolderOpen, Loader2, MoreHorizontal, Pencil, Plus, Search, Send, Trash2, X } from '@/components/icons'
import { SidebarNavItem } from '@/components/sidebar/sidebar'
import { SidebarDisclosure } from '@/components/sidebar/sidebar-disclosure'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Tooltip } from '@/components/ui/tooltip'
import { toast } from '@/hooks/use-toast'
import { workspaceName, type WorkSessionRow } from '@/lib/desktop-agent'
import { cn } from '@/lib/utils'
import { useWork } from '@/store/work'
import { ModeSwitch } from './mode-switch'
import { workErrorMessage } from './work-errors'
import { compactTime } from './work-format'
import { HandoffDialog } from './work-handoff-dialog'
import { workSidebarItems } from './work-sidebar-items'
import { clockDuration, useNow } from './work-time'

const COLLAPSED_KEY = 'aivory.work.sidebar.collapsed'

function readCollapsed(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as unknown
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  } catch { return [] }
}

interface WorkSidebarProps {
  collapsed: boolean
  onClose?: () => void
  search?: { value: string; onChange: (query: string) => void }
}

/** The sidebar body in work mode: task actions and tasks grouped by folder. */
export function WorkSidebar({ collapsed, onClose, search }: WorkSidebarProps) {
  const { t } = useTranslation('work')
  const location = useLocation()
  const navigate = useNavigate()
  const sidebarId = useId()
  const sessions = useWork((s) => s.sessions)
  const loaded = useWork((s) => s.sessionsLoaded)
  const [failed, setFailed] = useState(false)
  const [renaming, setRenaming] = useState<WorkSessionRow | null>(null)
  const [deleting, setDeleting] = useState<WorkSessionRow | null>(null)
  const [handingOff, setHandingOff] = useState<WorkSessionRow | null>(null)
  const query = search?.value ?? ''
  const [closedGroups, setClosedGroups] = useState<string[]>(readCollapsed)
  const toolsActive = location.pathname.replace(/\/+$/, '') === '/work/tools'
  const activeId = !toolsActive && location.pathname.startsWith('/work/') ? decodeURIComponent(location.pathname.slice('/work/'.length)) : null

  useEffect(() => {
    const store = useWork.getState()
    store.init()
    store.loadSessions().then(() => setFailed(false), () => setFailed(true))
  }, [])

  const items = useMemo(() => {
    const term = query.trim().toLowerCase()
    const sorted = sessions
      .filter((session) => !term || (session.title || '').toLowerCase().includes(term) || session.cwd.toLowerCase().includes(term))
      .sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified))
    return workSidebarItems(sorted, (session) => session.scratch ? '' : session.cwd)
  }, [sessions, query])

  const toggleGroup = (cwd: string) => {
    setClosedGroups((previous) => {
      const next = previous.includes(cwd) ? previous.filter((item) => item !== cwd) : [...previous, cwd]
      try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next.slice(-100))) } catch { /* Preferences are optional. */ }
      return next
    })
  }
  const newTaskIn = (cwd: string) => {
    navigate('/work', { state: { cwd } })
    onClose?.()
  }
  const copyTask = async (session: WorkSessionRow) => {
    try {
      const { sessionId } = await useWork.getState().forkSession(session.id, { name: t('sidebar.copyName', { name: session.title || t('session.untitled') }).slice(0, 120) })
      navigate(`/work/${encodeURIComponent(sessionId)}`)
      onClose?.()
      toast.success(t('sidebar.copied'))
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    }
  }
  const renderSession = (session: WorkSessionRow, cwd = '') => (
    <SessionRow
      key={`session:${session.id}`}
      session={session}
      inFolder={Boolean(cwd)}
      active={session.id === activeId}
      onSelect={onClose}
      onRename={() => setRenaming(session)}
      onDelete={() => setDeleting(session)}
      onCopy={() => void copyTask(session)}
      onHandoff={() => setHandingOff(session)}
      onNewHere={cwd ? () => newTaskIn(cwd) : undefined}
      onReveal={cwd ? () => {
        useWork.getState().revealWorkspace(cwd).catch((error) => toast.error(workErrorMessage(t, error)))
      } : undefined}
    />
  )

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
          icon={Blocks}
          label={t('library.title')}
          collapsed={collapsed}
          active={toolsActive}
          to="/work/tools"
          onClick={onClose}
        />
        {!collapsed && search && (
          <label className="group/search mt-px flex h-8 items-center gap-2 rounded-[8px] px-2.5 text-[13px] text-[var(--color-fg-muted)] hover:bg-[var(--color-sidebar-hover)] focus-within:bg-[var(--color-sidebar-active)] focus-within:shadow-[var(--shadow-xs)] max-lg:h-[var(--tap-min)] max-sm:!h-9">
            <Search size={15} aria-hidden className="shrink-0" />
            <input type="search" autoFocus value={query} maxLength={120} onChange={(event) => search.onChange(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Escape' && query) { event.stopPropagation(); search.onChange('') } }}
              placeholder={t('sidebar.search')} aria-label={t('sidebar.search')}
              className="h-full min-w-0 flex-1 bg-transparent text-[var(--color-fg)] outline-none placeholder:text-[var(--color-fg-muted)] [&::-webkit-search-cancel-button]:hidden" />
            {query && (
              <button type="button" aria-label={t('sidebar.clearSearch')} onClick={() => search.onChange('')}
                className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[var(--color-fg-subtle)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]">
                <X size={12} aria-hidden />
              </button>
            )}
          </label>
        )}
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
          ) : items.length === 0 ? (
            <p className="px-[18px] py-2 text-[12.5px] text-[var(--color-fg-subtle)]">{query.trim() ? t('sidebar.noMatch') : t('sidebar.empty')}</p>
          ) : (
            items.map((item) => {
              if (item.kind === 'session') return renderSession(item.session)
              const { folder: cwd, sessions: rows } = item
              const label = workspaceName(cwd)
              const tasksId = `${sidebarId}-folder-${encodeURIComponent(cwd)}`
              const closed = closedGroups.includes(cwd) && !query.trim()
              const hasActive = rows.some((row) => row.id === activeId)
              return (
                <section key={`folder:${cwd}`} className="pt-1.5" aria-label={label}>
                  <div className="group/folder mx-2 flex h-7 items-center rounded-[8px] pr-1 hover:bg-[var(--color-sidebar-hover)]">
                    <button type="button" aria-expanded={!closed} aria-controls={tasksId} onClick={() => toggleGroup(cwd)} title={cwd}
                      className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-[8px] pl-2.5 text-left text-[12px] font-medium text-[var(--color-fg-subtle)] hover:text-[var(--color-fg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
                      <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
                        {closed ? <Folder size={13} aria-hidden className="group-hover/folder:opacity-0" /> : <FolderOpen size={13} aria-hidden className="group-hover/folder:opacity-0" />}
                        <ChevronRight size={12} aria-hidden className={cn('absolute opacity-0 transition-transform duration-[var(--duration-base)] ease-[var(--ease-out)] group-hover/folder:opacity-100 motion-reduce:transition-none', !closed && 'rotate-90')} />
                      </span>
                      <span className="min-w-0 truncate">{label}</span>
                      {closed && <span className="shrink-0 tabular-nums text-[var(--color-fg-faint)]">{rows.length}</span>}
                      {closed && hasActive && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-[var(--color-accent)]" />}
                    </button>
                    <Tooltip content={t('sidebar.newTaskHere')}>
                      <button type="button" aria-label={t('sidebar.newTaskIn', { name: label })} onClick={() => newTaskIn(cwd)}
                        className="inline-flex size-6 shrink-0 items-center justify-center rounded-[6px] text-[var(--color-fg-muted)] opacity-0 interactive hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] group-hover/folder:opacity-100 max-lg:opacity-100">
                        <Plus size={13} aria-hidden />
                      </button>
                    </Tooltip>
                  </div>
                  <SidebarDisclosure id={tasksId} expanded={!closed}>
                    {() => rows.map((session) => renderSession(session, cwd))}
                  </SidebarDisclosure>
                </section>
              )
            })
          )}
        </div>
      ) : <div className="flex-1" />}

      <RenameDialog session={renaming} onClose={() => setRenaming(null)} />
      <HandoffDialog task={handingOff} onClose={() => setHandingOff(null)} />
      <DeleteDialog
        session={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={(id) => { if (id === activeId) navigate('/work') }}
      />
    </div>
  )
}

function SessionRow({ session, inFolder, active, onSelect, onRename, onDelete, onCopy, onHandoff, onNewHere, onReveal }: {
  session: WorkSessionRow
  inFolder: boolean
  active: boolean
  onSelect?: () => void
  onRename: () => void
  onDelete: () => void
  onCopy: () => void
  onHandoff: () => void
  onNewHere?: () => void
  onReveal?: () => void
}) {
  const { t, i18n } = useTranslation('work')
  const title = session.title || t('session.untitled')
  const unread = useWork((s) => Boolean(s.unread[session.id])) && !active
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
        className={cn(
          'flex min-h-8 items-center gap-2 rounded-[8px] py-1.5 pr-2.5 max-lg:pr-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] max-lg:min-h-[var(--tap-min)] max-sm:!min-h-9',
          inFolder ? 'pl-[30px]' : 'pl-2.5',
        )}
      >
        <span
          title={title}
          className={cn(
            'min-w-0 flex-1 truncate text-[13px] leading-5',
            active ? 'font-medium text-[var(--color-fg)]' : unread ? 'font-semibold text-[var(--color-fg)]' : 'text-[var(--color-fg-muted)] group-hover/work:text-[var(--color-fg)]',
          )}
        >
          {title}
        </span>
        {session.running ? (
          <span role="status" aria-label={t('sidebar.running')} className="inline-flex h-4 shrink-0 items-center justify-center gap-1 text-[var(--color-accent)] group-hover/work:opacity-0 group-focus-within/work:opacity-0 max-lg:opacity-100">
            <RunElapsed sessionId={session.id} />
            <Loader2 size={12} aria-hidden className="animate-spin motion-reduce:animate-none" />
          </span>
        ) : unread ? (
          <span role="status" aria-label={t('sidebar.unread')} title={t('sidebar.unread')} data-work-unread
            className="inline-flex size-4 shrink-0 items-center justify-center group-hover/work:opacity-0 group-focus-within/work:opacity-0 max-lg:opacity-100">
            <span aria-hidden className="size-2 rounded-full bg-[var(--color-accent)]" />
          </span>
        ) : (
          <time dateTime={session.modified} className="shrink-0 text-[11.5px] tabular-nums text-[var(--color-fg-faint)] group-hover/work:opacity-0 group-focus-within/work:opacity-0 max-lg:hidden">
            {compactTime(session.modified, i18n.language)}
          </time>
        )}
      </Link>
      <div className="absolute right-1.5 top-1/2 -translate-y-1/2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={t('sidebar.actions')}
              className="inline-flex size-6 items-center justify-center rounded-[6px] text-[var(--color-fg-muted)] opacity-0 interactive hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] group-hover/work:opacity-100 data-[state=open]:bg-[var(--color-bg-muted)] data-[state=open]:opacity-100 max-lg:opacity-100"
            >
              <MoreHorizontal size={14} aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onRename}>
              <Pencil size={14} aria-hidden />
              {t('sidebar.rename')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onCopy} data-work-session-copy>
              <Copy size={14} aria-hidden />
              {t('sidebar.copy')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onHandoff} data-work-session-handoff>
              <Send size={14} aria-hidden />
              {t('sidebar.handoff')}
            </DropdownMenuItem>
            {onNewHere && (
              <DropdownMenuItem onSelect={onNewHere}>
                <Plus size={14} aria-hidden />
                {t('sidebar.newTaskHere')}
              </DropdownMenuItem>
            )}
            {onReveal && (
              <DropdownMenuItem onSelect={onReveal}>
                <ExternalLink size={14} aria-hidden />
                {t('session.revealFolder')}
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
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

/** The live time of a task's current run, once its view has loaded. */
function RunElapsed({ sessionId }: { sessionId: string }) {
  const startedAt = useWork((s) => s.views[sessionId]?.runStartedAt)
  const now = useNow(typeof startedAt === 'number')
  if (typeof startedAt !== 'number') return null
  return <span className="text-[11px] tabular-nums" data-work-elapsed>{clockDuration(now - startedAt)}</span>
}
