import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ShieldCheck } from '@/components/icons'
import { authApi, ApiError } from '@/api'
import { useAuth } from '@/store/auth'
import { toast } from '@/hooks/use-toast'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'

/**
 * SetPasswordGate — a mandatory, non-dismissable dialog shown to accounts that
 * have no password (created via a third-party / OAuth login). It blocks the app
 * until the user chooses a password, so that password-gated actions (change
 * password, delete account, direct sign-in) actually work for them. The wizard
 * (WelcomeCard) is held back until this is cleared, so the two never stack.
 */
export function SetPasswordGate() {
  const { t } = useTranslation(['welcome', 'common'])
  const user = useAuth((s) => s.user)
  const status = useAuth((s) => s.status)
  const setUser = useAuth((s) => s.setUser)
  const authPolicy = useAuth((s) => s.authPolicy)

  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [saving, setSaving] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  const passwordPolicy = user?.oauth_initial_password_policy ?? authPolicy.oauth_initial_password_policy
  const open = status === 'authenticated' && user?.has_password === false && passwordPolicy === 'required'

  async function submit() {
    if (next.length < 8) {
      toast.error(t('welcome:setPassword.tooShort'))
      return
    }
    if (next !== confirm) {
      toast.error(t('welcome:setPassword.mismatch'))
      return
    }
    setSaving(true)
    try {
      await authApi.setPassword(next)
      if (user) setUser({ ...user, has_password: true })
      toast.success(t('welcome:setPassword.saved'))
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('welcome:setPassword.failed'))
    } finally {
      setSaving(false)
    }
  }

  if (!open) return null

  return (
    // Mandatory: ignore every dismissal path (overlay, Esc, close button) so the
    // user can only leave by setting a password.
    <Dialog open onOpenChange={() => {}}>
      <DialogContent
        ref={dialogRef}
        size="md"
        scrollMode="body"
        showClose={false}
        data-password-gate
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          const compact = window.matchMedia('(max-width: 639px), (pointer: coarse), (max-height: 520px)').matches
          if (compact) dialogRef.current?.focus({ preventScroll: true })
          else passwordRef.current?.focus({ preventScroll: true })
        }}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        className="p-0 overflow-hidden"
      >
        <form
          data-slot="dialog-form"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <DialogBody className="px-6 pb-5 pt-8 sm:px-8">
            <div className="pb-2">
              <span className="inline-flex items-center justify-center size-11 rounded-[12px] bg-[var(--color-bg-muted)] text-[var(--color-secondary)]">
                <ShieldCheck size={20} aria-hidden />
              </span>
              <DialogTitle className="mt-5">
                {t('welcome:setPassword.title')}
              </DialogTitle>
              <DialogDescription className="mt-2 text-sm leading-relaxed text-[var(--color-fg-muted)]">
                {t('welcome:setPassword.subtitle')}
              </DialogDescription>
            </div>

            <div className="pt-5 flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="set-pw-new">{t('welcome:setPassword.newLabel')}</Label>
                <Input
                  ref={passwordRef}
                  id="set-pw-new"
                  type="password"
                  autoComplete="new-password"
                  className="max-sm:text-base"
                  value={next}
                  onChange={(e) => setNext(e.target.value)}
                />
                <p className="text-[12px] text-[var(--color-fg-subtle)]">{t('welcome:setPassword.hint')}</p>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="set-pw-confirm">{t('welcome:setPassword.confirmLabel')}</Label>
                <Input
                  id="set-pw-confirm"
                  type="password"
                  autoComplete="new-password"
                  className="max-sm:text-base"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
              </div>
            </div>
          </DialogBody>

          <DialogFooter className="px-6 sm:px-8">
            <Button
              type="submit"
              className="w-full min-h-11 whitespace-normal break-words py-2 text-center"
              loading={saving}
              disabled={next.length < 8 || confirm.length < 8}
            >
              {t('welcome:setPassword.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
