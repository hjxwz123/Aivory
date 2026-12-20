import { useEffect } from 'react'
import { apiUrl } from '@/api/client'

/** How often desktop work mode checks that the server can still be reached. */
export const WORK_CONNECTIVITY_INTERVAL_MS = 15_000

/**
 * Desktop work mode (with a server) runs its tasks on this computer and keeps
 * no connection to the server open, unlike chat with its live event stream.
 * The desktop shell shows its "no network connection" page when a request to
 * the server fails at the network level (desktop/local-web.cjs, onFailure) or
 * when the system reports the network gone; with no requests, a lost network
 * went unnoticed in work mode. A small request every 15 seconds while the
 * window is visible gives work mode the same signal chat gets.
 *
 * The request is never aborted on a timer: an aborted request does not count
 * as a failure in the shell, so a stalled connection is left to fail on its
 * own. Server errors (5xx) are answers, not a lost network, and change nothing.
 */
export function useWorkConnectivityCheck(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    let controller: AbortController | null = null
    const check = () => {
      if (controller || document.visibilityState === 'hidden') return
      const current = new AbortController()
      controller = current
      void fetch(apiUrl('/health'), { cache: 'no-store', credentials: 'omit', signal: current.signal })
        .catch(() => undefined)
        .finally(() => { if (controller === current) controller = null })
    }
    const timer = window.setInterval(check, WORK_CONNECTIVITY_INTERVAL_MS)
    const onVisibility = () => { if (document.visibilityState === 'visible') check() }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('online', check)
    return () => {
      window.clearInterval(timer)
      controller?.abort()
      controller = null
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('online', check)
    }
  }, [enabled])
}
