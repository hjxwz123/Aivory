import { useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { ChevronLeft, Settings2 } from '@/components/icons'
import { Switch } from '@/components/ui/switch'
import { builtinKey, setWorkToolEnabled, subscribeWorkTools, workToolsSnapshot } from '@/lib/work-tools'

import { WORK_TOOL_BUILTINS, workBuiltinAvailable } from './work-tool-builtins'

const ROW = 'flex min-h-11 cursor-pointer items-center gap-3 rounded-[12px] px-2.5 py-1.5 hover:bg-[var(--color-bg-muted)]'
const TILE = 'inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]'
function ToggleRow({ icon, name, detail, enabled, onChange }: {
  icon: ReactNode
  name: string
  detail: string
  enabled: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <label className={ROW} data-state={enabled ? 'on' : 'off'}>
      <span className={TILE}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className={enabled ? 'block truncate text-[13px] font-medium text-[var(--color-fg)]' : 'block truncate text-[13px] font-medium text-[var(--color-fg-muted)]'}>{name}</span>
        <span className="block truncate text-[11.5px] text-[var(--color-fg-subtle)]">{detail}</span>
      </span>
      <Switch checked={enabled} onCheckedChange={onChange} aria-label={name} />
    </label>
  )
}

/** Built-in tool switches and the desktop library shortcut in the composer's "+" menu. */
export function WorkToolsPanel({ onBack, onClose }: { onBack?: () => void; onClose: () => void }) {
  const { t } = useTranslation('work')
  const navigate = useNavigate()
  const { catalog, off } = useSyncExternalStore(subscribeWorkTools, workToolsSnapshot)
  const builtins = WORK_TOOL_BUILTINS.filter(({ id }) => workBuiltinAvailable(catalog, id))

  return (
    <div data-work-tools-menu className="flex max-h-[min(30rem,70vh)] flex-col">
      <header className="flex h-10 shrink-0 items-center gap-1 px-1">
        {onBack && (
          <button type="button" onClick={onBack} aria-label={t('tools.back')} data-work-tools-back
            className="interactive inline-flex size-7 items-center justify-center rounded-[8px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
            <ChevronLeft size={15} aria-hidden />
          </button>
        )}
        <h2 className="min-w-0 flex-1 truncate px-1 text-[13px] font-semibold text-[var(--color-fg)]">{t('tools.title')}</h2>
        {__AIVORY_DESKTOP_AGENT__ && (
          <button type="button" onClick={() => { onClose(); navigate('/work/tools') }}
            className="interactive inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[12px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
            <Settings2 size={12} aria-hidden />{t('tools.manage')}
          </button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin">
        {builtins.length > 0 && (
          <section className="pb-1">
            <h3 className="flex h-8 items-center px-2.5 text-[11.5px] font-medium text-[var(--color-fg-subtle)]">{t('tools.builtin')}</h3>
            {builtins.map(({ id, icon: Icon, title, body }) => (
              <ToggleRow key={id} icon={<Icon size={15} aria-hidden />} name={t(title)} detail={t(body)}
                enabled={!off.has(builtinKey(id))} onChange={(value) => setWorkToolEnabled(builtinKey(id), value)} />
            ))}
          </section>
        )}
      </div>
    </div>
  )
}
