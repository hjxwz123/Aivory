import { useEffect, useState } from 'react'
import { CalendarCheck, Check, ChevronLeft, ChevronRight } from '@/components/icons'
import { useTranslation } from 'react-i18next'
import { authApi } from '@/api'
import type { ApiDailyCheckin } from '@/api/types'
import { Button } from '@/components/ui/button'
import { CelebrationDialog } from '@/components/ui/celebration-dialog'

const isoDate = (date: Date) => date.toISOString().slice(0, 10)
const civilDate = (date: string) => new Date(`${date}T00:00:00Z`)

export function CheckinCalendar({ today, firstDate, enabled, claim, pending, celebrate, onCelebrateClose, onClaim, className }: {
  today: string
  firstDate?: string
  enabled: boolean
  claim: ApiDailyCheckin | null
  pending: boolean
  /** True right after a claim that awarded credits: shows the celebration. */
  celebrate: boolean
  onCelebrateClose: () => void
  onClaim: () => void
  className: string
}) {
  const { t, i18n } = useTranslation(['usage', 'common'])
  const [viewMonth, setViewMonth] = useState('')
  const [history, setHistory] = useState<{ month: string; claims: ApiDailyCheckin[] }>()
  const [failedMonth, setFailedMonth] = useState('')
  const [reload, setReload] = useState(0)
  const currentMonth = today.slice(0, 7)
  const month = viewMonth && viewMonth < currentMonth ? viewMonth : currentMonth
  const firstMonth = firstDate?.slice(0, 7) || currentMonth

  useEffect(() => {
    const abort = new AbortController()
    void authApi.checkinHistory(month, abort.signal).then((claims) => {
      if (!abort.signal.aborted) {
        setHistory({ month, claims })
        setFailedMonth('')
      }
    }).catch(() => {
      if (!abort.signal.aborted) setFailedMonth(month)
    })
    return () => abort.abort()
  }, [month, reload])

  const locale = i18n.resolvedLanguage
  const formatMonth = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const formatDate = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' })
  const formatWeekday = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' })
  const formatNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
  const start = civilDate(`${month}-01`)
  const year = start.getUTCFullYear(), monthIndex = start.getUTCMonth()
  const offset = (start.getUTCDay() + 6) % 7
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
  const claims = new Map(history?.month === month ? history.claims.map((entry) => [entry.date, entry]) : [])
  if (claim && claim.date.startsWith(month)) claims.set(claim.date, claim)
  const isLoading = history?.month !== month && failedMonth !== month
  const changeMonth = (step: number) => {
    const next = isoDate(new Date(Date.UTC(year, monthIndex + step, 1))).slice(0, 7)
    setViewMonth(next === currentMonth ? '' : next)
  }
  const rewardText = (entry: ApiDailyCheckin) => t('usage:reward', {
    value: formatNumber.format(entry.credits), pool: t(entry.expires_at ? 'usage:timedPool' : 'usage:permanentPool'),
  })
  const canClaim = enabled && !claim

  return (
    <section className={`${className} usage-checkin flex flex-col`} aria-labelledby="daily-checkin-heading">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="usage-card-icon" aria-hidden><CalendarCheck size={16} /></span>
          <div className="min-w-0">
            <h2 id="daily-checkin-heading" className="text-[15px] font-semibold leading-tight">{t('usage:checkin')}</h2>
            <p className="mt-0.5 text-xs tabular-nums text-[var(--color-fg-muted)]" aria-live="polite">
              {isLoading ? ' ' : t('usage:monthCount', { count: claims.size })}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" aria-label={t('usage:previousMonth')} disabled={month <= firstMonth} onClick={() => changeMonth(-1)}><ChevronLeft size={16} /></Button>
          <span className="min-w-24 text-center text-sm font-medium tabular-nums" aria-live="polite">{formatMonth.format(start)}</span>
          <Button variant="ghost" size="icon" aria-label={t('usage:nextMonth')} disabled={month >= currentMonth} onClick={() => changeMonth(1)}><ChevronRight size={16} /></Button>
        </div>
      </div>

      <div className="usage-checkin-grid" aria-busy={isLoading}>
        {Array.from({ length: 7 }, (_, i) => (
          <span key={i} className="usage-checkin-weekday" aria-hidden>{formatWeekday.format(new Date(Date.UTC(2024, 0, i + 1)))}</span>
        ))}
        {Array.from({ length: offset }, (_, i) => <span key={`blank-${i}`} aria-hidden />)}
        {Array.from({ length: lastDay }, (_, i) => {
          const date = `${month}-${String(i + 1).padStart(2, '0')}`
          const receipt = claims.get(date)
          const isToday = date === today
          const state = receipt ? 'claimed' : isToday && canClaim ? 'claimable' : date > today ? 'future' : 'missed'
          const label = [
            formatDate.format(civilDate(date)),
            receipt ? rewardText(receipt) : state === 'claimable' ? t(pending ? 'usage:claiming' : 'usage:claim') : '',
          ].filter(Boolean).join(' · ')
          const content = (
            <>
              <span className="usage-checkin-number">{i + 1}</span>
              {receipt ? <Check className="usage-checkin-check" size={12} strokeWidth={3} aria-hidden /> : null}
              {state === 'claimable' ? (
                pending
                  ? <span className="usage-checkin-spinner" aria-hidden />
                  : <span className="usage-checkin-cta" aria-hidden>{t('usage:tapToClaim')}</span>
              ) : null}
            </>
          )
          return state === 'claimable' ? (
            <button
              key={date}
              type="button"
              className="usage-checkin-day"
              data-state={state}
              data-today="true"
              aria-label={label}
              title={label}
              aria-current="date"
              aria-busy={pending}
              disabled={pending}
              onClick={onClaim}
            >{content}</button>
          ) : (
            <span
              key={date}
              className="usage-checkin-day"
              data-state={state}
              data-today={isToday ? 'true' : undefined}
              role="img"
              aria-label={label}
              title={label}
              aria-current={isToday ? 'date' : undefined}
            >{content}</span>
          )
        })}
      </div>

      {failedMonth === month ? (
        <div role="alert" className="mt-3 flex items-center gap-2 text-xs text-[var(--color-fg-muted)]">
          {t('usage:historyLoadError')}
          <Button variant="ghost" size="sm" onClick={() => { setFailedMonth(''); setReload((value) => value + 1) }}>{t('common:actions.tryAgain')}</Button>
        </div>
      ) : null}

      <CelebrationDialog
        open={celebrate && Boolean(claim)}
        onOpenChange={(open) => !open && onCelebrateClose()}
        icon={<CalendarCheck aria-hidden />}
        title={t('usage:checkinSuccess')}
        highlight={claim ? `+${formatNumber.format(claim.credits)}` : ''}
        highlightLabel={claim ? t(claim.expires_at ? 'usage:timedPool' : 'usage:permanentPool') : undefined}
        description={t('usage:monthCount', { count: month === currentMonth ? Math.max(claims.size, 1) : 1 })}
        actionLabel={t('common:actions.awesome')}
      />
    </section>
  )
}
