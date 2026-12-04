import { lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { SettingsPageHeader } from '@/components/settings/settings-section'

// Work-mode memory lives on this computer, so the page exists in the desktop app only.
const WorkMemorySettings = __AIVORY_DESKTOP_AGENT__ ? lazy(() => import('@/components/work/work-memory-settings')) : null

/** Settings → 工作记忆: what the agent remembers in work mode, separate from chat memory. */
export default function WorkMemory() {
  const { t } = useTranslation(['settings', 'work'])
  return (
    <>
      <SettingsPageHeader title={t('settings:tabs.memory')} />
      <p className="-mt-2 mb-6 max-w-3xl text-[13px] leading-relaxed text-[var(--color-fg-muted)]">{t('work:memory.intro')}</p>
      {WorkMemorySettings && (
        <Suspense fallback={null}>
          <WorkMemorySettings />
        </Suspense>
      )}
    </>
  )
}
