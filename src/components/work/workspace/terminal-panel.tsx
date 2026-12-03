import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { Plus, RefreshCw, SquareTerminal, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { subscribeAgent } from '@/lib/desktop-agent'
import { cn } from '@/lib/utils'
import { useTheme } from '@/store/theme'
import { workErrorMessage } from '../work-errors'
import { WorkEmptyState, WorkNotice } from '../work-ui'
import { workspaceCall, type TerminalSnapshot, type TerminalView, type WorkspacePanelProps } from './workspace-api'

const MAX_TERMINALS = 8

const themes = {
  dark: {
    background: '#00000000', foreground: '#e4e4ec', cursor: '#c9c3ff', cursorAccent: '#16152a', selectionBackground: '#4a4870',
    black: '#2a2940', brightBlack: '#6c6a88', red: '#f2777a', brightRed: '#ff9a9c', green: '#8fd6a0', brightGreen: '#a8e6b5',
    yellow: '#f0c674', brightYellow: '#ffd88a', blue: '#8ab4f8', brightBlue: '#a8c7ff', magenta: '#c9a6ff', brightMagenta: '#dcc2ff',
    cyan: '#7fd4dc', brightCyan: '#9fe4ea', white: '#d4d3e0', brightWhite: '#f4f4fa',
  },
  light: {
    background: '#00000000', foreground: '#26253a', cursor: '#5b4bd6', cursorAccent: '#ffffff', selectionBackground: '#d7d2fa',
    black: '#26253a', brightBlack: '#6d6b85', red: '#c4343b', brightRed: '#d94a50', green: '#2f7d48', brightGreen: '#3b9458',
    yellow: '#8a5a00', brightYellow: '#a06a06', blue: '#2f5fb8', brightBlue: '#3d72d1', magenta: '#7a3fc2', brightMagenta: '#8d52d6',
    cyan: '#1d7a83', brightCyan: '#258e98', white: '#5c5b70', brightWhite: '#3f3e52',
  },
}

interface TerminalClient {
  terminal: Terminal
  fit: FitAddon
  node: HTMLDivElement
  ready: Promise<void>
  unsubscribe: () => void
}

// Terminals outlive the panel: switching tasks or closing the panel keeps the
// xterm buffer, so reopening shows the same scrollback without a replay.
const clients = new Map<string, TerminalClient>()
const selected = new Map<string, string>()
let watching = false

function forget(terminalId: string) {
  const client = clients.get(terminalId)
  client?.unsubscribe()
  client?.terminal.dispose()
  clients.delete(terminalId)
}

function ensureWatching() {
  if (watching) return
  watching = true
  subscribeAgent(({ event }) => {
    if (event !== 'host.exit') return
    for (const id of clients.keys()) forget(id)
    selected.clear()
  })
}

function getClient(sessionId: string, { id, cols, rows }: TerminalView) {
  const existing = clients.get(id)
  if (existing) return existing
  ensureWatching()
  const fontFamily = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim()
  const terminal = new Terminal({
    cols, rows, scrollback: 5000, fontSize: 12.5, lineHeight: 1.25, fontFamily: fontFamily || 'monospace',
    cursorBlink: true, cursorStyle: 'bar', allowTransparency: true, theme: themes[useTheme.getState().resolved],
  })
  const fit = new FitAddon()
  terminal.loadAddon(fit)
  const node = document.createElement('div')
  node.className = 'h-full w-full overflow-hidden'
  let replaying = true
  let seq = 0
  const buffered: { seq: number; data: string }[] = []
  const unsubscribe = subscribeAgent(({ event, data }) => {
    if (event !== 'terminal.output' || data.terminalId !== id) return
    if (replaying) buffered.push(data)
    else if (data.seq > seq) {
      seq = data.seq
      terminal.write(data.data)
    }
  })
  terminal.onData((data) => {
    if (!replaying) void workspaceCall(sessionId, 'terminal.input', { terminalId: id, data }).catch(() => {})
  })
  terminal.onResize(({ cols, rows }) => {
    void workspaceCall(sessionId, 'terminal.resize', { terminalId: id, cols, rows }).catch(() => {})
  })
  const ready = workspaceCall<TerminalSnapshot>(sessionId, 'terminal.attach', { terminalId: id }).then(async (snapshot) => {
    seq = snapshot.seq
    await new Promise<void>((resolve) => terminal.write(snapshot.data, resolve))
    replaying = false
    for (const chunk of buffered) {
      if (chunk.seq > seq) {
        seq = chunk.seq
        terminal.write(chunk.data)
      }
    }
    buffered.length = 0
  })
  const client = { terminal, fit, node, ready, unsubscribe }
  clients.set(id, client)
  return client
}

export default function TerminalPanel({ sessionId, revision, active = true }: WorkspacePanelProps & { active?: boolean }) {
  const { t } = useTranslation('work')
  const theme = useTheme((state) => state.resolved)
  const [terminals, setTerminals] = useState<TerminalView[]>()
  const [chosen, setChosen] = useState(() => selected.get(sessionId))
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const surface = useRef<HTMLDivElement>(null)
  const list = terminals ?? []
  const current = list.find((item) => item.id === chosen) ?? list[0]
  const currentId = current?.id
  const currentCols = current?.cols
  const currentRows = current?.rows

  useEffect(() => {
    if (!active) return
    let valid = true
    void workspaceCall<TerminalView[]>(sessionId, 'terminal.list').then(
      (items) => { if (valid) { setTerminals(items); setError(undefined) } },
      (failure: unknown) => { if (valid) setError(failure) },
    )
    return () => { valid = false }
  }, [sessionId, active, revision, refresh])

  useEffect(() => subscribeAgent(({ event, data }) => {
    if (event === 'terminal.exit' && data.sessionId === sessionId) {
      setTerminals((items) => items?.map((item) => item.id === data.terminalId ? { ...item, exit: data } : item))
    }
    if (event === 'host.exit') {
      setTerminals([])
      setChosen(undefined)
    }
  }), [sessionId])

  useEffect(() => {
    const host = surface.current
    if (!host || !currentId || !currentCols || !currentRows) return
    const { terminal, fit, node, ready } = getClient(sessionId, { id: currentId, cols: currentCols, rows: currentRows, exit: null })
    host.appendChild(node)
    if (!terminal.element) terminal.open(node)
    const resize = () => { if (node.clientWidth && node.clientHeight) fit.fit() }
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    resize()
    let valid = true
    void ready.catch((failure: unknown) => {
      forget(currentId)
      if (valid) setError(failure)
    })
    return () => {
      valid = false
      observer.disconnect()
      if (node.parentNode === host) host.removeChild(node)
    }
  }, [sessionId, currentId, currentCols, currentRows])

  // Focus the prompt when the user comes to the terminal tab.
  useEffect(() => {
    if (!active || !currentId) return
    const frame = requestAnimationFrame(() => {
      const client = clients.get(currentId)
      if (client?.node.clientWidth) client.fit.fit()
      client?.terminal.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [active, currentId])

  useEffect(() => {
    for (const client of clients.values()) client.terminal.options.theme = themes[theme]
  }, [theme])

  const choose = (id: string) => {
    selected.set(sessionId, id)
    setChosen(id)
  }
  const create = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const created = await workspaceCall<TerminalView>(sessionId, 'terminal.create')
      setTerminals((items) => [...(items ?? []).filter(({ id }) => id !== created.id), created])
      choose(created.id)
      setRefresh((value) => value + 1)
      return true
    } catch (failure) {
      setError(failure)
      return false
    } finally { setBusy(false) }
  }
  const close = async (id: string) => {
    setBusy(true)
    setError(undefined)
    try {
      await workspaceCall(sessionId, 'terminal.close', { terminalId: id })
      forget(id)
      setTerminals((items) => items?.filter((item) => item.id !== id))
      if (selected.get(sessionId) === id) selected.delete(sessionId)
    } catch (failure) {
      setError(failure)
    } finally { setBusy(false) }
  }

  if (terminals && !terminals.length) {
    return (
      <div className="flex min-h-0 flex-1 flex-col px-3 pb-3">
        {error != null && <WorkNotice tone="danger">{workErrorMessage(t, error)}</WorkNotice>}
        <WorkEmptyState className="flex-1" icon={SquareTerminal} title={t('workspace.terminal.emptyTitle')} description={t('workspace.terminal.empty')}
          action={<Button size="sm" loading={busy} leadingIcon={<Plus size={14} aria-hidden />} onClick={() => void create()}>{t('workspace.terminal.new')}</Button>} />
      </div>
    )
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col px-2 pb-2">
      <div className="flex shrink-0 items-center gap-1 px-1 pb-1.5">
        <div role="tablist" aria-label={t('workspace.terminal.tabs')} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none">
          {list.map((item, index) => {
            const selectedTab = currentId === item.id
            const label = t('workspace.terminal.label', { index: index + 1 })
            return (
              <div key={item.id} className={cn('group/tab flex h-7 shrink-0 items-center rounded-full pl-2.5 pr-0.5 transition-colors',
                selectedTab ? 'bg-[var(--color-surface)] text-[var(--color-fg)] shadow-[var(--shadow-xs)]' : 'text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]')}>
                <button type="button" role="tab" aria-selected={selectedTab} onClick={() => choose(item.id)}
                  className="inline-flex items-center gap-1.5 text-[12.5px] font-medium focus-visible:outline-none">
                  <span aria-hidden className={cn('size-1.5 rounded-full', item.exit ? 'bg-[var(--color-fg-faint)]' : 'bg-[var(--work-diff-add-fg)]')} />
                  {label}
                </button>
                <button type="button" disabled={busy} aria-label={t('workspace.terminal.close', { index: index + 1 })} onClick={() => void close(item.id)}
                  className={cn('ml-0.5 inline-flex size-5 items-center justify-center rounded-full text-[var(--color-fg-subtle)] transition-opacity hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:opacity-100 disabled:opacity-40',
                    selectedTab ? 'opacity-100' : 'opacity-0 group-hover/tab:opacity-100')}>
                  <X size={11} aria-hidden />
                </button>
              </div>
            )
          })}
        </div>
        <button type="button" aria-label={t('workspace.terminal.new')} title={t('workspace.terminal.new')}
          disabled={busy || list.length >= MAX_TERMINALS} onClick={() => void create()}
          className="interactive inline-flex size-7 shrink-0 items-center justify-center rounded-full text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] disabled:pointer-events-none disabled:opacity-40">
          <Plus size={14} aria-hidden />
        </button>
      </div>
      {error != null && <WorkNotice tone="danger" className="mx-1 mb-1.5">{workErrorMessage(t, error)}</WorkNotice>}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]">
        <div ref={surface} className="work-terminal min-h-0 min-w-0 flex-1 overflow-hidden py-2 pl-2.5 pr-1" />
        {current?.exit && (
          <div role="status" className="flex shrink-0 items-center gap-2 bg-[var(--color-bg-muted)] px-3 py-1.5 text-[12px] text-[var(--color-fg-muted)]">
            <span className="min-w-0 flex-1 truncate">{t('workspace.terminal.exited', { code: current.exit.exitCode })}</span>
            <Button size="xs" variant="ghost" leadingIcon={<RefreshCw size={12} aria-hidden />} disabled={busy}
              onClick={() => { const id = current.id; void create().then((ok) => ok ? close(id) : undefined) }}>
              {t('workspace.terminal.restart')}
            </Button>
          </div>
        )}
        {!terminals && error == null && <p role="status" className="absolute inset-0 flex items-center justify-center text-[12.5px] text-[var(--color-fg-muted)]">{t('workspace.loading')}</p>}
      </div>
    </div>
  )
}
