import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Brain, Clock, Image as ImageIcon, Sparkles } from '@/components/icons'
import { ModelIcon } from '@/components/chat/model-icon'
import { Button } from '@/components/ui/button'
import type { ApiWorkCatalogModel, WorkPrice } from '@/api/work-models'
import { formatContextWindow, formatWorkCredits, useWorkAccount } from '@/lib/work-account-state'
import { cn } from '@/lib/utils'

/** "In 2 · Out 8" in credits per million tokens, or "Free". */
export function AccountPriceLine({ model, className }: { model: ApiWorkCatalogModel; className?: string }) {
  const { t } = useTranslation('work')
  if (model.free) return <span className={cn('text-[var(--color-success)]', className)}>{t('account.free')}</span>
  return (
    <span className={cn('tabular-nums', className)}>
      {t('account.priceLine', { input: formatWorkCredits(model.price.input), output: formatWorkCredits(model.price.output) })}
      {model.current_period ? <span className="text-[var(--color-accent)]"> · {periodName(model)}</span> : null}
    </span>
  )
}

function periodName(model: ApiWorkCatalogModel): string {
  const current = model.periods.find((period) => `${period.start}-${period.end}` === model.current_period)
  return current?.label || model.current_period || ''
}

/** Context size and price under a model's name in the picker. */
export function ModelMeta({ contextWindow, account }: { contextWindow: number; account?: ApiWorkCatalogModel }) {
  const { t } = useTranslation('work')
  const size = formatContextWindow(contextWindow)
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] leading-4 text-[var(--color-fg-subtle)]">
      {size && <span className="shrink-0 tabular-nums">{t('account.context', { size })}</span>}
      {size && account && <span aria-hidden>·</span>}
      {account && <AccountPriceLine model={account} className="min-w-0 truncate" />}
    </span>
  )
}

function PriceCells({ price }: { price: WorkPrice }) {
  return (
    <>
      {(['input', 'output', 'cache_read', 'cache_write'] as const).map((key) => (
        <td key={key} className="px-2 py-1.5 text-right tabular-nums">{price[key] ? formatWorkCredits(price[key]) : '—'}</td>
      ))}
    </>
  )
}

