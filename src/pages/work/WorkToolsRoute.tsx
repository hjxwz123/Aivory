import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Navigate } from 'react-router-dom'
import '@/i18n/work-resources'
import { ContentHeader } from '@/components/layout/content-header'
import { Download, KeyRound, MoreHorizontal, Plus, RefreshCw, Search } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip } from '@/components/ui/tooltip'
import { useWorkLibrary } from '@/components/work/use-work-library'
import { WorkDiscover } from '@/components/work/work-discover'
import { WorkMarketTokenDialog } from '@/components/work/work-market-token'
import { useMcpSignInToasts } from '@/components/work/use-mcp-sign-in-toasts'
import { WorkMcpSettings } from '@/components/work/work-mcp-settings'
import { WorkSkillsSettings } from '@/components/work/work-skills-settings'
import { workModeAvailable, type WorkMarketKind } from '@/lib/desktop-agent'
import { cn } from '@/lib/utils'
import { useWorkspaces } from '@/store/workspaces'

type View = 'discover' | 'mine'

/**
 * 连接器与技能 in work mode. Everything here is local: 发现 lists ModelScope's
 * public skills and every remote connector in the MCP Registry (requested from
 * this computer), 我的 what is installed on it. Nothing is read from the
 * Aivory account.
 */
export default function WorkToolsRoute() {
  const { t } = useTranslation('work')
  const personal = useWorkspaces((state) => !state.activeId && !state.lockedWorkspaceId)
  const [kind, setKind] = useState<WorkMarketKind>('skill')
  const [view, setView] = useState<View>('discover')
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<'import' | 'add' | 'token' | null>(null)
  const [reloading, setReloading] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const library = useWorkLibrary(personal && workModeAvailable())
  useMcpSignInToasts(library.connectors, () => void library.reloadConnectors())

  const installedIds = useMemo(() => new Set(kind === 'skill'
    ? (library.skills?.installed ?? []).flatMap((skill) => skill.catalog ? [skill.catalog.id] : [])
    : (library.connectors?.local ?? []).flatMap((server) => server.catalog ? [server.catalog.id] : [])),
  [kind, library.skills, library.connectors])

  if (!personal) return <Navigate to="/" replace />
  if (!workModeAvailable()) return <Navigate to="/work" replace />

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
  const changeKind = (next: WorkMarketKind) => {
    if (next === kind) return
    setKind(next)
    setQuery('')
    setDialog(null)
  }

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
      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <Tabs value={view} onValueChange={(value) => { setView(value as View); setQuery('') }}
          className="@container mx-auto w-full max-w-[var(--layout-content-max-w)] px-5 pb-12 pt-5 max-[360px]:px-4 sm:px-8 sm:pt-6">
          <div className="flex flex-col gap-3 pb-4 @2xl:flex-row @2xl:items-center @2xl:justify-between">
            <TabsList variant="segmented" aria-label={t('library.viewLabel')} className="self-start border-0">
              <TabsTrigger value="discover" variant="segmented">{t('library.discover')}</TabsTrigger>
              <TabsTrigger value="mine" variant="segmented">{t('library.mine')}</TabsTrigger>
            </TabsList>
            <div className="flex min-w-0 flex-col gap-2 @lg:flex-row @lg:items-center">
              <div className="min-w-0 flex-1 @lg:w-64 @lg:flex-none">
                <Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={100}
                  placeholder={searchPlaceholder} aria-label={searchPlaceholder}
                  leadingIcon={<Search size={14} aria-hidden />} wrapperClassName="max-sm:h-[var(--tap-min)]" />
              </div>
              <div role="group" aria-label={t('library.title')}
                className="grid w-full grid-cols-2 items-center rounded-[9px] bg-[var(--color-bg-muted)] p-1 @lg:inline-flex @lg:w-auto @lg:shrink-0">
                {(['skill', 'mcp'] as const).map((option) => (
                  <button key={option} type="button" aria-pressed={kind === option} onClick={() => changeKind(option)}
                    className={cn(
                      'inline-flex h-[var(--tap-min)] min-w-0 items-center justify-center rounded-[7px] px-2 text-[12px] font-medium interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] @lg:h-8 @lg:px-2.5',
                      kind === option
                        ? 'bg-[var(--color-surface)] text-[var(--color-fg)] shadow-[var(--shadow-xs)]'
                        : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
                    )}>
                    {t(option === 'skill' ? 'tools.skills' : 'library.connectorsTab')}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <TabsContent value="discover" className="mt-0">
            <WorkDiscover key={kind} kind={kind} query={query} scrollRef={scrollRef} installedIds={installedIds}
              connectors={library.connectors} onSkills={library.setInstalledSkills} onConnectors={library.setConnectors} />
          </TabsContent>
          <TabsContent value="mine" className="mt-0">
            {kind === 'skill' ? (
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
      </div>
      {dialog === 'token' && <WorkMarketTokenDialog onClose={() => setDialog(null)} />}
    </div>
  )
}
