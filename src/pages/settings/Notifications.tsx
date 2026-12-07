import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SettingsRow, SettingsSection } from './SettingsLayout'
import { SettingsPageHeader } from '@/components/settings/settings-section'
import { Switch } from '@/components/ui/switch'
import { useAuth } from '@/store/auth'
import { useReplyNotificationPreferences } from '@/store/reply-notification-preferences'
import { replyNotificationPermission, type ReplyNotificationPermission } from '@/lib/reply-notifications'
import { isLocalDesktop, LOCAL_OWNER_ID } from '@/lib/desktop'

/** Whose preference this is: the signed-in account, or this computer in local use. */
const ownerId = (accountId: string | undefined) => accountId ?? (isLocalDesktop() ? LOCAL_OWNER_ID : undefined)

export default function Notifications() {
  const { t } = useTranslation('settings')
  const userId = ownerId(useAuth((state) => state.user?.id))
  const local = isLocalDesktop()
  const enabled = useReplyNotificationPreferences((state) => Boolean(userId && state.accounts[userId]))
  const [permission, setPermission] = useState<ReplyNotificationPermission | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    const refresh = () => { void replyNotificationPermission().then((value) => { if (alive) setPermission(value) }) }
    refresh()
    window.addEventListener('focus', refresh)
    return () => { alive = false; window.removeEventListener('focus', refresh) }
  }, [])

  async function toggle(value: boolean) {
    if (!userId || busy) return
    if (!value) { useReplyNotificationPreferences.getState().setEnabled(userId, false); return }
    setBusy(true)
    try {
      const result = await replyNotificationPermission(true)
      if (ownerId(useAuth.getState().user?.id) !== userId) return
      setPermission(result)
      if (result === 'granted') useReplyNotificationPreferences.getState().setEnabled(userId, true)
    } finally { setBusy(false) }
  }

  const blocked = permission === 'unsupported' || permission === 'desktop-update' || permission === 'denied'
  return (
    <div className="mx-auto max-w-[60rem]">
      <SettingsPageHeader title={t('notifications.title')} />
      <SettingsSection title={t(local ? 'notifications.localSection' : 'notifications.section')} description={local ? undefined : t('notifications.deviceOnly')}>
        <SettingsRow label={t(local ? 'notifications.localEnabled' : 'notifications.enabled')}
          description={t(local ? 'notifications.localBody' : window.aivoryDesktop ? 'notifications.desktopBody' : 'notifications.browserBody')}>
          <Switch
            checked={enabled}
            disabled={busy || permission === null || (blocked && !enabled)}
            onCheckedChange={(value) => { void toggle(value) }}
            aria-label={t(local ? 'notifications.localEnabled' : 'notifications.enabled')}
            aria-busy={busy}
          />
        </SettingsRow>
        {/* Only surface the permission state when it stops the switch from
            working; the switch itself already shows on/off. */}
        <p role="status" className={blocked ? 'pb-3 text-xs leading-relaxed text-[var(--color-warning)]' : 'sr-only'}>
          {permission === 'denied' ? t('notifications.denied')
            : permission === 'unsupported' ? t('notifications.unsupported')
              : permission === 'desktop-update' ? t('notifications.desktopUpdate')
                : enabled ? t('notifications.active') : t('notifications.off')}
        </p>
      </SettingsSection>
    </div>
  )
}
