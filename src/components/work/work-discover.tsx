import { useEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Download, ExternalLink, Eye, Loader2, Plus, Search, ShieldCheck } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import type { WorkMarketItem, WorkMarketKind, WorkMcpView, WorkSkillEntry } from '@/lib/desktop-agent'
import { compactCount, installMarketSkill, modelScopeCatalogUrl } from '@/lib/work-market'
import { useWorkMarket } from './use-work-market'
import { workLibraryErrorKey } from './work-errors'
import { WorkCard, WorkCardGrid, WorkCardSkeletons, WorkCardStat, WorkCatalogLogo, WorkInstalledMark, WorkMarketLink } from './work-market-ui'
import { WorkMcpInstallDialog } from './work-mcp-install'
import { WorkEmptyState, WorkNotice } from './work-ui'

/**
 * 发现: ModelScope's skills or MCP servers as cards, in ModelScope's order
 * (its popular items first), or the matches for the search. Installing copies
 * one to this computer, where it joins 我的.
 */
export function WorkDiscover({ kind, query, scrollRef, installedIds, onSkills, onConnectors }: {
  kind: WorkMarketKind
  query: string
  scrollRef: RefObject<HTMLDivElement | null>
  /** ModelScope ids already installed here. */
  installedIds: ReadonlySet<string>
  onSkills: (installed: WorkSkillEntry[]) => void
  onConnectors: (view: WorkMcpView) => void
}) {
  const { t, i18n } = useTranslation('work')
  const language = i18n.resolvedLanguage ?? i18n.language
  const market = useWorkMarket(kind, query)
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

  const install = async (item: WorkMarketItem) => {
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
    : t(kind === 'skill' ? 'library.popularSkills' : 'library.popularConnectors')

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
        <a href={modelScopeCatalogUrl(kind)} target="_blank" rel="noreferrer"
          className="inline-flex items-center gap-1 rounded-sm text-[12px] text-[var(--color-fg-subtle)] interactive hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
          {t('library.fromModelScope')}<ExternalLink size={11} aria-hidden />
        </a>
      </div>
      {market.status === 'loading' ? (
        <>
          <p aria-hidden="true" className="pb-3 text-[13px] text-[var(--color-fg-muted)]">{t('tools.loading')}</p>
          <WorkCardSkeletons />
        </>
      ) : market.status === 'failed' ? (
        <WorkNotice tone="danger" action={<Button size="xs" variant="ghost" onClick={market.retry}>{t('memory.retry')}</Button>}>
          {t('library.marketFailed')}
        </WorkNotice>
      ) : !market.items.length ? (
        <WorkEmptyState icon={Search} title={searching ? t('library.noResults', { query: market.search }) : t('library.marketEmpty')} />
      ) : (
        <>
          <WorkCardGrid aria-label={heading}>
            {market.items.map((item) => {
              const installed = installedIds.has(item.id)
              return (
                <WorkCard key={item.id} data-work-market-item={item.id}
                  logo={<WorkCatalogLogo src={item.logo} name={item.name} seed={item.id} />}
                  title={item.name}
                  badge={item.verified ? (
                    <span title={t('library.verified')} className="inline-flex shrink-0 text-[var(--color-accent)]">
                      <ShieldCheck size={13} aria-hidden /><span className="sr-only">{t('library.verified')}</span>
                    </span>
                  ) : undefined}
                  meta={[item.author, item.category].filter(Boolean).join(' · ')}
                  corner={<WorkMarketLink href={item.url} name={item.name} />}
                  description={item.description}
                  footer={(
                    <>
                      {item.downloads > 0 && <WorkCardStat icon={Download} value={compactCount(item.downloads, language)} label={t('library.downloads')} />}
                      {item.views > 0 && <WorkCardStat icon={Eye} value={compactCount(item.views, language)} label={t('library.views')} />}
                    </>
                  )}
                  action={installed ? <WorkInstalledMark /> : (
                    <Button size="xs" variant="secondary" loading={busy === item.id} disabled={busy !== null}
                      leadingIcon={<Plus size={13} aria-hidden />} aria-label={t('library.installNamed', { name: item.name })}
                      onClick={() => void install(item)}>
                      {t('library.install')}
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
              {moreFailed && <p role="alert" className="text-xs text-[var(--color-danger)]">{t('library.marketFailed')}</p>}
            </div>
          )}
          {!more && !moreFailed && market.capped && !searching && (
            <p className="pt-5 text-center text-xs text-[var(--color-fg-subtle)]">{t('library.mcpCapped')}</p>
          )}
        </>
      )}
      {installing && <WorkMcpInstallDialog item={installing} onClose={() => setInstalling(null)} onInstalled={onConnectors} />}
    </section>
  )
}
