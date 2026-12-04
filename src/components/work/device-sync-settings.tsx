import { useTranslation } from 'react-i18next'
import { SettingsRow, SettingsSection } from '@/components/settings/settings-section'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Switch } from '@/components/ui/switch'
import { useDeviceSync, type DeviceSyncStatus, type RemotePermission } from '@/lib/device-sync'
import { cn } from '@/lib/utils'

const STATUS_TONE: Record<DeviceSyncStatus, string> = {
  online: 'bg-[var(--color-success)]',
  connecting: 'bg-[var(--color-warning)]',
  offline: 'bg-[var(--color-fg-faint)]',
  off: 'bg-[var(--color-fg-faint)]',
  unavailable: 'bg-[var(--color-fg-faint)]',
}

/** Desktop only: whether this install can be reached from the web. */
export function DeviceSyncSettings() {
  const { t } = useTranslation('settings')
  const enabled = useDeviceSync((s) => s.enabled)
  const status = useDeviceSync((s) => s.status)
  const revoked = useDeviceSync((s) => s.revoked)
  const remotePermission = useDeviceSync((s) => s.remotePermission)
  const statusLabel = revoked ? t('devices.sync.revoked') : t(`devices.sync.status.${status}`)

  return (
    <SettingsSection title={t('devices.sync.title')} description={t('devices.sync.body')}>
      <SettingsRow label={t('devices.sync.enabled')} description={
        <span className="inline-flex items-center gap-1.5" role="status">
          <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', STATUS_TONE[status])} />
          {statusLabel}
        </span>
      }>
        <Switch checked={enabled} onCheckedChange={(value) => useDeviceSync.getState().setEnabled(value)} aria-label={t('devices.sync.enabled')} />
      </SettingsRow>
      <SettingsRow label={t('devices.sync.permission')} description={t('devices.sync.permissionBody')}>
        <SegmentedControl<RemotePermission>
          label={t('devices.sync.permission')}
          value={remotePermission}
          options={[
            { value: 'ask', label: t('devices.sync.ask') },
            { value: 'full', label: t('devices.sync.full') },
          ]}
          onChange={(value) => useDeviceSync.getState().setRemotePermission(value)}
        />
      </SettingsRow>
    </SettingsSection>
  )
}

export default DeviceSyncSettings
