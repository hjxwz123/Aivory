import { useEffect, useState } from 'react'
import { Info, ListChecks, RefreshCw } from '@/components/icons'
import { useTranslation } from 'react-i18next'
import { authApi } from '@/api'
import type { ApiPersonalUsageRecord } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Pagination } from '@/components/ui/pagination'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Skeleton } from '@/components/ui/skeleton'
import { WorkUsageRecords } from './WorkUsageRecords'

const PAGE_SIZE = 20
const ROUTING = new Set(['task.router', 'task.tool_route', 'task.search_queries', 'task.image_intent'])

/** Folds the backend's fine-grained purposes into a few user-facing kinds. */
function usagePurposeKind(purpose: string): string {
  if (ROUTING.has(purpose)) return 'routing'
  switch (purpose) {
    case 'chat': return 'chat'
    case 'image': return 'image'
    case 'embedding': return 'embedding'
    case 'audio.transcription': return 'audio'
    case 'ppt': return 'ppt'
    case 'verify': return 'verify'
    case 'task.title': return 'title'
    case 'task.compact':
    case 'task.downgrade': return 'context'
    case 'task.moderation': return 'moderation'
    case 'task.vision_caption': return 'vision'
    case 'task.image_prompt': return 'imagePrompt'
  }
  if (purpose.startsWith('task.memory')) return 'memory'
  if (purpose.startsWith('task.rag')) return 'documents'
  if (purpose.startsWith('task.research')) return 'research'
  return 'other'
}

