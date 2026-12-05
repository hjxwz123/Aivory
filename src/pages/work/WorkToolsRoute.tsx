import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Navigate } from 'react-router-dom'
import '@/i18n/work-resources'
import { ContentHeader } from '@/components/layout/content-header'
import { Blocks, Download, KeyRound, MoreHorizontal, Plus, RefreshCw, Search, Sparkles } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip } from '@/components/ui/tooltip'
import { useWorkLibrary } from '@/components/work/use-work-library'
import { WorkDiscover } from '@/components/work/work-discover'
import { WorkMarketTokenDialog } from '@/components/work/work-market-token'
import { WorkMcpSettings } from '@/components/work/work-mcp-settings'
import { WorkSkillsSettings } from '@/components/work/work-skills-settings'
import { workModeAvailable, type WorkMarketKind } from '@/lib/desktop-agent'
import { useWorkspaces } from '@/store/workspaces'

type View = 'discover' | 'mine'

/**
 * 连接器与技能 in work mode. Everything here is local: 发现 lists ModelScope's
 * public skills and MCP servers (requested from this computer), 我的 what is
 * installed on it. Nothing is read from the Aivory account.
 */
export default function WorkToolsRoute() {
  const { t } = useTranslation('work')
  const personal = useWorkspaces((state) => !state.activeId && !state.lockedWorkspaceId)
  const [kind, setKind] = useState<WorkMarketKind>('skill')
  const [view, setView] = useState<View>('discover')
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<'import' | 'add' | 'token' | null>(null)
  const [reloading, setReloading] = useState(false)
  const library = useWorkLibrary(personal && workModeAvailable())

  const installedIds = useMemo(() => new Set(kind === 'skill'
    ? (library.skills?.installed ?? []).flatMap((skill) => skill.catalog ? [skill.catalog.id] : [])
    : (library.connectors?.local ?? []).flatMap((server) => server.catalog ? [server.catalog.id] : [])),
  [kind, library.skills, library.connectors])

  if (!personal) return <Navigate to="/" replace />
  if (!workModeAvailable()) return <Navigate to="/work" replace />

  const mineCount = kind === 'skill' ? library.skills?.installed.length : library.connectors?.local.length
  const reload = async () => {
    setReloading(true)
    try { await (kind === 'skill' ? library.reloadSkills() : library.reloadConnectors()) }
    finally { setReloading(false) }
  }
  const openDialog = (next: 'import' | 'add') => {
    setView('mine')
    setQuery('')
    setDialog(next)
  }
  const searchPlaceholder = t(view === 'discover'
    ? kind === 'skill' ? 'library.searchMarketSkills' : 'library.searchMarketConnectors'
    : kind === 'skill' ? 'library.searchMineSkills' : 'library.searchMineConnectors')
  const goDiscover = () => { setView('discover'); setQuery('') }

  const panel = (current: WorkMarketKind) => (
    <Tabs value={view} onValueChange={(value) => { setView(value as View); setQuery('') }}>
      <TabsList aria-label={t('library.viewLabel')} className="h-9 gap-5">
        <TabsTrigger value="discover" className="pb-2 text-[13px]">{t('library.discover')}</TabsTrigger>
        <TabsTrigger value="mine" className="pb-2 text-[13px]">
          {t('library.mine')}
          {mineCount ? <span className="text-[12px] font-normal tabular-nums text-[var(--color-fg-subtle)]">{mineCount}</span> : null}
        </TabsTrigger>
      </TabsList>
      <TabsContent value="discover" className="mt-4">
        <WorkDiscover kind={current} query={query} installedIds={installedIds}
          onSkills={library.setInstalledSkills} onConnectors={library.setConnectors} />
      </TabsContent>
      <TabsContent value="mine" className="mt-4">
        {current === 'skill' ? (
          <WorkSkillsSettings view={library.skills} failed={library.skillsFailed} query={query} importing={dialog === 'import'}
            onReload={() => void library.reloadSkills()} onInstalled={library.setInstalledSkills}
            onCloseImport={() => setDialog(null)} onDiscover={goDiscover} />
        ) : (
          <WorkMcpSettings view={library.connectors} failed={library.connectorsFailed} query={query}
            dialog={dialog === 'import' || dialog === 'add' ? dialog : null}
            onReload={() => void library.reloadConnectors()} onViewChange={library.setConnectors}
            onCloseDialog={() => setDialog(null)} onDiscover={goDiscover} />
        )}
      </TabsContent>
    </Tabs>
  )

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--color-bg)] text-[var(--color-fg)]" data-work-library>
      <ContentHeader title={t('library.title')}
        className="max-sm:[&_h1]:line-clamp-2 max-sm:[&_h1]:whitespace-normal max-sm:[&_h1]:leading-tight max-sm:[&>div>button:first-child]:shrink-0"
        actions={(
          <>
            <Tooltip content={t('mcp.reload')}>
              <Button size="icon-sm" variant="ghost" aria-label={t('mcp.reload')} loading={reloading} onClick={() => void reload()}>
                <RefreshCw size={14} aria-hidden />
              </Button>
            </Tooltip>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="ghost" aria-label={t('library.moreActions')}><MoreHorizontal size={15} aria-hidden /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setDialog('token')}><KeyRound size={14} aria-hidden />{t('library.token')}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {kind === 'skill' ? (
              <Button size="sm" variant="secondary" className="max-sm:min-h-[var(--tap-min)]" aria-label={t('library.importSkill')}
                leadingIcon={<Download size={14} aria-hidden />} onClick={() => openDialog('import')}>
                <span className="sm:hidden">{t('library.import')}</span>
                <span className="hidden sm:inline">{t('library.importSkill')}</span>
              </Button>
            ) : (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="secondary" className="max-sm:min-h-[var(--tap-min)]" aria-label={t('library.addConnector')}
                    leadingIcon={<Plus size={15} aria-hidden />}>
                    <span className="sm:hidden">{t('mcp.add')}</span>
                    <span className="hidden sm:inline">{t('library.addConnector')}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => openDialog('import')}><Download size={14} aria-hidden />{t('library.importMcp')}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => openDialog('add')}><Plus size={14} aria-hidden />{t('library.manualConnector')}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        )} />
      <div className="relative min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <Tabs value={kind} onValueChange={(value) => { setKind(value as WorkMarketKind); setQuery(''); setDialog(null) }}
          className="@container mx-auto w-full max-w-[var(--layout-content-max-w)] px-5 pb-12 pt-2 max-[360px]:px-4 sm:px-8 sm:pt-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pb-3 max-[360px]:gap-x-2 sm:justify-between">
            <TabsList variant="segmented" aria-label={t('library.title')} className="self-start border-0">
              <TabsTrigger value="skill" variant="segmented" className="max-[360px]:px-1.5 max-[360px]:text-xs">
                <Sparkles size={14} aria-hidden className="max-[360px]:hidden" />{t('tools.skills')}
              </TabsTrigger>
              <TabsTrigger value="mcp" variant="segmented" className="max-[360px]:px-1.5 max-[360px]:text-xs">
                <Blocks size={14} aria-hidden className="max-[360px]:hidden" />{t('library.connectorsTab')}
              </TabsTrigger>
            </TabsList>
            <Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={100}
              placeholder={searchPlaceholder} aria-label={searchPlaceholder}
              leadingIcon={<Search size={14} aria-hidden />}
              wrapperClassName="min-w-0 flex-1 max-[360px]:px-2 max-[360px]:[&>span:first-child]:hidden sm:w-72 sm:flex-none" className="text-[13px]" />
          </div>
          <TabsContent value="skill" className="mt-0">{panel('skill')}</TabsContent>
          <TabsContent value="mcp" className="mt-0">{panel('mcp')}</TabsContent>
        </Tabs>
      </div>
      {dialog === 'token' && <WorkMarketTokenDialog onClose={() => setDialog(null)} />}
    </div>
  )
}
