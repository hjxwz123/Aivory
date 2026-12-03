import { lazy, Suspense, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Files, GitBranch, RefreshCw, Terminal } from '@/components/icons'
import { ChatSidePanel, ChatSidePanelHeader } from '@/components/chat/chat-side-panel'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { QuietSurfaceContext } from '@/contexts/quiet-surface'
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
        <Button size="icon-sm" variant="ghost" aria-label={t('workspace.refresh')} title={t('workspace.refresh')} onClick={() => setRevision((value) => value + 1)}><RefreshCw size={14} aria-hidden /></Button>
      </ChatSidePanelHeader>
      <QuietSurfaceContext.Provider value>
        <Tabs value={tab} onValueChange={(value) => {
          const next = value as Tab
          setVisited((previous) => previous.has(next) ? previous : new Set([...previous, next]))
          setTab(next)
          persist(TAB_KEY, next)
        }} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <TabsList aria-label={t('workspace.title')} variant="segmented" className="mx-4 mb-2 max-w-[calc(100%_-_2rem)] shrink-0 self-start">
            {tabs.map((item) => {
              const Icon = TABS[item]
              return (
                <TabsTrigger key={item} value={item} variant="segmented" className="min-w-0 gap-1.5 px-2.5 text-[13px]">
                  <Icon size={13} aria-hidden className="shrink-0" />
                  <span className="truncate">{t(item === 'changes' ? 'workspace.changes' : `workspace.${item}Label`)}</span>
                </TabsTrigger>
              )
            })}
          </TabsList>
          <Suspense fallback={load}>
            <TabsContent value="changes" forceMount hidden={!open || tab !== 'changes'}
              className={cn('mt-0 min-h-0 flex-1', open && tab === 'changes' && 'flex')}>
              {visited.has('changes') && <GitPanel sessionId={sessionId} running={running} revision={revision} active={open && tab === 'changes'} />}
            </TabsContent>
            <TabsContent value="files" forceMount hidden={!open || tab !== 'files'} className="mt-0 min-h-0 flex-1">
              {visited.has('files') && <FilesPanel sessionId={sessionId} revision={revision} active={open && tab === 'files'} />}
            </TabsContent>
            <TabsContent value="terminal" className={cn('mt-0 min-h-0 flex-1', open && tab === 'terminal' && 'flex')}>
              {open && tab === 'terminal' && <TerminalPanel sessionId={sessionId} revision={revision} />}
            </TabsContent>
          </Suspense>
        </Tabs>
      </QuietSurfaceContext.Provider>
    </ChatSidePanel>
  )
}
