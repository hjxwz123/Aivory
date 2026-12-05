import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Navigate } from 'react-router-dom'
import '@/i18n/work-resources'
import { ContentHeader } from '@/components/layout/content-header'
import { Blocks, Download, Plus, RefreshCw, Search, Sparkles } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip } from '@/components/ui/tooltip'
import { WorkMcpSettings } from '@/components/work/work-mcp-settings'
import { WorkSkillsSettings } from '@/components/work/work-skills-settings'
import { toast } from '@/hooks/use-toast'
import { agentCall, workModeAvailable, type WorkMcpView } from '@/lib/desktop-agent'
import { activateWorkTools } from '@/lib/work-tools'
import { useAuth } from '@/store/auth'
import { useWorkspaces } from '@/store/workspaces'

export default function WorkToolsRoute() {
  const { t } = useTranslation('work')
  const personal = useWorkspaces((state) => !state.activeId && !state.lockedWorkspaceId)
  const [tab, setTab] = useState('mcp')
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<'import' | 'add' | null>(null)
  const [connectors, setConnectors] = useState<WorkMcpView | null>(null)
  const [reloading, setReloading] = useState(false)
  const signedIn = useAuth((state) => Boolean(state.user))
  const available = personal && workModeAvailable()

  // The official connectors and skills come from the account catalog.
  useEffect(() => {
    if (available && signedIn) void activateWorkTools()
  }, [available, signedIn])

  if (!personal) return <Navigate to="/" replace />
  if (!workModeAvailable()) return <Navigate to="/work" replace />

  const reload = async () => {
    setReloading(true)
    if (signedIn) void activateWorkTools()
    try { setConnectors(await agentCall<WorkMcpView>('mcp.reload')) }
    catch { toast.error(t('mcp.loadFailed')) }
    finally { setReloading(false) }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--color-bg)] text-[var(--color-fg)]" data-work-library>
      <ContentHeader title={t('library.title')}
        className="max-sm:[&_h1]:line-clamp-2 max-sm:[&_h1]:whitespace-normal max-sm:[&_h1]:leading-tight max-sm:[&>div>button:first-child]:shrink-0"
        actions={tab === 'mcp' ? (
        <>
          <Tooltip content={t('mcp.reload')}>
            <Button size="icon-sm" variant="ghost" aria-label={t('mcp.reload')} loading={reloading} onClick={() => void reload()}>
              <RefreshCw size={14} aria-hidden />
            </Button>
          </Tooltip>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="secondary" className="max-sm:min-h-[var(--tap-min)]" aria-label={t('library.addConnector')}
                leadingIcon={<Plus size={15} aria-hidden />}>
                <span className="sm:hidden">{t('mcp.add')}</span>
                <span className="hidden sm:inline">{t('library.addConnector')}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setDialog('import')}><Download size={14} aria-hidden />{t('library.importMcp')}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setDialog('add')}><Plus size={14} aria-hidden />{t('library.manualConnector')}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      ) : (
        <Button size="sm" variant="secondary" className="max-sm:min-h-[var(--tap-min)]" aria-label={t('library.importSkill')}
          leadingIcon={<Download size={14} aria-hidden />} onClick={() => setDialog('import')}>
          <span className="sm:hidden">{t('library.import')}</span>
          <span className="hidden sm:inline">{t('library.importSkill')}</span>
        </Button>
      )} />
      <div className="relative min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <Tabs value={tab} onValueChange={(value) => { setTab(value); setQuery(''); setDialog(null) }}
          className="mx-auto w-full max-w-[var(--layout-content-max-w)] px-5 pb-12 pt-2 max-[360px]:px-4 sm:px-8 sm:pt-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pb-2 max-[360px]:gap-x-2 sm:justify-between">
            <TabsList variant="segmented" aria-label={t('library.title')} className="self-start border-0">
              <TabsTrigger value="mcp" variant="segmented" className="max-[360px]:px-1.5 max-[360px]:text-xs">
                <Blocks size={14} aria-hidden className="max-[360px]:hidden" />{t('library.connectorsTab')}
              </TabsTrigger>
              <TabsTrigger value="skills" variant="segmented" className="max-[360px]:px-1.5 max-[360px]:text-xs">
                <Sparkles size={14} aria-hidden className="max-[360px]:hidden" />{t('tools.skills')}
              </TabsTrigger>
            </TabsList>
            <Input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
              placeholder={t('library.searchPlaceholder')} aria-label={t('library.search')}
              leadingIcon={<Search size={14} aria-hidden />}
              wrapperClassName="min-w-0 flex-1 max-[360px]:px-2 max-[360px]:[&>span:first-child]:hidden sm:w-64 sm:flex-none" className="text-[13px]" />
          </div>
          <TabsContent value="mcp" className="mt-0">
            <WorkMcpSettings view={connectors} onViewChange={setConnectors} query={query} dialog={dialog} onCloseDialog={() => setDialog(null)} />
          </TabsContent>
          <TabsContent value="skills" className="mt-0">
            <WorkSkillsSettings query={query} importing={dialog === 'import'} onCloseImport={() => setDialog(null)} />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  )
}
