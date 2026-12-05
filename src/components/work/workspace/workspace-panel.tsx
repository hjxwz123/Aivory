import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Files, GitBranch, Globe, Loader2, RefreshCw, Terminal, X } from '@/components/icons'
import { Sheet, SheetContent } from '@/components/ui/sheet'
import { useMediaQuery } from '@/hooks/use-media-query'
import { mediaQuery } from '@/lib/design-tokens'
import { subscribeAgent } from '@/lib/desktop-agent'
import { workPreviewBridge } from '@/lib/work-preview'
import { cn } from '@/lib/utils'
import { WorkIconButton } from '../work-ui'
import '../work.css'

const GitPanel = lazy(() => import('./git-panel'))
const FilesPanel = lazy(() => import('./files-panel'))
const TerminalPanel = lazy(() => import('./terminal-panel'))
const WebPreviewPanel = lazy(() => import('./web-preview-panel'))

export type WorkspaceTab = 'changes' | 'files' | 'terminal' | 'preview'
const WORKSPACE_TABS: ReadonlyArray<{ value: WorkspaceTab; icon: typeof Files }> = [
  { value: 'changes', icon: GitBranch },
  { value: 'files', icon: Files },
  { value: 'terminal', icon: Terminal },
  { value: 'preview', icon: Globe },
]

/** The tabs this build offers: the web preview needs the desktop's native pages. */
function workspaceTabs(): ReadonlyArray<{ value: WorkspaceTab; icon: typeof Files }> {
  return workPreviewBridge() ? WORKSPACE_TABS : WORKSPACE_TABS.filter((item) => item.value !== 'preview')
}

const WIDTH_KEY = 'aivory.work.panelWidth'
const DEFAULT_WIDTH = 460
const MIN_WIDTH = 340
const MAX_WIDTH = 960
/** The conversation (and its composer controls) keeps at least this much room beside a docked panel. */
const MIN_CHAT = 520

/** The widest the panel may be in a row of `row` pixels. */
function maxWidthFor(row: number) {
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, row - MIN_CHAT))
}
function clampWidth(width: number, max: number) {
  return Math.round(Math.min(max, Math.max(MIN_WIDTH, width)))
}
function storedWidth() {
  try {
    const value = Number(localStorage.getItem(WIDTH_KEY))
    return Number.isFinite(value) && value > 0 ? clampWidth(value, MAX_WIDTH) : DEFAULT_WIDTH
  } catch { return DEFAULT_WIDTH }
}

/**
 * The width of the row the panel shares with the conversation (the window
 * minus the sidebar), or null before the first measurement.
 */
function useRowWidth() {
  const probe = useRef<HTMLSpanElement>(null)
  const [width, setWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    const row = probe.current?.parentElement
    if (!row) return
    const measure = () => setWidth(Math.round(row.getBoundingClientRect().width))
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    return () => observer.disconnect()
  }, [])
  return [probe, width] as const
}

interface WorkspacePanelProps {
  sessionId: string
  running: boolean
  open: boolean
  tab: WorkspaceTab
  changeCount: number | null
  onTabChange: (tab: WorkspaceTab) => void
  onClose: () => void
}

/**
 * The workspace beside a task: changes, files and terminals. On desktop it is
 * a rounded island the user can widen from its left edge; on smaller windows it
 * slides in as a sheet.
 */
