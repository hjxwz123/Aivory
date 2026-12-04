import { useEffect, useState } from 'react'
import type { TFunction } from 'i18next'

/** Re-renders every second while `active`, returning the current time. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

/** 0:42, 12:05, 1:02:09 — for a timer that ticks. */
export function clockDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1_000))
  const hours = Math.floor(total / 3_600)
  const minutes = Math.floor((total % 3_600) / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`
}

/** "3 分 12 秒", "1 小时 5 分" — for a total at rest. */
export function workDuration(t: TFunction<'work'>, ms: number): string {
  const total = Math.max(0, Math.round(ms / 1_000))
  const hours = Math.floor(total / 3_600)
  const minutes = Math.floor((total % 3_600) / 60)
  const seconds = total % 60
  if (hours) return t('timer.hours', { hours, minutes })
  if (minutes) return t('timer.minutes', { minutes, seconds })
  return t('timer.seconds', { seconds })
}
