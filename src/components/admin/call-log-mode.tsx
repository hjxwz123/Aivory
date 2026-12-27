import { useTranslation } from 'react-i18next'
import { SegmentedControl } from '@/components/ui/segmented-control'

export type CallLogMode = 'chat' | 'work'

export function CallLogModeSwitch({ mode, onChange }: { mode: CallLogMode; onChange: (mode: CallLogMode) => void }) {
  const { t } = useTranslation('admin')
  return (
    <div className="mt-6" data-call-log-mode={mode}>
      <SegmentedControl
        label={t('logs.mode.label')}
        value={mode}
        onChange={onChange}
        fullWidthOnMobile
        options={[
          { value: 'chat', label: t('logs.mode.chat') },
          { value: 'work', label: t('logs.mode.work') },
        ]}
      />
    </div>
  )
}
