import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ChevronLeft, ChevronRight, Copy, ExternalLink, Globe, Loader2, Plus, RotateCw, Square, Wrench, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'
import {
  IDLE_PREVIEW, MAX_PREVIEW_PAGES, previewLabel, rememberedPreviewPages, rememberPreviewPages, subscribeWorkPreviewRequests,
  takeWorkPreviewRequests, workPreviewBridge, type WorkPreviewAction, type WorkPreviewBridge, type WorkPreviewState,
} from '@/lib/work-preview'
import { WorkEmptyState, WorkIconButton, WorkNotice } from '../work-ui'
import { watchPreviewLayout } from './preview-layout'

interface Page {
  id: string
  state: WorkPreviewState
  /** The address to load when this page is first shown (restored or requested). */
  initial: string
  /** What the user is typing; null shows the page's address. */
  draft: string | null
  pending: boolean
  /** The last address submission was not an http(s) address. */
  invalid: boolean
}

const SUGGESTIONS = ['localhost:5173', 'localhost:3000']
const newId = () => `p${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
const blankPage = (initial = ''): Page => ({ id: newId(), state: IDLE_PREVIEW, initial, draft: null, pending: false, invalid: false })

function initialPages(sessionId: string): { pages: Page[]; current: string } {
  const memory = rememberedPreviewPages(sessionId)
  const pages = (memory?.pages ?? []).map((url) => blankPage(url))
  for (const url of takeWorkPreviewRequests()) {
    if (pages.length < MAX_PREVIEW_PAGES) pages.push(blankPage(url))
  }
  if (!pages.length) pages.push(blankPage())
  const requested = pages.length > (memory?.pages.length ?? 0)
  const index = requested ? pages.length - 1 : Math.min(Math.max(memory?.active ?? 0, 0), pages.length - 1)
  return { pages, current: pages[index].id }
}

/**
 * The workbench's web preview: a few pages per task (local dev servers or any
 * http(s) site), each a native, isolated view drawn over this panel.
 */
export default function WebPreviewPanel({ sessionId, active }: { sessionId: string; active: boolean }) {
  const bridge = workPreviewBridge()
  if (!bridge) return null
  return <PreviewPanel key={sessionId} bridge={bridge} sessionId={sessionId} active={active} />
}

function PreviewPanel({ bridge, sessionId, active }: { bridge: WorkPreviewBridge; sessionId: string; active: boolean }) {
  const { t } = useTranslation('work')
  const [{ pages, current }, setModel] = useState(() => initialPages(sessionId))
  const [bridgeFailed, setBridgeFailed] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const latest = useRef(pages)
  const currentRef = useRef(current)
  latest.current = pages
  currentRef.current = current
  const page = pages.find((item) => item.id === current) ?? pages[0]

  const patch = useCallback((id: string, change: Partial<Page> | ((page: Page) => Partial<Page>)) => {
    setModel((model) => ({
      ...model,
      pages: model.pages.map((item) => item.id === id ? { ...item, ...(typeof change === 'function' ? change(item) : change) } : item),
    }))
  }, [])

  const open = useCallback(async (id: string, address: string) => {
    if (!address.trim()) return
    patch(id, { pending: true, invalid: false })
    setBridgeFailed(false)
    try {
      const state = await bridge.open(id, address)
      // A mistyped address over a loaded page keeps the page and the typing.
      const kept = state.error === 'address' && state.status !== 'failed'
      patch(id, { state: kept ? { ...state, error: undefined } : state, invalid: state.error === 'address', draft: state.error === 'address' ? address : null, initial: '' })
    } catch {
      setBridgeFailed(true)
    } finally {
      patch(id, { pending: false })
    }
  }, [bridge, patch])

  const addPage = useCallback((url = '') => {
    const pageCount = latest.current.length
    if (pageCount >= MAX_PREVIEW_PAGES) {
      toast.error(t('workspace.preview.tooMany', { count: MAX_PREVIEW_PAGES }))
      return
    }
    const next = blankPage(url)
    setModel((model) => ({ pages: [...model.pages, next], current: next.id }))
    if (!url) requestAnimationFrame(() => input.current?.focus())
  }, [t])

  const closePage = (id: string) => {
    bridge.close(id)
    setModel((model) => {
      const index = model.pages.findIndex((item) => item.id === id)
      const rest = model.pages.filter((item) => item.id !== id)
      if (!rest.length) {
        const fresh = blankPage()
        return { pages: [fresh], current: fresh.id }
      }
      const current = model.current === id ? rest[Math.min(index, rest.length - 1)].id : model.current
      return { pages: rest, current }
    })
  }

  // State from the main process, and links that asked for a new window.
  useEffect(() => bridge.subscribe((event) => {
    if (!latest.current.some((item) => item.id === event.id)) return
    if (event.type === 'state') patch(event.id, { state: event.state })
    else addPage(event.url)
  }), [bridge, patch, addPage])

  // Addresses opened from elsewhere (local links in the conversation).
  useEffect(() => subscribeWorkPreviewRequests(() => {
    for (const url of takeWorkPreviewRequests()) addPage(url)
  }), [addPage])

  // A page restored or requested loads when it is first shown.
  useEffect(() => {
    if (active && page.initial && page.state.status === 'idle' && !page.pending) void open(page.id, page.initial)
  }, [active, page.id, page.initial, page.state.status, page.pending, open])

  // The shown page follows its placeholder; others are hidden.
  useLayoutEffect(() => {
    const node = anchor.current
    if (!active || !node) return
    const id = page.id
    return watchPreviewLayout(node, (bounds) => bridge.layout(id, bounds))
  }, [active, page.id, bridge])

  // Closing the panel or leaving the task drops the pages but remembers their addresses.
  useEffect(() => () => {
    const list = latest.current
    for (const item of list) bridge.close(item.id)
    rememberPreviewPages(sessionId, {
      pages: list.map((item) => item.state.url || item.initial).filter(Boolean),
      active: Math.max(0, list.filter((item) => item.state.url || item.initial).findIndex((item) => item.id === currentRef.current)),
    })
  }, [bridge, sessionId])

  const command = async (action: WorkPreviewAction) => {
    setBridgeFailed(false)
    try {
      const state = await bridge.command(page.id, action)
      if (state) patch(page.id, { state })
      if (action === 'copy') toast.success(t('workspace.preview.copied'))
    } catch {
      setBridgeFailed(true)
    }
  }

  const { state } = page
  const address = page.draft ?? (state.url || page.initial)
  const loading = state.status === 'loading' || page.pending
  const hasPage = Boolean(state.url) && state.status !== 'idle'
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!page.pending && address.trim()) void open(page.id, address)
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col px-2 pb-2" data-work-preview>
      <div className="flex shrink-0 items-center gap-1 px-1 pb-1.5">
        <div role="tablist" aria-label={t('workspace.preview.pages')} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none">
          {pages.map((item) => {
            const selected = item.id === page.id
            const label = previewLabel({ title: item.state.title, url: item.state.url || item.initial }, t('workspace.preview.untitled'))
            const busy = item.state.status === 'loading' || item.pending
            return (
              <div key={item.id} className={cn('group/tab flex h-7 min-w-0 max-w-[11rem] shrink-0 items-center rounded-full pl-2.5 pr-0.5 transition-colors',
                selected ? 'bg-[var(--color-surface)] text-[var(--color-fg)] shadow-[var(--shadow-xs)]' : 'text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]')}>
                <button type="button" role="tab" aria-selected={selected} title={item.state.url || label}
                  onClick={() => setModel((model) => ({ ...model, current: item.id }))}
                  className="inline-flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium focus-visible:outline-none">
                  {busy ? <Loader2 size={12} aria-hidden className="shrink-0 animate-spin text-[var(--color-fg-subtle)]" />
                    : item.state.status === 'failed' ? <AlertTriangle size={12} aria-hidden className="shrink-0 text-[var(--color-warning)]" />
                      : <Globe size={12} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />}
                  <span className="min-w-0 truncate">{label}</span>
                </button>
                <button type="button" aria-label={t('workspace.preview.closePage', { label })} onClick={() => closePage(item.id)}
                  className={cn('ml-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[var(--color-fg-subtle)] transition-opacity hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:opacity-100',
                    selected ? 'opacity-100' : 'opacity-0 group-hover/tab:opacity-100')}>
                  <X size={11} aria-hidden />
                </button>
              </div>
            )
          })}
        </div>
        <button type="button" aria-label={t('workspace.preview.newPage')} title={t('workspace.preview.newPage')}
          disabled={pages.length >= MAX_PREVIEW_PAGES} onClick={() => addPage()}
          className="interactive inline-flex size-7 shrink-0 items-center justify-center rounded-full text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] disabled:pointer-events-none disabled:opacity-40">
          <Plus size={14} aria-hidden />
        </button>
      </div>

      <form onSubmit={submit} className="flex shrink-0 items-center gap-0.5 px-1 pb-2" aria-label={t('workspace.preview.navigation')}>
        <WorkIconButton size="sm" type="button" label={t('workspace.preview.back')} disabled={page.pending || !state.canGoBack} onClick={() => void command('back')}>
          <ChevronLeft size={15} aria-hidden />
        </WorkIconButton>
        <WorkIconButton size="sm" type="button" label={t('workspace.preview.forward')} disabled={page.pending || !state.canGoForward} onClick={() => void command('forward')}>
          <ChevronRight size={15} aria-hidden />
        </WorkIconButton>
        {state.status === 'loading'
          ? <WorkIconButton size="sm" type="button" label={t('workspace.preview.stop')} onClick={() => void command('stop')}><Square size={12} aria-hidden /></WorkIconButton>
          : <WorkIconButton size="sm" type="button" label={t('workspace.preview.reload')} disabled={page.pending || !state.url} onClick={() => void command('reload')}><RotateCw size={14} aria-hidden /></WorkIconButton>}
        <label className={cn('relative ml-1 flex h-8 min-w-0 flex-1 items-center gap-1.5 overflow-hidden rounded-[10px] bg-[var(--color-surface)] px-2.5 shadow-[var(--shadow-xs)] focus-within:ring-2 focus-within:ring-[var(--color-ring)]',
          page.invalid && 'ring-1 ring-[var(--color-danger)]')}>
          <Globe size={13} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
          <input ref={input} type="text" value={address} dir="ltr" spellCheck={false} autoCapitalize="none" autoComplete="off" maxLength={2048}
            aria-label={t('workspace.preview.address')} aria-invalid={page.invalid || undefined}
            placeholder={t('workspace.preview.placeholder')}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => patch(page.id, { draft: event.target.value, invalid: false })}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || page.draft === null) return
              event.stopPropagation()
              patch(page.id, { draft: null, invalid: false })
            }}
            className="h-full min-w-0 flex-1 bg-transparent font-mono text-[12px] text-[var(--color-fg)] outline-none placeholder:font-sans placeholder:text-[var(--color-fg-faint)]" />
          {loading && <span aria-hidden className="work-preview-progress pointer-events-none absolute inset-x-0 bottom-0 h-[2px]" />}
        </label>
        <WorkIconButton size="sm" type="button" label={t('workspace.preview.copy')} disabled={!hasPage} onClick={() => void command('copy')}>
          <Copy size={13} aria-hidden />
        </WorkIconButton>
        <WorkIconButton size="sm" type="button" label={t('workspace.preview.devtools')} disabled={!hasPage || state.status === 'failed'} onClick={() => void command('devtools')}>
          <Wrench size={13} aria-hidden />
        </WorkIconButton>
        <WorkIconButton size="sm" type="button" label={t('workspace.preview.external')} disabled={!hasPage} onClick={() => void command('external')}>
          <ExternalLink size={13} aria-hidden />
        </WorkIconButton>
      </form>

      {page.invalid && <p role="alert" className="px-2 pb-2 text-[12px] text-[var(--color-danger)]">{t('workspace.preview.failed.address')}</p>}
      {bridgeFailed && <WorkNotice tone="danger" className="mx-1 mb-2">{t('workspace.preview.bridgeFailed')}</WorkNotice>}

      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-[12px] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]">
        <div ref={anchor} data-work-preview-viewport data-state={state.status} className="flex min-h-0 min-w-0 flex-1 flex-col">
          {state.status === 'idle' && !page.initial && (
            <WorkEmptyState className="flex-1" icon={Globe} title={t('workspace.preview.emptyTitle')} description={t('workspace.preview.empty')}
              action={(
                <div className="flex flex-wrap justify-center gap-1.5">
                  {SUGGESTIONS.map((suggestion) => (
                    <Button key={suggestion} size="xs" variant="secondary" onClick={() => void open(page.id, suggestion)}>
                      <code dir="ltr" className="font-mono text-[11.5px]">{suggestion}</code>
                    </Button>
                  ))}
                </div>
              )} />
          )}
          {(state.status === 'loading' || (state.status === 'idle' && page.initial)) && (
            <Message icon={<Loader2 size={18} aria-hidden className="animate-spin" />} title={t('workspace.preview.loading')}>
              <span dir="ltr" className="block truncate font-mono text-[11.5px]">{state.url || page.initial}</span>
            </Message>
          )}
          {state.status === 'failed' && (
            <Message tone="warning" icon={<AlertTriangle size={18} aria-hidden />} title={t(`workspace.preview.failed.${state.error ?? 'load'}`)}
              action={state.error === 'address'
                ? <Button size="xs" variant="secondary" onClick={() => input.current?.focus()}>{t('workspace.preview.editAddress')}</Button>
                : <Button size="xs" variant="secondary" leadingIcon={<RotateCw size={12} aria-hidden />} disabled={!state.url}
                  onClick={() => void command('reload')}>{t('workspace.preview.retry')}</Button>}>
              {t(`workspace.preview.failed.${state.error ?? 'load'}Hint`)}
            </Message>
          )}
          {state.status === 'ready' && <span role="status" className="sr-only">{t('workspace.preview.ready')}</span>}
        </div>
      </div>
    </div>
  )
}

function Message({ icon, title, children, action, tone }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode; tone?: 'warning' }) {
  return (
    <div role={tone ? 'alert' : 'status'} className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <span className={cn('mb-1 inline-flex size-10 items-center justify-center rounded-[12px]',
        tone ? 'bg-[var(--color-warning-soft)] text-[var(--color-warning)]' : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-subtle)]')}>{icon}</span>
      <p className="text-[13.5px] font-medium text-[var(--color-fg)]">{title}</p>
      {children && <div className="w-full max-w-[18rem] text-balance text-[12.5px] leading-relaxed text-[var(--color-fg-muted)]">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
