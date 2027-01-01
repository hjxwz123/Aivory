import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Pagination } from '@/components/ui/pagination'
import { Skeleton } from '@/components/ui/skeleton'
import { listMyWorkUsage, type ApiWorkUsage, type ApiWorkUsagePage } from '@/api/work-models'
import { formatWorkCredits } from '@/lib/work-account-state'

const PAGE_SIZE = 20

/** A member's own work-mode (desktop agent) requests on account models. */
export function WorkUsageRecords({ timeZone, reload }: { timeZone?: string; reload: number }) {
  const { t, i18n } = useTranslation(['usage', 'common'])
  const [page, setPage] = useState(1)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<{ key: string; data: ApiWorkUsagePage }>()
  const [failedKey, setFailedKey] = useState('')
  const key = `${page}:${reload}:${retry}`

  useEffect(() => {
    let current = true
    void listMyWorkUsage({ page, page_size: PAGE_SIZE }).then((data) => {
      if (!current) return
      if (data.records.length === 0 && page > 1 && data.total > 0) {
        setPage(Math.max(1, Math.ceil(data.total / PAGE_SIZE)))
        return
      }
      setResult({ key: `${page}:${reload}:${retry}`, data })
      setFailedKey('')
    }).catch(() => { if (current) setFailedKey(`${page}:${reload}:${retry}`) })
    return () => { current = false }
  }, [page, reload, retry])

  const locale = i18n.resolvedLanguage
  const formatTime = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short', timeZone })
  const number = new Intl.NumberFormat(locale)
  const loading = result?.key !== key && failedKey !== key
  const data = result?.data
  const records = data?.records ?? []
  const totals = data?.totals
  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE))
  const tokens = (record: ApiWorkUsage) => t('usage:work.tokens', {
    input: number.format(record.input_tokens + record.cache_read_tokens + record.cache_write_tokens), output: number.format(record.output_tokens),
  })
  const status = (record: ApiWorkUsage) => record.status === 'ok' ? null : (
    <span className={record.status === 'error' ? 'text-[var(--color-danger)]' : 'text-[var(--color-fg-subtle)]'}>{t(`usage:work.status.${record.status}`)}</span>
  )

  if (failedKey === key) {
    return (
      <div role="alert" className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-[var(--color-bg-muted)] px-3 py-2.5">
        <p className="text-sm text-[var(--color-fg-muted)]">{t('usage:records.loadError')}</p>
        <Button variant="secondary" size="sm" onClick={() => setRetry((value) => value + 1)}>{t('common:actions.tryAgain')}</Button>
      </div>
    )
  }
  if (loading && !result) {
    return <div className="mt-4 grid gap-2" aria-busy>{Array.from({ length: 4 }, (_, index) => <Skeleton key={index} shape="line" className="h-9 w-full" />)}</div>
  }
  if (records.length === 0) {
    return <p className="mt-4 rounded-[10px] bg-[var(--color-bg-muted)] px-3 py-6 text-center text-sm text-[var(--color-fg-muted)]" data-work-usage-empty>{t('usage:work.empty')}</p>
  }

  return (
    <div className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'} aria-busy={loading} data-work-usage>
      {totals && (
        <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {([
            ['requests', number.format(totals.requests)],
            ['input', number.format(totals.input_tokens + totals.cache_read_tokens + totals.cache_write_tokens)],
            ['output', number.format(totals.output_tokens)],
            ['credits', formatWorkCredits(totals.credits)],
          ] as const).map(([label, value]) => (
            <div key={label} className="min-w-0 rounded-[10px] bg-[var(--color-bg-muted)] px-3 py-2.5">
              <dt className="truncate text-[11.5px] text-[var(--color-fg-subtle)]">{t(`usage:work.totals.${label}`)}</dt>
              <dd className="mt-0.5 truncate text-[15px] font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {/* Same quiet table as payment history: fills, not rules, separate rows. */}
      <div className="mt-4 hidden overflow-hidden rounded-[10px] md:block">
      <table className="quiet-table w-full table-fixed border-collapse text-[13px]">
        <thead>
          <tr className="text-left text-xs text-[var(--color-fg-subtle)]">
            <th scope="col" className="w-[19%] px-3 py-2 font-medium xl:w-[9.5rem]">{t('usage:records.time')}</th>
            <th scope="col" className="px-3 py-2 font-medium">{t('usage:work.taskTitle')}</th>
            <th scope="col" className="w-[19%] px-3 py-2 font-medium">{t('usage:records.model')}</th>
            <th scope="col" className="w-[22%] px-3 py-2 font-medium xl:w-[13rem]">{t('usage:work.tokensHeader')}</th>
            <th scope="col" className="w-[13%] px-3 py-2 text-right font-medium xl:w-[6.5rem]">{t('usage:records.credits')}</th>
          </tr>
        </thead>
        <tbody>
          {records.map((record) => (
            <tr key={record.id}>
              <td className="px-3 py-2.5 tabular-nums text-[var(--color-fg-muted)]">{formatTime.format(record.created_at * 1000)}</td>
              <td className="px-3 py-2.5 [overflow-wrap:anywhere]">
                {record.work_session_title || <span className="text-[var(--color-fg-subtle)]">{t('usage:records.none')}</span>}
              </td>
              <td className="truncate px-3 py-2.5" title={record.model}>
                {record.model_label || record.model}
                {record.period ? <span className="ml-1.5 text-[11.5px] text-[var(--color-accent)]">{record.period}</span> : null}
                {status(record) ? <span className="ml-1.5 text-[11.5px]">{status(record)}</span> : null}
              </td>
              <td className="truncate px-3 py-2.5 tabular-nums text-[var(--color-fg-muted)]">
                {tokens(record)}{record.estimated ? <span className="text-[var(--color-fg-subtle)]"> · {t('usage:work.estimated')}</span> : null}
              </td>
              <td className={`px-3 py-2.5 text-right font-medium tabular-nums ${record.credits === 0 ? 'text-[var(--color-fg-subtle)]' : ''}`}>{formatWorkCredits(record.credits)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <ul className="quiet-list -mx-2 mt-3 md:hidden">
        {records.map((record) => (
          <li key={record.id} className="px-2 py-2.5">
            <div className="flex items-baseline justify-between gap-3 text-[13px]">
              <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{record.work_session_title || record.model_label || record.model}</span>
              <span className="shrink-0 font-medium tabular-nums">{t('usage:creditValue', { value: formatWorkCredits(record.credits) })}</span>
            </div>
            {record.work_session_title && <p className="mt-1 truncate text-xs text-[var(--color-fg-muted)]">{record.model_label || record.model}</p>}
            <p className="mt-1 truncate text-xs tabular-nums text-[var(--color-fg-muted)]">{tokens(record)}{status(record) ? <> · {status(record)}</> : null}</p>
            <p className="mt-0.5 text-[11px] tabular-nums text-[var(--color-fg-subtle)]">{formatTime.format(record.created_at * 1000)}</p>
          </li>
        ))}
      </ul>
      <Pagination page={page} pageCount={pageCount} onPage={setPage} />
    </div>
  )
}
