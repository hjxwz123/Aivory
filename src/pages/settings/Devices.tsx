import { lazy, Suspense, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, Download, Laptop, Trash2 } from '@/components/icons'
import { SettingsSection } from './SettingsLayout'
import { SettingsPageHeader } from '@/components/settings/settings-section'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tooltip } from '@/components/ui/tooltip'
import { ApiError } from '@/api/client'
import { desktopDownloadConfig } from '@/api/desktop-update'
import type { ApiDevice } from '@/api/devices'
import { toast } from '@/hooks/use-toast'
import { formatTimeAgo } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { listenForDeviceUpdates, useRemoteWork } from '@/store/remote-work'
import { useWorkspaces } from '@/store/workspaces'

// The desktop app also controls whether it can be reached from the web.
const ThisDeviceSettings = __AIVORY_DESKTOP_AGENT__ ? lazy(() => import('@/components/work/device-sync-settings')) : null

const PLATFORM_LABELS: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }
const REFRESH_MS = 30_000

/** Settings → 设备: desktop installs of this account and whether they are online. */
export default function Devices() {
  const { t, i18n } = useTranslation(['settings', 'common'])
  const navigate = useNavigate()
  const userId = useAuth((s) => s.user?.id)
  const devices = useRemoteWork((s) => s.devices)
  const loaded = useRemoteWork((s) => s.devicesLoaded)
  const failed = useRemoteWork((s) => s.devicesFailed)
  const personal = useWorkspaces((s) => !s.lockedWorkspaceId)
  const [localId, setLocalId] = useState<string | null>(null)
  const [removing, setRemoving] = useState<ApiDevice | null>(null)
  const [busy, setBusy] = useState(false)
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!userId) return
    listenForDeviceUpdates()
    const refresh = () => { if (document.visibilityState === 'visible') void useRemoteWork.getState().loadDevices().catch(() => {}) }
    refresh()
    const timer = setInterval(refresh, REFRESH_MS)
    window.addEventListener('focus', refresh)
    return () => { clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [userId])

  useEffect(() => {
    let alive = true
    void window.aivoryDesktop?.getInfo().then((info) => { if (alive) setLocalId(info.deviceId ?? null) }).catch(() => {})
    if (!window.aivoryDesktop) {
      void desktopDownloadConfig().then((config) => { if (alive && config.enabled && config.url) setDownloadUrl(config.url) }).catch(() => {})
    }
    return () => { alive = false }
  }, [])

  const remove = async () => {
    if (!removing) return
    setBusy(true)
    try {
      await useRemoteWork.getState().removeDevice(removing.id)
      toast.success(t('settings:devices.removed'))
      setRemoving(null)
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('settings:devices.removeFailed'))
    } finally {
      setBusy(false)
    }
  }

  const sorted = [...devices].sort((a, b) => Number(b.online) - Number(a.online) || b.last_seen_at - a.last_seen_at)

  return (
    <div className="mx-auto max-w-[60rem]">
      <SettingsPageHeader title={t('settings:devices.title')} />
      {ThisDeviceSettings && personal && window.aivoryDesktop?.agent ? (
        <Suspense fallback={null}><ThisDeviceSettings /></Suspense>
      ) : null}
      <SettingsSection title={t('settings:devices.listTitle')} description={t(personal ? 'settings:devices.listBody' : 'settings:devices.listBodyLocked')}>
        {!loaded ? (
          <div className="py-5 text-sm text-[var(--color-fg-subtle)]">{t('common:common.loading')}</div>
        ) : failed ? (
          <div className="py-5 text-sm text-[var(--color-fg-subtle)]">{t('settings:devices.loadFailed')}</div>
        ) : sorted.length === 0 ? (
          <div className="flex flex-col items-start gap-3 py-5">
            <p className="text-sm text-[var(--color-fg-subtle)]">{t(personal ? 'settings:devices.empty' : 'settings:devices.emptyLocked')}</p>
            {personal && downloadUrl ? (
              <Button asChild variant="secondary" size="sm">
                <a href={downloadUrl} target="_blank" rel="noreferrer noopener"><Download size={14} aria-hidden />{t('settings:devices.download')}</a>
              </Button>
            ) : null}
          </div>
        ) : (
          sorted.map((device) => {
            const current = device.id === localId
            const meta = [
              PLATFORM_LABELS[device.platform],
              device.app_version ? `v${device.app_version}` : '',
              t('settings:devices.tasks', { count: device.session_count }),
            ].filter(Boolean).join(' · ')
            return (
              <div key={device.id} className="flex items-center gap-3 py-3" data-device-row={device.id}>
                <div className="relative inline-flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]">
                  <Laptop size={17} aria-hidden />
                  <span aria-hidden className={`absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-[var(--color-surface)] ${device.online ? 'bg-[var(--color-success)]' : 'bg-[var(--color-fg-faint)]'}`} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-[var(--color-fg)]">{device.name}</span>
                    {current ? <Badge size="xs" variant="accent">{t('settings:devices.thisDevice')}</Badge> : null}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-[var(--color-fg-subtle)]">
                    <span className={device.online ? 'font-medium text-[var(--color-success)]' : undefined}>
                      {device.online
                        ? t('settings:devices.online')
                        : t('settings:devices.lastSeen', { time: formatTimeAgo(device.last_seen_at * 1000, i18n.language) })}
                    </span>
                    {meta ? <><span aria-hidden>·</span><span className="truncate">{meta}</span></> : null}
                  </div>
                </div>
                {personal ? (
                  <Tooltip content={t('settings:devices.openTasks')}>
                    <Button variant="ghost" size="icon-sm" aria-label={t('settings:devices.openTasks')} onClick={() => navigate(`/work/${encodeURIComponent(device.id)}`)}>
                      <ArrowUpRight size={15} aria-hidden />
                    </Button>
                  </Tooltip>
                ) : null}
                <Tooltip content={t('settings:devices.remove')}>
                  <Button variant="ghost" size="icon-sm" aria-label={t('settings:devices.remove')} onClick={() => setRemoving(device)}>
                    <Trash2 size={15} aria-hidden />
                  </Button>
                </Tooltip>
              </div>
            )
          })
        )}
      </SettingsSection>

      <Dialog open={removing !== null} onOpenChange={(open) => { if (!open && !busy) setRemoving(null) }}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t('settings:devices.removeConfirm', { name: removing?.name ?? '' })}</DialogTitle>
            <DialogDescription>{t('settings:devices.removeBody')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRemoving(null)} disabled={busy}>{t('common:actions.cancel')}</Button>
            <Button variant="destructive" loading={busy} onClick={() => void remove()}>{t('settings:devices.remove')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
