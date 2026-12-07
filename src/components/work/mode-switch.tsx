import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import '@/i18n/work-resources'
import { MessageSquareText, SquareTerminal, type IconComponent } from '@/components/icons'
import { Tooltip } from '@/components/ui/tooltip'
import { MODE_SWITCH_STATE, rememberMode, type AppMode } from '@/lib/desktop-agent'
import { isLocalDesktop } from '@/lib/desktop'
import { cn } from '@/lib/utils'

interface ModeSwitchProps {
  mode: AppMode
  /** `main` sits above the home greeting; `sidebar` fills the rail. */
  variant?: 'main' | 'sidebar'
  /** Collapsed rail: a single icon button that switches to the other mode. */
  collapsed?: boolean
  onNavigate?: () => void
}

const MODES: Array<{ value: AppMode; icon: IconComponent }> = [
  { value: 'chat', icon: MessageSquareText },
  { value: 'work', icon: SquareTerminal },
]

/** Switches between chat and the available work mode. */
export function ModeSwitch(props: ModeSwitchProps) {
  // Local use is work mode only, so there is nothing to switch to.
  return isLocalDesktop() ? null : <ModeSwitchControl {...props} />
}

function ModeSwitchControl({ mode, variant = 'main', collapsed = false, onNavigate }: ModeSwitchProps) {
  const { t } = useTranslation('work')
  const navigate = useNavigate()

  const go = (next: AppMode) => {
    if (next === mode) return
    if (__AIVORY_DESKTOP_AGENT__) rememberMode(next)
    navigate(next === 'work' ? '/work' : '/', { state: MODE_SWITCH_STATE })
    onNavigate?.()
  }

  if (collapsed) {
    const other = MODES.find((item) => item.value !== mode)!
    const label = t('mode.switchTo', { mode: t(`mode.${other.value}`) })
    return (
      <Tooltip content={label} side="right">
        <button
          type="button"
          onClick={() => go(other.value)}
          aria-label={label}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--color-fg-muted)] interactive hover:bg-[var(--color-sidebar-hover)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
        >
          <other.icon size={15} aria-hidden />
        </button>
      </Tooltip>
    )
  }

  return (
    <div
      role="group"
      aria-label={t('mode.label')}
      data-mode-switch={variant}
      className={cn(
        'inline-flex items-center',
        variant === 'main' ? 'gap-1 rounded-[16px] bg-[var(--color-bg-muted)] p-1.5' : 'w-full gap-0.5 rounded-[10px] bg-[var(--color-sidebar-hover)] p-0.5',
      )}
    >
      {MODES.map((item) => {
        const active = item.value === mode
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={active}
            onClick={() => go(item.value)}
            className={cn(
              'inline-flex items-center justify-center gap-1.5 font-medium transition-colors',
              variant === 'main' ? 'h-10 min-w-[6.5rem] rounded-[12px] px-4 text-sm sm:h-11 sm:min-w-32 sm:text-[15px]' : 'h-7 flex-1 rounded-[8px] px-2 text-[12.5px]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
              active
                ? 'bg-[var(--color-surface)] text-[var(--color-fg)] shadow-[var(--shadow-xs)]'
                : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
            )}
          >
            <item.icon size={variant === 'main' ? 18 : 14} aria-hidden className="shrink-0" />
            {t(`mode.${item.value}`)}
          </button>
        )
      })}
    </div>
  )
}

export default ModeSwitch
