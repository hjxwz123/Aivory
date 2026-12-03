/**
 * AnnouncementPopup — the global notice (§ announcement) shown to users on load.
 *
 * Config comes from GET /api/announcement. An image makes it an image
 * announcement (image left, text right); without one it uses the standard dialog.
 * A plain-text title is shown above the sanitized HTML body, defaulting to
 * the localized announcement title when unset. When the admin allows
 * remembered dismissals, the footer offers a dedicated action that hides only
 * this version on future visits; a newly updated announcement appears again.
 * Mandatory announcements lock every dismissal path for five seconds.
 *
 * Held back until the mandatory flows (set-password, onboarding wizard) are done
 * so dialogs never stack.
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Clock3 } from '@/components/icons'
import { serverOrigin } from '@/lib/server-url'
import { authApi } from '@/api'
import { useAuth } from '@/store/auth'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { sanitizeHtml } from '@/lib/markdown'
import { cn } from '@/lib/utils'
import { acquireStartupDialog } from '@/lib/startup-dialog-queue'

interface AnnouncementData {
  title: string
  body: string
  image_url: string
  remember_dismiss: boolean
  require_read: boolean
  updated_at: number
  button_text: string
  button_url: string
}

const DISMISS_KEY = 'aivory.announcement.dismissed'
const REQUIRED_READ_SECONDS = 5
const DIALOG_EXIT_MS = 180

export function AnnouncementPopup() {
  const { t } = useTranslation('common')
  const user = useAuth((s) => s.user)
  const status = useAuth((s) => s.status)
  const onboarded = Boolean((user?.settings as Record<string, unknown> | undefined)?.onboarded)
  // Don't compete with the set-password gate or the onboarding wizard.
  const eligible = status === 'authenticated' && Boolean(user) && user?.has_password !== false && onboarded

  const [data, setData] = useState<AnnouncementData | null>(null)
  const [open, setOpen] = useState(false)
  const [unlockAt, setUnlockAt] = useState<number | null>(null)
  const [secondsRemaining, setSecondsRemaining] = useState(0)
  const releaseRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!eligible) return
    let cancelled = false
    authApi
      .announcement()
      .then((a) => {
        if (cancelled || !a.enabled) return
        if (!a.title?.trim() && !a.body?.trim() && !a.image_url?.trim()) return
        if (a.remember_dismiss) {
          const dismissed = localStorage.getItem(DISMISS_KEY)
          if (dismissed && Number(dismissed) === a.updated_at) return
        }
        const requireRead = Boolean(a.require_read)
        const nextData = {
          title: a.title ?? '',
          body: a.body ?? '',
          image_url: a.image_url ?? '',
          remember_dismiss: a.remember_dismiss,
          require_read: requireRead,
          updated_at: a.updated_at,
          button_text: a.button_text ?? '',
          button_url: a.button_url ?? '',
        }
        void acquireStartupDialog().then((release) => {
          if (cancelled) {
            release()
            return
          }
          releaseRef.current = release
          setData(nextData)
          setSecondsRemaining(requireRead ? REQUIRED_READ_SECONDS : 0)
          setUnlockAt(requireRead ? Date.now() + REQUIRED_READ_SECONDS * 1000 : null)
          setOpen(true)
        })
      })
      .catch(() => {
        /* a missing/blocked announcement just shows nothing */
      })
    return () => {
      cancelled = true
    }
  }, [eligible])

  useEffect(() => () => {
    releaseRef.current?.()
    releaseRef.current = null
  }, [])

  useEffect(() => {
    if (eligible) return
    setOpen(false)
    setData(null)
    releaseRef.current?.()
    releaseRef.current = null
  }, [eligible])

  useEffect(() => {
    if (!open || unlockAt === null) return

    const updateCountdown = () => {
      setSecondsRemaining(Math.max(0, Math.ceil((unlockAt - Date.now()) / 1000)))
    }
    updateCountdown()
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((unlockAt - Date.now()) / 1000))
      setSecondsRemaining(remaining)
      if (remaining === 0) window.clearInterval(timer)
    }, 250)
    return () => window.clearInterval(timer)
  }, [open, unlockAt])

  function close() {
    setOpen(false)
    const release = releaseRef.current
    releaseRef.current = null
    window.setTimeout(() => release?.(), DIALOG_EXIT_MS)
  }

  function dismissVersion() {
    if (data?.remember_dismiss) {
      try {
        localStorage.setItem(DISMISS_KEY, String(data.updated_at))
      } catch {
        /* ignore quota / privacy-mode errors */
      }
    }
    close()
  }

  if (!data) return null
  const hasImage = Boolean(data.image_url.trim())
  const title = data.title.trim()
  const closeLocked = data.require_read && secondsRemaining > 0

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !closeLocked) close() }}>
      <DialogContent
        size={hasImage ? 'xl' : 'md'}
        aria-describedby={undefined}
        closeDisabled={closeLocked}
        onEscapeKeyDown={(event) => {
          if (closeLocked) event.preventDefault()
        }}
        onInteractOutside={(event) => {
          if (closeLocked) event.preventDefault()
        }}
        className="overflow-hidden p-0"
      >
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          {hasImage ? (
            <div className="shrink-0 bg-[var(--color-bg-muted)] sm:w-[42%]">
              <img src={data.image_url} alt="" className="h-48 w-full object-cover sm:h-full" draggable={false} />
            </div>
          ) : null}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <DialogHeader>
              <DialogTitle className="break-words pr-10">
                {title || t('popupMessage.title')}
              </DialogTitle>
            </DialogHeader>
            <DialogBody className="min-w-0 overflow-x-hidden">
              {data.body.trim() ? (
                <div
                  className={cn(
                    'text-[14.5px] leading-relaxed text-[var(--color-fg)]',
                    // Themed styling for the admin's HTML body.
                    'prose-announcement break-words',
                    '[&_h1]:font-serif [&_h1]:text-xl [&_h1]:tracking-tight [&_h1]:mb-2',
                    '[&_h2]:font-serif [&_h2]:text-lg [&_h2]:tracking-tight [&_h2]:mt-4 [&_h2]:mb-1.5',
                    '[&_p]:my-2 [&_a]:text-[var(--color-accent)] [&_a]:underline [&_a]:underline-offset-2',
                    '[&_strong]:font-semibold [&_em]:italic',
                    '[&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:my-2 [&_li]:my-1',
                    '[&_img]:rounded-[10px] [&_img]:my-2 [&_hr]:my-4 [&_hr]:border-[var(--color-divider)]',
                    '[&_code]:font-mono [&_code]:text-[13px] [&_code]:bg-[var(--color-bg-muted)] [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded-[5px]',
                  )}
                  dangerouslySetInnerHTML={{ __html: sanitizeHtml(data.body) }}
                />
              ) : null}
            </DialogBody>
            <DialogFooter className="flex-wrap">
              {closeLocked ? (
                <span
                  className="flex min-h-8 items-center gap-1.5 text-[12.5px] text-[var(--color-fg-muted)] sm:mr-auto"
                  role="status"
                  aria-live="polite"
                >
                  <Clock3 size={14} aria-hidden className="shrink-0" />
                  {t('announcement.requiredCountdown', { count: secondsRemaining })}
                </span>
              ) : null}
              <Button
                variant="primary"
                disabled={closeLocked}
                onClick={() => {
                  if (data.button_url) {
                    try {
                      const url = new URL(data.button_url, serverOrigin())
                      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) window.open(url.href, '_blank', 'noopener,noreferrer')
                    } catch { /* A malformed legacy URL falls back to closing. */ }
                  }
                  close()
                }}
              >
                {data.button_text || t('actions.close')}
              </Button>
              {data.remember_dismiss ? (
                <Button variant="secondary" disabled={closeLocked} onClick={dismissVersion}>
                  {t('announcement.dontShowAgain', { defaultValue: "Don't show this again" })}
                </Button>
              ) : null}
            </DialogFooter>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