export function UsageRecords({ className, timeZone }: { className: string; timeZone?: string }) {
  const { t, i18n } = useTranslation(['usage', 'common'])
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [kind, setKind] = useState<'chat' | 'work'>('chat')
  const [result, setResult] = useState<{ key: string; records: ApiPersonalUsageRecord[]; total: number }>()
  const [failedKey, setFailedKey] = useState('')
  const key = `${page}:${reload}`

  useEffect(() => {
    const abort = new AbortController()
    void authApi.usageRecords(PAGE_SIZE, (page - 1) * PAGE_SIZE, abort.signal).then((response) => {
      if (abort.signal.aborted) return
      // Rows can be pruned while paging; step back instead of showing a blank page.
      if (response.records.length === 0 && page > 1 && response.total > 0) {
        setPage(Math.max(1, Math.ceil(response.total / PAGE_SIZE)))
        return
      }
      setResult({ key: `${page}:${reload}`, records: response.records, total: response.total })
      setFailedKey('')
    }).catch(() => {
      if (!abort.signal.aborted) setFailedKey(`${page}:${reload}`)
    })
    return () => abort.abort()
  }, [page, reload])

  const locale = i18n.resolvedLanguage
  const formatTime = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short', timeZone })
  const formatCredits = new Intl.NumberFormat(locale, { maximumFractionDigits: 4 })
  const loading = result?.key !== key && failedKey !== key
  const records = result?.records ?? []
  const pageCount = Math.max(1, Math.ceil((result?.total ?? 0) / PAGE_SIZE))

  // Hidden background models and removed models both read as a plain dash.
  const modelText = (record: ApiPersonalUsageRecord) => record.model_name || t('usage:records.none')
  const conversationText = (record: ApiPersonalUsageRecord) =>
    record.conversation_state === 'private'
      ? t('usage:records.privateConversation')
      : record.conversation_state === 'deleted'
        ? t('usage:records.deletedConversation')
        : record.conversation_title || t('usage:records.none')
  const purposeText = (record: ApiPersonalUsageRecord) => t(`usage:purposes.${usagePurposeKind(record.purpose)}`)
  const creditsText = (record: ApiPersonalUsageRecord) => formatCredits.format(record.credits)
  const muted = (value: boolean) => (value ? 'text-[var(--color-fg-subtle)]' : '')

  return (
    <section className={className} aria-labelledby="usage-records-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="usage-card-icon" aria-hidden><ListChecks size={16} /></span>
          <div className="min-w-0">
            <h2 id="usage-records-heading" className="text-[15px] font-semibold leading-tight">{t('usage:records.title')}</h2>
            <p className="mt-0.5 flex items-center gap-1 text-xs text-[var(--color-fg-muted)]">
              <Info size={12} className="shrink-0" aria-hidden />
              {kind === 'work' ? t('usage:work.note') : t('usage:records.note')}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <SegmentedControl<'chat' | 'work'>
            compact
            label={t('usage:work.kind')}
            value={kind}
            onChange={setKind}
            options={[{ value: 'chat', label: t('usage:work.kinds.chat') }, { value: 'work', label: t('usage:work.kinds.work') }]}
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('common:actions.retry')}
            title={t('common:actions.retry')}
            disabled={loading && kind === 'chat'}
            onClick={() => setReload((value) => value + 1)}
          >
            <RefreshCw size={15} className={loading && kind === 'chat' ? 'animate-spin' : undefined} />
          </Button>
        </div>
      </div>

      {kind === 'work' ? (
        <WorkUsageRecords timeZone={timeZone} reload={reload} />
      ) : failedKey === key ? (
        <div role="alert" className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-[var(--color-bg-muted)] px-3 py-2.5">
          <p className="text-sm text-[var(--color-fg-muted)]">{t('usage:records.loadError')}</p>
          <Button variant="secondary" size="sm" onClick={() => setReload((value) => value + 1)}>{t('common:actions.tryAgain')}</Button>
        </div>
      ) : loading && !result ? (
        <div className="mt-4 grid gap-2" aria-busy>
          {Array.from({ length: 5 }, (_, index) => <Skeleton key={index} shape="line" className="h-9 w-full" />)}
        </div>
      ) : records.length === 0 ? (
        <p className="mt-4 rounded-[10px] bg-[var(--color-bg-muted)] px-3 py-6 text-center text-sm text-[var(--color-fg-muted)]">{t('usage:records.empty')}</p>
      ) : (
        <div className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'} aria-busy={loading}>
          {/* Same quiet table as payment history: fills, not rules, separate rows. */}
          <div className="mt-4 hidden overflow-hidden rounded-[10px] sm:block">
            <table className="quiet-table w-full table-fixed border-collapse text-[13px]">
              <thead>
                <tr className="text-left text-xs text-[var(--color-fg-subtle)]">
                  <th scope="col" className="w-[9.5rem] px-3 py-2 font-medium">{t('usage:records.time')}</th>
                  <th scope="col" className="w-[8rem] px-3 py-2 font-medium">{t('usage:records.purpose')}</th>
                  <th scope="col" className="w-[24%] px-3 py-2 font-medium">{t('usage:records.model')}</th>
                  <th scope="col" className="px-3 py-2 font-medium">{t('usage:records.conversation')}</th>
                  <th scope="col" className="w-[6.5rem] px-3 py-2 text-right font-medium">{t('usage:records.credits')}</th>
                </tr>
              </thead>
              <tbody>
                {records.map((record) => (
                  <tr key={record.id}>
                    <td className="px-3 py-2.5 tabular-nums text-[var(--color-fg-muted)]">{formatTime.format(record.created_at * 1000)}</td>
                    <td className="truncate px-3 py-2.5">{purposeText(record)}</td>
                    <td className={`truncate px-3 py-2.5 ${muted(!record.model_name)}`} title={record.model_name || undefined}>
                      {modelText(record)}
                    </td>
                    <td className={`truncate px-3 py-2.5 ${muted(Boolean(record.conversation_state) || !record.conversation_title)}`} title={conversationText(record)}>
                      {conversationText(record)}
                    </td>
                    <td className={`px-3 py-2.5 text-right font-medium tabular-nums ${muted(record.credits === 0)}`}>{creditsText(record)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="quiet-list -mx-2 mt-3 sm:hidden">
            {records.map((record) => (
              <li key={record.id} className="px-2 py-2.5">
                <div className="flex items-baseline justify-between gap-3 text-[13px]">
                  <span className="min-w-0 truncate font-medium">{purposeText(record)}</span>
                  <span className={`shrink-0 font-medium tabular-nums ${muted(record.credits === 0)}`}>
                    {t('usage:creditValue', { value: creditsText(record) })}
                  </span>
                </div>
                <p className="mt-1 truncate text-xs text-[var(--color-fg-muted)]">
                  {[record.model_name, conversationText(record)].filter(Boolean).join(' · ')}
                </p>
                <p className="mt-0.5 text-[11px] tabular-nums text-[var(--color-fg-subtle)]">{formatTime.format(record.created_at * 1000)}</p>
              </li>
            ))}
          </ul>

          <Pagination page={page} pageCount={pageCount} onPage={setPage} />
        </div>
      )}
    </section>
  )
}
