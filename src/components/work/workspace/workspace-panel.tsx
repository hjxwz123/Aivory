import { lazy, Suspense, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Files, GitBranch, RefreshCw, Terminal } from '@/components/icons'
import { ChatSidePanel, ChatSidePanelHeader } from '@/components/chat/chat-side-panel'
import { Button } from '@/components/ui/button'
import { subscribeAgent } from '@/lib/desktop-agent'
import { useSettings } from '@/store/settings'
import { cn } from '@/lib/utils'

const GitPanel = lazy(() => import('./git-panel'))
const FilesPanel = lazy(() => import('./files-panel'))
const TerminalPanel = lazy(() => import('./terminal-panel'))

const TABS = { changes: GitBranch, files: Files, terminal: Terminal }
type Tab = keyof typeof TABS
const TAB_KEY = 'aivory.work.panel.tab'

function stored(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}
function persist(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* Preferences are optional. */ }
}

export default function WorkspacePanel({ sessionId, running, open, onClose }: {
  sessionId: string; running: boolean; open: boolean; onClose: () => void
}) {
  const { t } = useTranslation('work')
  const [tab, setTab] = useState<Tab>(() => {
    const saved = stored(TAB_KEY)
    return saved === 'files' || saved === 'terminal' ? saved : 'changes'
  })
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set([tab]))
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!open) return
    try {
      const width = localStorage.getItem('aivory.work.panel.width')
      if (width) {
        useSettings.getState().setArtifactPanelWidth(Number(width))
        localStorage.removeItem('aivory.work.panel.width')
      }
    } catch { /* Existing chat panel preferences apply. */ }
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

  const tabs = Object.keys(TABS) as Tab[]
  const load = <p role="status" className="p-3 text-sm">{t('workspace.loading')}</p>
  return (
    <ChatSidePanel open={open} title={t('workspace.title')} onClose={onClose}>
      <ChatSidePanelHeader title={t('workspace.title')} closeLabel={t('workspace.close')} onClose={onClose}>
        <Button size="icon" variant="ghost" aria-label={t('workspace.refresh')} title={t('workspace.refresh')} onClick={() => setRevision((value) => value + 1)}><RefreshCw size={14} /></Button>
      </ChatSidePanelHeader>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-1 pb-1">
        <div role="group" aria-label={t('workspace.title')} className="flex shrink-0 items-center gap-1 px-3 pb-2">
          {tabs.map((item) => {
            const Icon = TABS[item]
            return (
              <Button key={item} size="xs" variant={tab === item ? 'secondary' : 'ghost'} aria-pressed={tab === item}
                onClick={() => {
                  setVisited((previous) => previous.has(item) ? previous : new Set([...previous, item]))
                  setTab(item)
                  persist(TAB_KEY, item)
                }}>
                <Icon size={13} aria-hidden />
                {t(item === 'changes' ? 'workspace.changes' : `workspace.${item}Label`)}
              </Button>
            )
          })}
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
      </div>
    </ChatSidePanel>
  )
}
