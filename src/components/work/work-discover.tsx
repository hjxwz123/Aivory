import { useEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Download, ExternalLink, Eye, Loader2, LogIn, Plus, Search, ShieldCheck } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import { AgentError, agentCall, type WorkMarketItem, type WorkMarketKind, type WorkMarketSource, type WorkMcpLocal, type WorkMcpView, type WorkSkillEntry } from '@/lib/desktop-agent'
import { compactCount, installMarketSkill, installRegistryMcp, modelScopeCatalogUrl } from '@/lib/work-market'
import { useWorkMarket } from './use-work-market'
import { workLibraryErrorKey } from './work-errors'
import { WorkCard, WorkCardGrid, WorkCardSkeletons, WorkCardStat, WorkCatalogLogo, WorkInstalledMark, WorkMarketLink } from './work-market-ui'
import { WorkMcpInstallDialog } from './work-mcp-install'
import { WorkEmptyState, WorkNotice } from './work-ui'

/**
 * 发现: skills from ModelScope (its popular items first), or connectors: every
 * remote connector in the MCP Registry, with ModelScope's community catalog
 * (mostly API-key servers) one step away. Adding a registry connector that
 * asks for an account opens its sign-in page at once.
 */
export function WorkDiscover({ kind, query, scrollRef, installedIds, connectors, onSkills, onConnectors }: {
  kind: WorkMarketKind
  query: string
  scrollRef: RefObject<HTMLDivElement | null>
  /** Catalog ids already installed here. */
  installedIds: ReadonlySet<string>
  /** The connectors on this computer, for the sign-in state of added ones. */
  connectors?: WorkMcpView | null
  onSkills: (installed: WorkSkillEntry[]) => void
  onConnectors: (view: WorkMcpView) => void
}) {
  const { t, i18n } = useTranslation('work')
  const language = i18n.resolvedLanguage ?? i18n.language
  const [source, setSource] = useState<WorkMarketSource>('registry')
  const registry = kind === 'mcp' && source === 'registry'
  const market = useWorkMarket(kind, query, kind === 'mcp' ? source : 'modelscope')
  const [busy, setBusy] = useState<string | null>(null)
  const [installing, setInstalling] = useState<WorkMarketItem | null>(null)
  const searching = Boolean(market.search)
  const tailRef = useRef<HTMLDivElement>(null)
  const canObserve = typeof IntersectionObserver !== 'undefined'
  const { more, loadingMore, moreFailed, loadMore } = market

  useEffect(() => {
    const root = scrollRef.current
    const tail = tailRef.current
    if (!root || !tail || !canObserve || !more || loadingMore || moreFailed) return

    let active = true
    const observer = new IntersectionObserver((entries) => {
      if (!active || !entries.some((entry) => entry.isIntersecting)) return
      active = false
      observer.disconnect()
      loadMore()
    }, { root })
    observer.observe(tail)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [scrollRef, canObserve, more, loadingMore, moreFailed, loadMore])

  /** Opens the sign-in page of a connector that asks for an account. */
  const signIn = async (view: WorkMcpView, name: string, title: string) => {
    if (view.local.find((server) => server.name === name)?.auth !== 'signed-out') {
      toast.success(t('library.addedToast', { name: title }))
      return
    }
    onConnectors({ ...view, local: view.local.map((server) => (server.name === name ? { ...server, auth: 'signing-in' } : server)) })
    try {
      await agentCall('mcp.signIn', { name })
      toast.info(t('mcp.signInOpened', { name: title }))
    } catch (error) {
      toast.error(t(workLibraryErrorKey(error)))
      onConnectors(view)
    }
  }

  const addConnector = async (item: WorkMarketItem) => {
    if (item.needsValues) {
      setInstalling(item)
      return
    }
    setBusy(item.id)
    try {
      const { view, name } = await installRegistryMcp(item)
      onConnectors(view)
      await signIn(view, name, item.name)
    } catch (error) {
      if (error instanceof AgentError && error.code === 'values_required') setInstalling(item)
      else toast.error(t(workLibraryErrorKey(error)))
    } finally { setBusy(null) }
  }

  const install = async (item: WorkMarketItem) => {
    if (registry) return addConnector(item)
    if (kind === 'mcp') {
      setInstalling(item)
      return
    }
    setBusy(item.id)
    try {
      onSkills(await installMarketSkill(item))
      toast.success(t('library.installedToast', { name: item.name }))
    } catch (error) {
      toast.error(t(workLibraryErrorKey(error)))
    } finally { setBusy(null) }
  }

  const heading = searching
    ? t('library.results', { query: market.search })
    : t(kind === 'skill' ? 'library.popularSkills' : registry ? 'library.allConnectors' : 'library.communityConnectors')
  const linkClass = 'inline-flex items-center gap-1 rounded-sm text-[12px] text-[var(--color-fg-subtle)] interactive hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]'
  const installedConnector = (item: WorkMarketItem): WorkMcpLocal | undefined =>
    connectors?.local.find((server) => server.catalog?.source === (item.source ?? 'modelscope') && server.catalog.id === item.id)

  return (
    <section aria-label={heading} data-work-discover={kind}>
      <div className="flex min-h-7 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 pb-3">
        <h2 className="flex min-w-0 items-baseline gap-1.5 text-[13px] font-medium text-[var(--color-fg-muted)]">
          <span className="truncate">{heading}</span>
          {market.status === 'ready' && market.total > 0 && (
            <span className="shrink-0 text-[12px] font-normal tabular-nums text-[var(--color-fg-subtle)]">
              {t('library.total', { value: market.total.toLocaleString(language) })}
            </span>
          )}
        </h2>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {kind === 'mcp' && (
            <button type="button" className={linkClass} data-work-discover-source={registry ? 'modelscope' : 'registry'}
              onClick={() => setSource(registry ? 'modelscope' : 'registry')}>
              {!registry && <ArrowLeft size={11} aria-hidden />}
              {t(registry ? 'library.showCommunity' : 'library.backToAll')}
            </button>
          )}
          {registry ? (
            <span className="text-[12px] text-[var(--color-fg-subtle)]">{t('library.fromRegistry')}</span>
          ) : (
            <a href={modelScopeCatalogUrl(kind)} target="_blank" rel="noreferrer" className={linkClass}>
              {t('library.fromModelScope')}<ExternalLink size={11} aria-hidden />
            </a>
          )}
        </div>
      </div>
      {registry && !searching && <p className="-mt-1 pb-3 text-[12.5px] leading-relaxed text-[var(--color-fg-muted)]">{t('library.registryHint')}</p>}
      {registry && market.status === 'ready' && market.partial && (
        <WorkNotice tone="warning" className="mb-3" action={<Button size="xs" variant="ghost" onClick={market.retry}>{t('memory.retry')}</Button>}>
          {t('library.registryPartial')}
        </WorkNotice>
      )}
      {market.status === 'loading' ? (
        <>
          <p aria-hidden="true" className="pb-3 text-[13px] text-[var(--color-fg-muted)]">{t('tools.loading')}</p>
          <WorkCardSkeletons />
        </>
      ) : market.status === 'failed' ? (
        <WorkNotice tone="danger" action={<Button size="xs" variant="ghost" onClick={market.retry}>{t('memory.retry')}</Button>}>
          {t(registry ? 'library.registryFailed' : 'library.marketFailed')}
        </WorkNotice>
      ) : !market.items.length ? (
        <WorkEmptyState icon={Search} title={searching
          ? t(registry ? 'library.noRegistryResults' : 'library.noResults', { query: market.search })
          : t(registry ? 'library.registryEmpty' : 'library.marketEmpty')} />
      ) : (
        <>
          <WorkCardGrid aria-label={heading}>
            {market.items.map((item) => {
              const installed = installedIds.has(item.id)
              const server = installed && registry ? installedConnector(item) : undefined
              return (
                <WorkCard key={item.id} data-work-market-item={item.id}
                  logo={<WorkCatalogLogo src={item.logo} name={item.name} seed={item.id} />}
                  title={item.name}
                  badge={item.verified ? (
                    <span title={t(registry ? 'library.officialPublisher' : 'library.verified')} className="inline-flex shrink-0 text-[var(--color-accent)]">
                      <ShieldCheck size={13} aria-hidden /><span className="sr-only">{t(registry ? 'library.officialPublisher' : 'library.verified')}</span>
                    </span>
                  ) : undefined}
                  meta={[item.author, item.category].filter(Boolean).join(' · ')}
                  corner={item.url ? <WorkMarketLink href={item.url} name={item.name} site={registry} /> : undefined}
                  description={item.description}
                  footer={(
                    <>
                      {item.downloads > 0 && <WorkCardStat icon={Download} value={compactCount(item.downloads, language)} label={t('library.downloads')} />}
                      {item.views > 0 && <WorkCardStat icon={Eye} value={compactCount(item.views, language)} label={t('library.views')} />}
                    </>
                  )}
                  action={server?.auth === 'signed-out' ? (
                    <Button size="xs" variant="secondary" leadingIcon={<LogIn size={13} aria-hidden />} data-work-market-signin
                      onClick={() => void signIn(connectors!, server.name, item.name)}>
                      {t('mcp.signIn')}
                    </Button>
                  ) : server?.auth === 'signing-in' ? (
                    <span role="status" className="inline-flex items-center gap-1 px-1 text-[12.5px] text-[var(--color-fg-muted)]">
                      <Loader2 size={12} aria-hidden className="animate-spin motion-reduce:animate-none" />{t('mcp.signingIn')}
                    </span>
                  ) : installed ? <WorkInstalledMark /> : (
                    <Button size="xs" variant="secondary" loading={busy === item.id} disabled={busy !== null}
                      leadingIcon={<Plus size={13} aria-hidden />}
                      aria-label={t(registry ? 'library.addNamed' : 'library.installNamed', { name: item.name })}
                      onClick={() => void install(item)}>
                      {t(registry ? 'mcp.add' : 'library.install')}
                    </Button>
                  )} />
              )
            })}
          </WorkCardGrid>
          {(more || moreFailed) && (
            <div ref={tailRef} className="flex min-h-5 flex-col items-center gap-1.5 pt-5">
              {loadingMore ? (
                <p role="status" className="flex items-center gap-2 text-[13px] text-[var(--color-fg-muted)]">
                  <Loader2 size={14} aria-hidden className="animate-spin motion-reduce:animate-none" />{t('tools.loading')}
                </p>
              ) : (moreFailed || !canObserve) && (
                <Button size="sm" variant="secondary" onClick={loadMore}>
                  {moreFailed ? t('memory.retry') : t('library.loadMore')}
                </Button>
              )}
              {moreFailed && <p role="alert" className="text-xs text-[var(--color-danger)]">{t(registry ? 'library.registryFailed' : 'library.marketFailed')}</p>}
            </div>
          )}
          {!more && !moreFailed && market.capped && !searching && (
            <p className="pt-5 text-center text-xs text-[var(--color-fg-subtle)]">{t('library.mcpCapped')}</p>
          )}
        </>
      )}
      {installing && (
        <WorkMcpInstallDialog item={installing} onClose={() => setInstalling(null)} onInstalled={(view, name) => {
          onConnectors(view)
          if (installing.source === 'registry') void signIn(view, name, installing.name)
        }} />
      )}
    </section>
  )
}