function AccountModelCard({ model }: { model: ApiWorkCatalogModel }) {
  const { t } = useTranslation('work')
  const levels = model.thinking_levels.filter((level) => level !== 'off')
  const now = model.current_period
  return (
    <li className="rounded-[14px] bg-[var(--color-bg-muted)] p-3" data-work-account-model={model.id}>
      <div className="flex items-start gap-3">
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]">
          <ModelIcon icon={model.icon} size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="truncate text-[14px] font-medium text-[var(--color-fg)]">{model.label}</span>
            <span className="truncate font-mono text-[11.5px] text-[var(--color-fg-subtle)]" dir="ltr">{model.id}</span>
          </div>
          {model.description && <p className="mt-0.5 line-clamp-2 text-[12.5px] text-[var(--color-fg-muted)]">{model.description}</p>}
          <div className="mt-2 flex flex-wrap gap-1.5 text-[11.5px] text-[var(--color-fg-muted)]">
            <span className="inline-flex h-6 items-center rounded-full bg-[var(--color-surface)] px-2 tabular-nums">{t('account.context', { size: formatContextWindow(model.context_window) })}</span>
            {model.reasoning && (
              <span className="inline-flex h-6 items-center gap-1 rounded-full bg-[var(--color-surface)] px-2">
                <Brain size={12} aria-hidden />{levels.length ? levels.map((level) => t(`session.thinkingLevels.${level}`)).join(' / ') : t('session.reasoning')}
              </span>
            )}
            {model.vision && <span className="inline-flex h-6 items-center gap-1 rounded-full bg-[var(--color-surface)] px-2"><ImageIcon size={12} aria-hidden />{t('account.vision')}</span>}
          </div>
        </div>
      </div>
      {model.free ? (
        <p className="mt-3 rounded-[10px] bg-[var(--color-surface)] px-3 py-2 text-[12.5px] text-[var(--color-success)]">{t('account.freeHint')}</p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-[10px] bg-[var(--color-surface)]">
          <table className="w-full min-w-[26rem] text-[12px] text-[var(--color-fg-muted)]">
            <caption className="sr-only">{t('account.priceCaption', { model: model.label })}</caption>
            <thead>
              <tr className="text-[11px] text-[var(--color-fg-subtle)]">
                <th scope="col" className="px-3 py-1.5 text-left font-normal">{model.periods.length ? t('account.period') : t('account.unitPrice')}</th>
                <th scope="col" className="px-2 py-1.5 text-right font-normal">{t('account.input')}</th>
                <th scope="col" className="px-2 py-1.5 text-right font-normal">{t('account.output')}</th>
                <th scope="col" className="px-2 py-1.5 text-right font-normal">{t('account.cacheRead')}</th>
                <th scope="col" className="px-2 py-1.5 text-right font-normal">{t('account.cacheWrite')}</th>
              </tr>
            </thead>
            <tbody>
              {model.periods.map((period) => {
                const current = `${period.start}-${period.end}` === now
                return (
                  <tr key={`${period.start}-${period.end}`} className={cn(current && 'bg-[var(--color-accent-soft)] text-[var(--color-fg)]')}>
                    <th scope="row" className="px-3 py-1.5 text-left font-normal">
                      <span className="inline-flex items-center gap-1.5">
                        <Clock size={12} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
                        <span className="tabular-nums">{period.start}–{period.end}</span>
                        {period.label && <span className="text-[var(--color-fg-subtle)]">{period.label}</span>}
                        {current && <span className="rounded-full bg-[var(--color-accent)] px-1.5 text-[10.5px] leading-4 text-[var(--color-accent-fg)]">{t('account.now')}</span>}
                      </span>
                    </th>
                    <PriceCells price={period.price} />
                  </tr>
                )
              })}
              <tr className={cn(model.periods.length > 0 && !now && 'bg-[var(--color-accent-soft)] text-[var(--color-fg)]')}>
                <th scope="row" className="px-3 py-1.5 text-left font-normal">
                  <span className="inline-flex items-center gap-1.5">
                    {model.periods.length ? t('account.otherTimes') : t('account.perMillion')}
                    {model.periods.length > 0 && !now && <span className="rounded-full bg-[var(--color-accent)] px-1.5 text-[10.5px] leading-4 text-[var(--color-accent-fg)]">{t('account.now')}</span>}
                  </span>
                </th>
                <PriceCells price={model.base_price} />
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </li>
  )
}

/** Settings → models: the account's models with context windows and credit prices. */
export function AccountModels() {
  const { t } = useTranslation('work')
  const { catalog, loaded, failed } = useWorkAccount()
  const [retrying, setRetrying] = useState(false)
  const retry = () => {
    setRetrying(true)
    void import('@/lib/work-account').then((account) => account.syncWorkAccount()).catch(() => {}).finally(() => setRetrying(false))
  }
  const models = catalog?.models ?? []
  // Refresh prices whenever the panel opens.
  useEffect(() => { void import('@/lib/work-account').then((account) => account.activateWorkAccount()).catch(() => {}) }, [])
  const periods = models.some((model) => model.periods.length > 0 && !model.free)
  return (
    <div data-work-account-models>
      {!loaded && failed ? (
        <div role="status" data-work-account-failed className="flex items-center gap-3 rounded-[14px] bg-[var(--color-bg-muted)] px-3 py-2.5 text-[13px] text-[var(--color-fg-muted)]">
          <span className="min-w-0 flex-1">{t('account.failed')}</span>
          <Button size="xs" variant="ghost" loading={retrying} onClick={retry}>{t('account.retry')}</Button>
        </div>
      ) : !loaded ? (
        <p className="py-3 text-sm text-[var(--color-fg-subtle)]">{t('account.loading')}</p>
      ) : models.length === 0 ? (
        <div className="flex items-center gap-3 rounded-[14px] bg-[var(--color-bg-muted)] px-3 py-3 text-[13px] text-[var(--color-fg-muted)]">
          <Sparkles size={16} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />{t('account.empty')}
        </div>
      ) : (
        <>
          <ul className="grid gap-2">{models.map((model) => <AccountModelCard key={model.id} model={model} />)}</ul>
          <p className="mt-2 text-[12px] text-[var(--color-fg-subtle)]">
            {t('account.footnote')}{periods && catalog?.time_zone ? ` ${t('account.timeZone', { zone: catalog.time_zone })}` : ''}
          </p>
        </>
      )}
    </div>
  )
}
