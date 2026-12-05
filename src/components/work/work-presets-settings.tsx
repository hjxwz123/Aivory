import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pencil, Plus, SlidersHorizontal, Trash2 } from '@/components/icons'
import { SettingsSection } from '@/components/settings/settings-section'
import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import type { WorkPreset } from '@/lib/desktop-agent'
import { useWork } from '@/store/work'
import { presetSummary } from './work-format'
import { workErrorMessage } from './work-errors'
import { PresetDialog } from './work-presets'

const CARD = 'rounded-[16px] bg-[var(--color-surface)] px-3 py-2.5 shadow-[var(--shadow-xs)]'

/** Settings → 模型 → 预设 (desktop only): named model, thinking, permission and instructions for work mode. */
export function WorkPresetsSettings() {
  const { t } = useTranslation('work')
  const presets = useWork((s) => s.presets)
  const models = useWork((s) => s.models)
  const [editing, setEditing] = useState<WorkPreset | null | 'new'>(null)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    const store = useWork.getState()
    void store.loadPresets().catch(() => {})
    if (!store.modelsLoaded) void store.loadModels().catch(() => {})
  }, [])

  const remove = async (name: string) => {
    setBusy(name)
    try {
      await useWork.getState().removePreset(name)
      toast.success(t('presets.removed'))
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    } finally { setBusy(null) }
  }

  const modelName = (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id)?.name

  return (
    <SettingsSection title={t('presets.title')} description={t('presets.body')}>
      <div className="rounded-[20px] bg-[var(--color-bg-muted)] p-1.5" data-work-presets>
        {presets.length > 0 && (
          <ul className="mb-1.5 flex flex-col gap-1.5">
            {presets.map((preset) => {
              const summary = presetSummary(t, preset, modelName)
              return (
                <li key={preset.name} className={CARD} data-work-preset={preset.name}>
                  <div className="flex min-w-0 items-start gap-2.5">
                    <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-bg-muted)] text-[var(--color-accent)]">
                      <SlidersHorizontal size={15} aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-[var(--color-fg)]">{preset.name}</span>
                      <span className="block truncate text-[11.5px] text-[var(--color-fg-subtle)]">{summary || t('presets.keepsAll')}</span>
                      {preset.instructions && (
                        <span className="mt-1 line-clamp-2 whitespace-pre-wrap text-[12px] leading-snug text-[var(--color-fg-muted)]">{preset.instructions}</span>
                      )}
                    </span>
                    <Button size="xs" variant="ghost" disabled={busy !== null} onClick={() => setEditing(preset)}
                      aria-label={t('presets.editNamed', { name: preset.name })} leadingIcon={<Pencil size={13} aria-hidden />} />
                    <Button size="xs" variant="ghost" loading={busy === preset.name} disabled={busy !== null} onClick={() => void remove(preset.name)}
                      aria-label={t('presets.removeNamed', { name: preset.name })} leadingIcon={<Trash2 size={13} aria-hidden />} />
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1">
          <span className="min-w-0 flex-1 text-[12px] leading-snug text-[var(--color-fg-subtle)]">{presets.length ? t('presets.hint') : t('presets.empty')}</span>
          <Button size="xs" variant="secondary" onClick={() => setEditing('new')} leadingIcon={<Plus size={13} aria-hidden />} data-work-preset-new>
            {t('presets.new')}
          </Button>
        </div>
      </div>
      <PresetDialog open={editing !== null} preset={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
    </SettingsSection>
  )
}

export default WorkPresetsSettings
