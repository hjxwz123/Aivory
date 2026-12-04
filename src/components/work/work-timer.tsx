import { useTranslation } from 'react-i18next'
import { Clock } from '@/components/icons'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { clockDuration, useNow, workDuration } from './work-time'

/**
 * How long the agent has worked on the task. While a run is in progress the
 * total ticks live, with the current run's own time in the tooltip.
 */
export function WorkTimer({ workMs = 0, runStartedAt, className }: {
  workMs?: number
  runStartedAt?: number | null
  className?: string
}) {
  const { t } = useTranslation('work')
  const running = typeof runStartedAt === 'number'
  const now = useNow(running)
  const current = running ? Math.max(0, now - runStartedAt) : 0
  const total = workMs + current
  if (!running && total < 1_000) return null
  const tooltip = running
    ? `${t('timer.thisRun')} ${clockDuration(current)} · ${t('timer.total')} ${workDuration(t, total)}`
    : `${t('timer.total')} ${workDuration(t, total)}`
  return (
    <Tooltip content={tooltip}>
      <span role="timer" aria-label={tooltip} data-work-timer={running ? 'running' : 'idle'}
        className={cn('inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] tabular-nums',
          running ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'text-[var(--color-fg-muted)]', className)}>
        {running ? (
          <span aria-hidden className="relative inline-flex size-1.5">
            <span className="absolute inset-0 animate-ping rounded-full bg-[var(--color-accent)] opacity-60 motion-reduce:hidden" />
            <span className="relative size-1.5 rounded-full bg-[var(--color-accent)]" />
          </span>
        ) : <Clock size={12} aria-hidden />}
        {running ? clockDuration(total) : workDuration(t, total)}
      </span>
    </Tooltip>
  )
}
