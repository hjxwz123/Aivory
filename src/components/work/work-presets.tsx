import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, Settings, SlidersHorizontal } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip } from '@/components/ui/tooltip'
import { toast } from '@/hooks/use-toast'
import { useOpenSettings } from '@/hooks/use-open-settings'
import type { WorkModel, WorkPermission, WorkPreset, WorkThinkingLevel } from '@/lib/desktop-agent'
import { cn } from '@/lib/utils'
import { useWork } from '@/store/work'
import { COMPOSER_CHIP, presetSummary } from './work-format'
import { workErrorMessage } from './work-errors'

const NONE = '__none'
const PERMISSIONS: WorkPermission[] = ['ask', 'read-only', 'plan', 'full']
const THINKING: WorkThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/** The composer chip that starts or switches a task with a preset; hidden while there are none. */
export function PresetPicker({ presets, models, value, onChange, disabled }: {
  presets: WorkPreset[]
  models: readonly WorkModel[]
  value: string | null
  onChange: (name: string | null) => void
  disabled?: boolean
}) {
  const { t } = useTranslation('work')
  const openSettings = useOpenSettings()
  const modelName = (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id)?.name
  if (!presets.length && !value) return null
  return (
    <DropdownMenu>
      <Tooltip content={t('presets.picker')}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button type="button" aria-label={`${t('presets.picker')}: ${value ?? t('presets.none')}`} data-work-preset-picker
            className={cn(COMPOSER_CHIP, value
              ? 'bg-[var(--color-tool-selection-soft)] text-[var(--color-tool-selection-text)] hover:bg-[var(--color-tool-selection)]/15'
              : 'bg-[var(--color-tool-idle)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]')}>
            <SlidersHorizontal size={14} aria-hidden className="shrink-0" />
            <span className="min-w-0 truncate">{value ?? t('presets.none')}</span>
            <ChevronDown size={12} aria-hidden className="shrink-0 opacity-70" />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent side="top" align="start" collisionPadding={12} className="w-[19rem] max-w-[calc(100vw-2rem)]" data-work-preset-menu>
        <DropdownMenuLabel>{t('presets.picker')}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => onChange(null)} role="menuitemradio" aria-checked={value === null}>
          <span className="min-w-0 flex-1 truncate">{t('presets.none')}</span>
          {value === null && <Check size={14} aria-hidden className="shrink-0 text-[var(--color-accent)]" />}
        </DropdownMenuItem>
        {presets.map((preset) => {
          const summary = presetSummary(t, preset, modelName)
          return (
            <DropdownMenuItem key={preset.name} onSelect={() => onChange(preset.name)} role="menuitemradio" aria-checked={preset.name === value}
              className="items-start py-2" data-work-preset-option={preset.name}>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-[13px] font-medium">{preset.name}</span>
                {(summary || preset.instructions) && (
                  <span className="line-clamp-2 text-[12px] leading-snug text-[var(--color-fg-muted)]">{summary || preset.instructions}</span>
                )}
              </span>
              {preset.name === value && <Check size={14} aria-hidden className="mt-1 shrink-0 text-[var(--color-accent)]" />}
            </DropdownMenuItem>
          )
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openSettings('models')}>
          <Settings size={14} aria-hidden />
          {t('presets.manage')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Creates a preset, or edits `preset` (renaming it when the name changes). */
export function PresetDialog({ open, preset, onClose }: { open: boolean; preset: WorkPreset | null; onClose: () => void }) {
  const { t } = useTranslation('work')
  const models = useWork((s) => s.models)
  const [name, setName] = useState('')
  const [model, setModel] = useState(NONE)
  const [thinking, setThinking] = useState(NONE)
  const [permission, setPermission] = useState(NONE)
  const [instructions, setInstructions] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setName(preset?.name ?? '')
    setModel(preset?.provider && preset.model ? `${preset.provider}/${preset.model}` : NONE)
    setThinking(preset?.thinkingLevel ?? NONE)
    setPermission(preset?.permission ?? NONE)
    setInstructions(preset?.instructions ?? '')
  }, [open, preset])

  // A preset may name a model that is not available here (another computer, a removed key): keep it listed.
  const options = useMemo(() => {
    const list = models.map((item) => ({ value: `${item.provider}/${item.id}`, label: item.name }))
    if (model !== NONE && !list.some((item) => item.value === model)) list.unshift({ value: model, label: t('presets.unavailableModel', { model: model.split('/').slice(1).join('/') }) })
    return list
  }, [models, model, t])
  const validName = /^[^/\\]{1,40}$/.test(name.trim())

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!validName || busy) return
    const [provider, ...rest] = model === NONE ? [] : model.split('/')
    setBusy(true)
    try {
      await useWork.getState().savePreset(name.trim(), {
        ...(provider ? { provider, model: rest.join('/') } : {}),
        ...(thinking !== NONE ? { thinkingLevel: thinking as WorkThinkingLevel } : {}),
        ...(permission !== NONE ? { permission: permission as WorkPermission } : {}),
        ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
      }, preset?.name)
      toast.success(t('presets.saved'))
      onClose()
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    } finally { setBusy(false) }
  }

  const field = 'flex flex-col gap-1.5 text-[12.5px] font-medium text-[var(--color-fg-muted)]'
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <DialogContent size="md" aria-describedby={undefined}>
        <form onSubmit={(event) => void save(event)} data-work-preset-form>
          <DialogHeader><DialogTitle>{preset ? t('presets.edit') : t('presets.new')}</DialogTitle></DialogHeader>
          <DialogBody className="flex flex-col gap-3.5">
            <label className={field}>
              {t('presets.name')}
              <Input autoFocus value={name} maxLength={40} onChange={(event) => setName(event.target.value)} invalid={Boolean(name) && !validName}
                placeholder={t('presets.namePlaceholder')} data-work-preset-name />
            </label>
            <div className="grid gap-3.5 sm:grid-cols-3">
              <div className={cn(field, 'sm:col-span-3')}>
                {t('presets.model')}
                <Select value={model} onValueChange={setModel}>
                  <SelectTrigger aria-label={t('presets.model')}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{t('presets.keep')}</SelectItem>
                    {options.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className={cn(field, 'sm:col-span-1')}>
                {t('session.thinkingLevel')}
                <Select value={thinking} onValueChange={setThinking}>
                  <SelectTrigger aria-label={t('session.thinkingLevel')}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{t('presets.keep')}</SelectItem>
                    {THINKING.map((level) => <SelectItem key={level} value={level}>{t(`session.thinkingLevels.${level}`)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className={cn(field, 'sm:col-span-2')}>
                {t('permissions.title')}
                <Select value={permission} onValueChange={setPermission}>
                  <SelectTrigger aria-label={t('permissions.title')}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{t('presets.keep')}</SelectItem>
                    {PERMISSIONS.map((mode) => <SelectItem key={mode} value={mode}>{t(`permissions.modes.${mode}.label`)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <label className={field}>
              {t('presets.instructions')}
              <Textarea value={instructions} maxLength={20_000} onChange={(event) => setInstructions(event.target.value)} rows={6}
                placeholder={t('presets.instructionsPlaceholder')} className="min-h-[8rem] text-[13px]" data-work-preset-instructions />
              <span className="text-[11.5px] font-normal leading-snug text-[var(--color-fg-subtle)]">{t('presets.instructionsHint')}</span>
            </label>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>{t('settings.cancel')}</Button>
            <Button type="submit" loading={busy} disabled={!validName}>{t('settings.save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