export default function WorkspacePanel(props: WorkspacePanelProps) {
  const isDesktop = useMediaQuery(mediaQuery.desktop)
  const { t } = useTranslation('work')
  const [present, setPresent] = useState(props.open)
  const [probe, row] = useRowWidth()
  // Docked only when the conversation keeps its minimum width beside the
  // narrowest panel (a 1024px window with the sidebar open does not).
  const docked = isDesktop && row !== null && row >= MIN_WIDTH + MIN_CHAT

  useEffect(() => {
    if (props.open) { setPresent(true); return }
    if (!present) return
    const timer = window.setTimeout(() => setPresent(false), 220)
    return () => window.clearTimeout(timer)
  }, [props.open, present])

  const marker = <span ref={probe} hidden aria-hidden data-work-panel-probe />
  if (row === null) return marker
  if (!docked) {
    return (
      <>
        {marker}
        <Sheet open={props.open} onOpenChange={(next) => { if (!next) props.onClose() }}>
          <SheetContent side="right" size="lg" label={t('workspace.title')} scrollMode="content"
            className="flex w-[min(30rem,96vw)] flex-col !border-l-0 bg-[var(--color-surface-sunken)]">
            <PanelBody {...props} />
          </SheetContent>
        </Sheet>
      </>
    )
  }
  return (
    <>
      {marker}
      {present && <DesktopFrame {...props} max={maxWidthFor(row)}><PanelBody {...props} /></DesktopFrame>}
    </>
  )
}

function DesktopFrame({ open, max, children }: WorkspacePanelProps & { max: number; children: ReactNode }) {
  const { t } = useTranslation('work')
  const frame = useRef<HTMLDivElement>(null)
  // The user's chosen width; a narrower window shows less without forgetting it.
  const [preferred, setPreferred] = useState(storedWidth)
  const width = clampWidth(preferred, max)

  useEffect(() => {
    frame.current?.style.setProperty('--work-panel-width', `${width}px`)
  }, [width])

  const commit = (next: number) => {
    const value = clampWidth(next, max)
    setPreferred(value)
    try { localStorage.setItem(WIDTH_KEY, String(value)) } catch { /* Preferences are optional. */ }
  }

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0 || !frame.current) return
    event.preventDefault()
    const node = frame.current
    const handle = event.currentTarget
    const startX = event.clientX
    const start = width
    let current = start
    node.dataset.resizing = 'true'
    handle.dataset.resizing = 'true'
    document.documentElement.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    try { handle.setPointerCapture(event.pointerId) } catch { /* Older engines. */ }
    const move = (moveEvent: PointerEvent) => {
      current = clampWidth(start + startX - moveEvent.clientX, max)
      node.style.setProperty('--work-panel-width', `${current}px`)
    }
    const end = () => {
      delete node.dataset.resizing
      delete handle.dataset.resizing
      document.documentElement.style.userSelect = ''
      document.body.style.cursor = ''
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
      commit(current)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16
    if (event.key === 'ArrowLeft') commit(width + step)
    else if (event.key === 'ArrowRight') commit(width - step)
    else if (event.key === 'Home') commit(max)
    else if (event.key === 'End') commit(MIN_WIDTH)
    else if (event.key === 'Enter') commit(DEFAULT_WIDTH)
    else return
    event.preventDefault()
  }

  return (
    <div ref={frame} data-state={open ? 'open' : 'closed'} data-work-panel
      className={cn('work-panel-frame relative flex h-full shrink-0 justify-end overflow-hidden py-2 pr-2', !open && 'pointer-events-none')}>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('workspace.resize')}
        aria-valuenow={width}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={max}
        tabIndex={0}
        onPointerDown={startDrag}
        onKeyDown={onKeyDown}
        onDoubleClick={() => commit(DEFAULT_WIDTH)}
        className="work-panel-grip absolute inset-y-2 left-0 z-10 w-2.5 cursor-col-resize touch-none focus-visible:outline-none"
      >
        <span aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 h-10 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--color-border-strong)]" />
      </div>
      <aside aria-label={t('workspace.title')}
        className="work-panel-island flex h-full min-w-0 shrink-0 flex-col overflow-hidden rounded-[18px] bg-[var(--color-surface-sunken)]">
        {children}
      </aside>
    </div>
  )
}

