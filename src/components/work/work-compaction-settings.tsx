import { useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import '@/i18n/work-resources'
import { SettingsRow, SettingsSection } from '@/components/settings/settings-section'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatContextWindow } from '@/lib/work-account-state'
import { setWorkCompactionLimit, subscribeWorkTools, WORK_COMPACTION_LIMITS, workToolsSnapshot } from '@/lib/work-tools'

const AUTO = 'auto'

/**
 * The member's automatic compaction limit for work mode. The desktop agent
 * uses the smaller of this and each model's own context window, so a limit
 * saves tokens on long tasks but never exceeds what the model allows.
 */
export default function WorkCompactionSettings() {
  const { t } = useTranslation('work')
  const { compactionLimit } = useSyncExternalStore(subscribeWorkTools, workToolsSnapshot)
  return (
    <SettingsSection id="work-settings-compaction" title={t('compaction.title')} description={t('compaction.body')}>
      <SettingsRow label={t('compaction.label')} description={t('compaction.hint')} htmlFor="work-compaction-limit">
        <Select value={compactionLimit ? String(compactionLimit) : AUTO}
          onValueChange={(value) => setWorkCompactionLimit(value === AUTO ? null : Number(value))}>
          <SelectTrigger id="work-compaction-limit" className="w-full sm:w-44" data-work-compaction-limit><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={AUTO}>{t('compaction.auto')}</SelectItem>
            {WORK_COMPACTION_LIMITS.map((limit) => (
              <SelectItem key={limit} value={String(limit)}>{t('compaction.option', { size: formatContextWindow(limit) })}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsRow>
    </SettingsSection>
  )
}
