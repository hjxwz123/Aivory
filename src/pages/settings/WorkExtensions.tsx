import { lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { SettingsPageHeader } from '@/components/settings/settings-section'

// Extensions and subagents run on this computer, so the page exists in the desktop app only.
const WorkExtensionsSettings = __AIVORY_DESKTOP_AGENT__ ? lazy(() => import('@/components/work/work-extensions-settings')) : null
const WorkMcpSettings = __AIVORY_DESKTOP_AGENT__ ? lazy(() => import('@/components/work/work-mcp-settings')) : null
const WorkPackagesSettings = __AIVORY_DESKTOP_AGENT__ ? lazy(() => import('@/components/work/work-packages-settings')) : null

/** Settings → 扩展: Pi extensions (off until approved), the agents work mode can delegate to, its MCP servers and Pi packages. */
export default function WorkExtensions() {
  const { t } = useTranslation(['settings', 'work'])
  return (
    <>
      <SettingsPageHeader title={t('settings:tabs.extensions')} />
      <p className="-mt-2 mb-6 max-w-3xl text-[13px] leading-relaxed text-[var(--color-fg-muted)]">{t('work:extensions.intro')}</p>
      {WorkExtensionsSettings && (
        <Suspense fallback={null}>
          <WorkExtensionsSettings />
        </Suspense>
      )}
      {WorkMcpSettings && (
        <Suspense fallback={null}>
          <WorkMcpSettings />
        </Suspense>
      )}
      {WorkPackagesSettings && (
        <Suspense fallback={null}>
          <WorkPackagesSettings />
        </Suspense>
      )}
    </>
  )
}
