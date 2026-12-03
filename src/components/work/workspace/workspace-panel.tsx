import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Files, GitBranch, RefreshCw, Terminal, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { subscribeAgent } from '@/lib/desktop-agent'
import { cn } from '@/lib/utils'

const GitPanel = lazy(() => import('./git-panel'))
const FilesPanel = lazy(() => import('./files-panel'))
const TerminalPanel = lazy(() => import('./terminal-panel'))

const TABS = { changes: GitBranch, files: Files, terminal: Terminal }
type Tab = keyof typeof TABS
const WIDTH_KEY = 'aivory.work.panel.width'
const TAB_KEY = 'aivory.work.panel.tab'

function stored(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}
function persist(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* Preferences are optional. */ }
}
const clampWidth = (width: number) => Math.min(850, Math.max(300, width))

export default function WorkspacePanel({ sessionId, running, open, onClose }: {
  sessionId: string; running: boolean; open: boolean; onClose: () => void
}) {
  const { t } = useTranslation('work')
  const [width, setWidth] = useState(() => clampWidth(Number(stored(WIDTH_KEY)) || 460))
  const [tab, setTab] = useState<Tab>(() => {
    const saved = stored(TAB_KEY)
    return saved === 'files' || saved === 'terminal' ? saved : 'changes'
  })
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set([tab]))
  const [revision, setRevision] = useState(0)
  const drag = useRef<{ x: number; width: number }>(null)
  const panel = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!open) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      clearTimeout(timer)
      timer = setTimeout(() => setRevision((value) => value + 1), 80)
    }
    const unsubscribe = subscribeAgent(({ event, data }) => {
      if ((event === 'session.view' || event === 'workspace.changed') && data.sessionId === sessionId) refresh()
    })
    window.addEventListener('focus', refresh)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', refresh)
      clearTimeout(timer)
    }
  }, [open, sessionId])

  const resize = (value: number) => {
    const next = clampWidth(value)
    setWidth(next)
    persist(WIDTH_KEY, String(next))
  }

  const tabs = Object.keys(TABS) as Tab[]
  const load = <p role="status" className="p-3 text-sm">{t('workspace.loading')}</p>
  return (
    <aside ref={panel} hidden={!open} aria-label={t('workspace.title')}
      className={cn('absolute inset-y-0 right-0 z-20 flex min-h-0 max-w-full flex-col border-l border-[var(--color-border)] bg-[var(--color-surface)] shadow-lg xl:relative xl:z-auto xl:max-w-[65%] xl:shrink-0 xl:shadow-none', !open && 'hidden')}
      style={{ width }}>
      <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={t('workspace.resize')}
        aria-valuemin={300} aria-valuemax={850} aria-valuenow={width}
        className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize touch-none rounded hover:bg-[var(--color-accent-soft)] focus-visible:bg-[var(--color-accent-soft)]"
        onPointerDown={(event) => {
          drag.current = { x: event.clientX, width: panel.current?.offsetWidth ?? width }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => { if (drag.current) resize(drag.current.width + drag.current.x - event.clientX) }}
        onLostPointerCapture={() => { drag.current = null }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          resize(width + (event.key === 'ArrowLeft' ? 24 : -24))
        }} />
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-[var(--color-border)] px-2">
        <div role="group" aria-label={t('workspace.title')} className="flex min-w-0 flex-1 gap-1">
          {tabs.map((item) => {
            const Icon = TABS[item]
            return <Button key={item} size="xs" variant={tab === item ? 'secondary' : 'ghost'} aria-pressed={tab === item}
              onClick={() => {
                setVisited((previous) => previous.has(item) ? previous : new Set([...previous, item]))
                setTab(item)
                persist(TAB_KEY, item)
              }}><Icon size={13} aria-hidden />{t(item === 'changes' ? 'workspace.changes' : `workspace.${item}Label`)}</Button>
          })}
        </div>
        <Button size="xs" variant="ghost" aria-label={t('workspace.refresh')} title={t('workspace.refresh')} onClick={() => setRevision((value) => value + 1)}><RefreshCw size={13} /></Button>
        <Button size="xs" variant="ghost" aria-label={t('workspace.close')} title={t('workspace.close')} onClick={onClose}><X size={14} /></Button>
      </div>
      <Suspense fallback={load}>
        {visited.has('changes') && <div hidden={!open || tab !== 'changes'} className={cn('min-h-0 flex-1', open && tab === 'changes' && 'flex')}>
          <GitPanel sessionId={sessionId} running={running} revision={revision} active={open && tab === 'changes'} />
        </div>}
        {visited.has('files') && <div hidden={!open || tab !== 'files'} className="min-h-0 flex-1">
          <FilesPanel sessionId={sessionId} revision={revision} active={open && tab === 'files'} />
        </div>}
        {open && tab === 'terminal' && <TerminalPanel sessionId={sessionId} revision={revision} />}
      </Suspense>
    </aside>
  )
}
