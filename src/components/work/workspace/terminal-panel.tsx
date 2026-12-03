import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { Plus, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { subscribeAgent } from '@/lib/desktop-agent'
import { useTheme } from '@/store/theme'
import { workErrorMessage } from '../work-errors'
import { workspaceCall, type TerminalSnapshot, type TerminalView, type WorkspacePanelProps } from './workspace-api'

const themes = {
  dark: { background: '#00000000', foreground: '#e4e4e7', cursor: '#e4e4e7', selectionBackground: '#454552' },
  light: { background: '#00000000', foreground: '#202023', cursor: '#202023', selectionBackground: '#cbd8ef',
    black: '#202023', white: '#575761', brightBlack: '#646471', brightWhite: '#42424b', yellow: '#855604' },
}

interface TerminalClient {
  terminal: Terminal
  fit: FitAddon
  node: HTMLDivElement
  ready: Promise<void>
  unsubscribe: () => void
}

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
    cols, rows, scrollback: 3000, fontSize: 13, fontFamily: fontFamily || 'monospace',
    allowTransparency: true, theme: themes[useTheme.getState().resolved],
  })
  const fit = new FitAddon()
  terminal.loadAddon(fit)
  const node = document.createElement('div')
  node.className = 'h-full w-full overflow-hidden [&_.xterm-viewport]:!bg-transparent'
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

export default function TerminalPanel({ sessionId, revision }: WorkspacePanelProps) {
  const { t } = useTranslation('work')
  const theme = useTheme((state) => state.resolved)
  const [terminals, setTerminals] = useState<TerminalView[]>([])
  const [active, setActive] = useState(() => selected.get(sessionId))
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const surface = useRef<HTMLDivElement>(null)
  const current = terminals.find((item) => item.id === active) ?? terminals[0]
  const currentId = current?.id
  const currentCols = current?.cols
  const currentRows = current?.rows

  useEffect(() => {
    let valid = true
    void workspaceCall<TerminalView[]>(sessionId, 'terminal.list').then(
      (items) => { if (valid) setTerminals(items) },
      (failure: unknown) => { if (valid) setError(failure) },
    )
    return () => { valid = false }
  }, [sessionId, revision, refresh])

  useEffect(() => subscribeAgent(({ event, data }) => {
    if (event === 'terminal.exit' && data.sessionId === sessionId) {
      setTerminals((items) => items.map((item) => item.id === data.terminalId ? { ...item, exit: data } : item))
    }
    if (event === 'host.exit') {
      setTerminals([])
      setActive(undefined)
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

  useEffect(() => {
    if (!currentId) return
    const terminal = clients.get(currentId)?.terminal
    if (terminal) terminal.options.theme = themes[theme]
  }, [currentId, theme])

  const choose = (id: string) => {
    selected.set(sessionId, id)
    setActive(id)
  }
  const create = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const created = await workspaceCall<TerminalView>(sessionId, 'terminal.create')
      setTerminals((items) => [...items.filter(({ id }) => id !== created.id), created])
      choose(created.id)
      setRefresh((value) => value + 1)
    } catch (failure) {
      setError(failure)
    } finally { setBusy(false) }
  }
  const close = async (id: string) => {
    setBusy(true)
    setError(undefined)
    try {
      await workspaceCall(sessionId, 'terminal.close', { terminalId: id })
      forget(id)
      setTerminals((items) => items.filter((item) => item.id !== id))
      if (selected.get(sessionId) === id) selected.delete(sessionId)
    } catch (failure) {
      setError(failure)
    } finally { setBusy(false) }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col px-4 pb-4 pt-2">
      <div className="mb-2 flex items-center gap-1">
        <div role="group" aria-label={t('workspace.terminal.tabs')} className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {terminals.map((item, index) => (
            <div key={item.id} className={`flex shrink-0 items-center rounded-[8px] ${currentId === item.id ? 'bg-[var(--color-bg-muted)]' : ''}`}>
              <Button size="xs" variant="ghost" aria-pressed={currentId === item.id} onClick={() => choose(item.id)}>{t('workspace.terminal.label', { index: index + 1 })}</Button>
              <Button size="xs" variant="ghost" disabled={busy} aria-label={t('workspace.terminal.close', { index: index + 1 })} onClick={() => void close(item.id)}><X size={12} aria-hidden /></Button>
            </div>
          ))}
        </div>
        <Button size="icon-sm" variant="ghost" aria-label={t('workspace.terminal.new')} title={t('workspace.terminal.new')} disabled={busy || terminals.length >= 8} onClick={() => void create()}><Plus size={15} aria-hidden /></Button>
      </div>
      {error != null && <p role="alert" className="px-2 py-1 text-xs text-[var(--color-danger)]">{workErrorMessage(t, error)}</p>}
      {current?.exit && <p role="status" className="px-2 py-1 text-xs">{t('workspace.terminal.exited', { code: current.exit.exitCode })}</p>}
      {!current && error == null && <p className="p-3 text-sm text-[var(--color-fg-muted)]">{t('workspace.terminal.empty')}</p>}
      <div ref={surface} hidden={!current} className="min-h-0 min-w-0 flex-1 overflow-hidden rounded-[10px] bg-[var(--color-code-bg)] p-2" />
    </div>
  )
}