function PanelBody({ sessionId, running, open, tab, changeCount, onTabChange, onClose }: WorkspacePanelProps) {
  const { t } = useTranslation('work')
  const [visited, setVisited] = useState<Set<WorkspaceTab>>(() => new Set([tab]))
  const [revision, setRevision] = useState(0)
  const [spinning, setSpinning] = useState(false)

  useEffect(() => {
    setVisited((previous) => previous.has(tab) ? previous : new Set([...previous, tab]))
  }, [tab])

  useEffect(() => {
    if (!open) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      clearTimeout(timer)
      timer = setTimeout(() => setRevision((value) => value + 1), 120)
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

  const manualRefresh = () => {
    setRevision((value) => value + 1)
    setSpinning(true)
    window.setTimeout(() => setSpinning(false), 600)
  }

  const loading = (
    <div role="status" className="flex flex-1 items-center justify-center gap-2 text-[12.5px] text-[var(--color-fg-muted)]">
      <Loader2 size={14} aria-hidden className="animate-spin" />{t('workspace.loading')}
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-1 pl-2.5 pr-2">
        <div role="tablist" aria-label={t('workspace.title')} className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto scrollbar-none">
          {workspaceTabs().map(({ value, icon: Icon }) => {
            const selected = value === tab
            return (
              <button key={value} type="button" role="tab" aria-selected={selected} aria-controls={`work-panel-${value}`}
                id={`work-panel-tab-${value}`}
                onClick={() => onTabChange(value)}
                className={cn(
                  'interactive inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[9px] px-2.5 text-[13px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                  selected ? 'bg-[var(--color-surface)] text-[var(--color-fg)] shadow-[var(--shadow-xs)]' : 'text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]',
                )}>
                <Icon size={14} aria-hidden className="shrink-0" />
                {t(`workspace.tabs.${value}`)}
                {value === 'changes' && changeCount ? (
                  <span className="min-w-[1.125rem] rounded-full bg-[var(--color-accent-soft)] px-1.5 text-center text-[11px] font-semibold tabular-nums leading-[1.125rem] text-[var(--color-accent)]">
                    {changeCount > 99 ? '99+' : changeCount}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
        {(tab === 'changes' || tab === 'files') && (
          <WorkIconButton label={t('workspace.refresh')} onClick={manualRefresh}>
            <RefreshCw size={14} aria-hidden className={cn(spinning && 'animate-spin motion-reduce:animate-none')} />
          </WorkIconButton>
        )}
        <WorkIconButton label={t('workspace.close')} onClick={onClose}><X size={15} aria-hidden /></WorkIconButton>
      </header>
      <Suspense fallback={loading}>
        <div id="work-panel-changes" role="tabpanel" aria-labelledby="work-panel-tab-changes" hidden={tab !== 'changes'}
          className={cn('min-h-0 flex-1', tab === 'changes' && 'flex flex-col')}>
          {visited.has('changes') && <GitPanel sessionId={sessionId} running={running} revision={revision} active={open && tab === 'changes'} />}
        </div>
        <div id="work-panel-files" role="tabpanel" aria-labelledby="work-panel-tab-files" hidden={tab !== 'files'}
          className={cn('min-h-0 flex-1', tab === 'files' && 'flex flex-col')}>
          {visited.has('files') && <FilesPanel sessionId={sessionId} revision={revision} active={open && tab === 'files'} />}
        </div>
        <div id="work-panel-terminal" role="tabpanel" aria-labelledby="work-panel-tab-terminal" hidden={tab !== 'terminal'}
          className={cn('min-h-0 flex-1', tab === 'terminal' && 'flex flex-col')}>
          {visited.has('terminal') && <TerminalPanel sessionId={sessionId} revision={revision} active={open && tab === 'terminal'} />}
        </div>
        <div id="work-panel-preview" role="tabpanel" aria-labelledby="work-panel-tab-preview" hidden={tab !== 'preview'}
          className={cn('min-h-0 flex-1', tab === 'preview' && 'flex flex-col')}>
          {visited.has('preview') && <WebPreviewPanel sessionId={sessionId} active={open && tab === 'preview'} />}
        </div>
      </Suspense>
    </div>
  )
}
