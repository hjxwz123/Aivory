import i18n from '@/i18n'
import type { WorkApproval, WorkQuestion } from '@/lib/desktop-agent'
import { useAuth } from '@/store/auth'
import { isLocalDesktop, LOCAL_OWNER_ID } from '@/lib/desktop'
import { useReplyNotificationPreferences } from '@/store/reply-notification-preferences'

/**
 * System notifications for work mode: a task finished, failed or waits for
 * approval while the app is in the background. They follow the reply
 * notification setting and, like reply notifications, carry no task content.
 */
type WorkNotificationKind = 'done' | 'failed' | 'approval' | 'question'

interface WorkNotificationPayload {
  sessionId: string
  kind: WorkNotificationKind
  eventId: string
  title: string
  body: string
}

type DesktopWithWork = NonNullable<Window['aivoryDesktop']> & {
  showWorkNotification?: (payload: WorkNotificationPayload) => Promise<boolean>
}

const seenApprovals = new Set<string>()
let openTask: ((sessionId: string) => void) | null = null
let listening = false

function enabled(): boolean {
  const userId = useAuth.getState().user?.id ?? (isLocalDesktop() ? LOCAL_OWNER_ID : undefined)
  return Boolean(userId && useReplyNotificationPreferences.getState().accounts[userId] === true)
}

function notify(sessionId: string, kind: WorkNotificationKind, eventId: string) {
  const show = (window.aivoryDesktop as DesktopWithWork | undefined)?.showWorkNotification
  if (!show || !enabled()) return
  void show({
    sessionId,
    kind,
    eventId,
    title: i18n.t(`work:notifications.${kind}.title`),
    body: i18n.t(`work:notifications.${kind}.body`),
  }).catch(() => {})
}

export function notifyTaskFinished(sessionId: string, runId: string, status: 'done' | 'error' | 'aborted') {
  if (status === 'aborted') return
  notify(sessionId, status === 'error' ? 'failed' : 'done', runId)
}

/** Notifies once per approval request, the first time it is seen. */
export function notifyApprovals(sessionId: string, approvals: WorkApproval[] | undefined) {
  for (const { id } of approvals ?? []) {
    if (seenApprovals.has(id)) continue
    seenApprovals.add(id)
    if (seenApprovals.size > 256) seenApprovals.delete(seenApprovals.values().next().value!)
    notify(sessionId, 'approval', id)
  }
}

/** Notifies once per question the agent asks. */
export function notifyQuestions(sessionId: string, questions: WorkQuestion[] | undefined) {
  for (const { id } of questions ?? []) {
    if (seenApprovals.has(id)) continue
    seenApprovals.add(id)
    if (seenApprovals.size > 256) seenApprovals.delete(seenApprovals.values().next().value!)
    notify(sessionId, 'question', id)
  }
}

/** A click on a notification opens its task; `navigate` comes from the router. */
export function listenForWorkNotificationClicks(navigate: (sessionId: string) => void) {
  openTask = navigate
  if (listening) return
  listening = true
  window.addEventListener('aivory:desktop-work-notification', (event) => {
    const sessionId = (event as CustomEvent<{ sessionId?: unknown }>).detail?.sessionId
    if (typeof sessionId === 'string' && sessionId) openTask?.(sessionId)
  })
}
