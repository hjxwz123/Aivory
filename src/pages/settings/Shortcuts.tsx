import { useTranslation } from 'react-i18next'
import { buildShortcuts } from '@/lib/shortcuts'
import { isLocalDesktop } from '@/lib/desktop'
import { Kbd } from '@/components/ui/kbd'
import { SettingsSection } from './SettingsLayout'
import { SettingsPageHeader } from '@/components/settings/settings-section'

export default function Shortcuts() {
  const { t } = useTranslation('settings')
  // Local use is work mode only: no command menu, and the new-item shortcut starts a task.
  const local = isLocalDesktop()
  const all = buildShortcuts()
    .filter((s) => !local || s.id !== 'cmd-k')
    .map((s) => (local && s.id === 'new-chat' ? { ...s, id: 'new-task', name: 'New task' } : s))
  const grouped: Record<string, typeof all> = { global: [], composer: [], sidebar: [] }
  for (const s of all) grouped[s.scope].push(s)

  return (
    <div className="mx-auto max-w-[60rem]">
      <SettingsPageHeader title={t('shortcuts.title')} />

      {(['global', 'composer', 'sidebar'] as const).map(
        (scope) =>
          grouped[scope].length > 0 && (
            <SettingsSection key={scope} title={t(`shortcuts.groups.${scope}`)}>
              {grouped[scope].map((s) => (
                <div key={s.id} className="flex items-center gap-4 py-3.5">
                  <span className="flex-1 text-sm text-[var(--color-fg)]">
                    {t(`shortcuts.items.${s.id}` as const, { defaultValue: s.name })}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    {s.display.map((k, i) => (
                      <Kbd key={`${k}-${i}`} size="md">
                        {k}
                      </Kbd>
                    ))}
                  </span>
                </div>
              ))}
            </SettingsSection>
          ),
      )}
    </div>
  )
}
